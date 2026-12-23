/**
 * /dsh-mindmap/api routes on the shared DSH webserver. JSON envelope
 * { ok, value | error }. Only GET and POST are used; every POST must carry a
 * JSON content type (a cross-origin page cannot send that without a CORS
 * preflight, which this server never grants), the Host header must name the
 * loopback interface (DNS-rebinding guard), a present Origin must match the
 * Host, and every path parameter is matched against a strict pattern.
 * @module dsh-mindmap/host/routes
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { ROUTE_PREFIX, type ApiErrorCode } from '../shared/api.ts'
import { parseMarkdown } from '../shared/markdown.ts'
import { parseOpml } from '../shared/opml.ts'
import { extractMindmapFromSvg } from '../shared/mindmapSvg.ts'
import { parseXmind } from './xmind.ts'
import { toItems, validateDoc, type OutlineDoc, type TreeItem } from '../shared/model.ts'
import { StorageError, type MindmapStorage } from './storage.ts'

/** Body limits per route kind. */
export const BODY_LIMITS = { save: 32 * 1024 * 1024, restore: 64 * 1024 * 1024, other: 1024 * 1024 } as const

const STATUS: Record<ApiErrorCode, number> = { invalid_input: 400, not_found: 404, conflict: 409, too_large: 413, internal: 500 }

const ID = '([a-z0-9-]{6,64})'
const DOC_RE = new RegExp('^/docs/' + ID + '$')
const DOC_ACTION_RE = new RegExp('^/docs/' + ID + '/(save|meta|trash|restore|purge)$')
const FOLDER_ACTION_RE = new RegExp('^/folders/' + ID + '/(rename|delete|move)$')
const BACKUP_RE = /^\/backups\/(mindmap-\d{8}(?:-\d{6})?(?:-(?:pre-restore|purge))?\.json)(\/restore)?$/
const LOOPBACK = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(text)
}

function ok(res: ServerResponse, value: unknown): void {
  send(res, 200, { ok: true, value })
}

function fail(res: ServerResponse, code: ApiErrorCode, message: string, extra: Record<string, unknown> = {}): void {
  send(res, STATUS[code], { ok: false, error: { code, message, ...extra } })
}

/** Reject requests whose Host is not loopback or whose Origin is foreign. */
export function checkOrigin(req: IncomingMessage): boolean {
  const host = String(req.headers.host ?? '').trim()
  if (!LOOPBACK.test(host)) return false
  const origin = req.headers.origin
  try {
    const scheme = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http'
    const expected = new URL(`${scheme}://${host}`).origin
    return origin === undefined || origin.toLowerCase() === expected
  } catch {
    return false
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const type = String(req.headers['content-type'] ?? '')
  if (type.split(';', 1)[0]!.trim().toLowerCase() !== 'application/json') throw new StorageError('invalid_input', '请求必须是 application/json')
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) throw new StorageError('too_large', '请求体过大')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new StorageError('too_large', '请求体过大')
    chunks.push(chunk as Buffer)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim().length === 0) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw new StorageError('invalid_input', '请求体不是有效 JSON')
  }
}

function obj(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function limitFor(path: string): number {
  if (path === '/restore') return BODY_LIMITS.restore
  if (path === '/docs' || path === '/wiki-export' || path.endsWith('/save')) return BODY_LIMITS.save
  return BODY_LIMITS.other
}

const DEFAULT_IMAGE_DIR = 'images'

function defaultImageDir(): string {
  const env = process.env.DSH_MINDMAP_IMAGE_DIR?.trim()
  return env !== undefined && env.length > 0 ? env : DEFAULT_IMAGE_DIR
}

function resolveTargetImageDir(projectDir: string | undefined, rawImageDir: unknown): string {
  const dirText = typeof rawImageDir === 'string' && rawImageDir.trim().length > 0 ? rawImageDir.trim() : defaultImageDir()
  if (dirText.includes('\0') || /[\r\n]/.test(dirText)) throw new StorageError('invalid_input', '导出目录格式无效')
  if (dirText.startsWith('~/') || dirText === '~') {
    return dirText === '~' ? homedir() : join(homedir(), dirText.slice(2))
  }
  if (isAbsolute(dirText)) return resolve(dirText)
  if (projectDir === undefined || !isAbsolute(projectDir)) {
    throw new StorageError('invalid_input', '未找到当前项目目录，请在「设置导出图片目录」中配置绝对路径（如 ~/MyNotes/images）')
  }
  const normalized = dirText.replace(/\\/g, '/').replace(/\/+$/g, '')
  const segments = normalized.split('/')
  if (segments.some(s => s === '' || s === '..')) throw new StorageError('invalid_input', '相对导出目录不能包含 ..')
  return resolve(projectDir, normalized)
}

function sanitizeWikiFileName(raw: unknown): string {
  if (typeof raw !== 'string') throw new StorageError('invalid_input', '缺少文件名')
  let base = raw.trim().replace(/[<>:"/\\|?*\0\r\n[\]#]/g, '_').replace(/^\.+/, '').trim()
  if (base.length === 0) base = 'mindmap'
  if (!base.toLowerCase().endsWith('.mindmap.svg')) {
    base = base.replace(/\.svg$/i, '') + '.mindmap.svg'
  }
  return base
}

/** Heartbeat interval of the /events stream. */
export const EVENTS_HEARTBEAT_MS = 15_000

/** Server-sent events: one `change` event per saved document / library change. */
function streamEvents(storage: MindmapStorage, req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  res.write('retry: 3000\n\n')
  const off = storage.onChange(event => { res.write('event: change\ndata: ' + JSON.stringify(event) + '\n\n') })
  const beat = setInterval(() => res.write(': ping\n\n'), EVENTS_HEARTBEAT_MS)
  beat.unref?.()
  const close = (): void => { clearInterval(beat); off() }
  req.on('close', close)
  res.on('close', close)
}

/** Build the prefix handler. */
export function createHandler(storage: MindmapStorage): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    try {
      if (!checkOrigin(req)) { send(res, 403, { ok: false, error: { code: 'invalid_input', message: '拒绝访问' } }); return }
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (!url.pathname.startsWith(ROUTE_PREFIX)) { fail(res, 'not_found', '未知路径'); return }
      const path = url.pathname.slice(ROUTE_PREFIX.length) || '/'
      const method = req.method ?? 'GET'

      if (method === 'GET') {
        if (path === '/events') { streamEvents(storage, req, res); return }
        if (path === '/info') { await storage.ready(); ok(res, { dataDir: storage.dir, docsDir: storage.documentsDir, imageDir: defaultImageDir() }); return }
        if (path === '/library') { const library = await storage.getLibrary(); ok(res, { library, warnings: await storage.takeWarnings() }); return }
        const doc = DOC_RE.exec(path)
        if (doc !== null) { ok(res, await storage.getDoc(doc[1]!)); return }
        if (path === '/search') { ok(res, await storage.search(String(url.searchParams.get('q') ?? '').slice(0, 200))); return }
        if (path === '/backups') { ok(res, await storage.listBackups()); return }
        if (path === '/health/quarantine') { ok(res, await storage.listQuarantine()); return }
        const backup = BACKUP_RE.exec(path)
        if (backup !== null && backup[2] === undefined) {
          const text = await storage.readBackup(backup[1]!)
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="' + backup[1] + '"', 'cache-control': 'no-store' })
          res.end(text)
          return
        }
        fail(res, 'not_found', '未知路径')
        return
      }
      if (method !== 'POST') { fail(res, 'not_found', '不支持的方法'); return }
      const body = obj(await readBody(req, limitFor(path)))

      if (path === '/wiki-export') {
        const svg = typeof body.svg === 'string' ? body.svg : ''
        if (svg.length === 0 || !svg.trimStart().startsWith('<svg')) throw new StorageError('invalid_input', '无效的 SVG 内容')
        const projectDir = typeof body.projectDir === 'string' && body.projectDir.trim().length > 0 ? body.projectDir.trim() : undefined
        if (projectDir !== undefined) {
          let st
          try { st = await stat(projectDir) } catch { throw new StorageError('invalid_input', `项目目录不存在：${projectDir}`) }
          if (!st.isDirectory()) throw new StorageError('invalid_input', `项目路径不是目录：${projectDir}`)
        }
        const targetDir = resolveTargetImageDir(projectDir, body.imageDir)
        const fileName = sanitizeWikiFileName(body.fileName)
        await mkdir(targetDir, { recursive: true })
        const filePath = join(targetDir, fileName)
        await writeFile(filePath, svg, 'utf8')
        if (typeof body.previousFileName === 'string' && body.previousFileName.trim().length > 0) {
          try {
            const prevName = sanitizeWikiFileName(body.previousFileName)
            if (prevName !== fileName) await unlink(join(targetDir, prevName))
          } catch { /* ignore missing previous file */ }
        }
        ok(res, { filePath, fileName, embed: `![[${fileName}]]` })
        return
      }

      if (path === '/docs') {
        let items: TreeItem[] = []
        let title = body.title
        if (body.copy !== undefined) {
          const problem = validateDoc(body.copy)
          if (problem !== null) throw new StorageError('invalid_input', '文档结构无效：' + problem)
          const copy = body.copy as OutlineDoc
          items = toItems(copy, copy.nodes[copy.rootId]!.children)
          if (title === undefined || title === '') title = copy.title
        } else if (typeof body.markdown === 'string') {
          const parsed = parseMarkdown(body.markdown)
          items = parsed.items
          if (title === undefined || title === '') title = parsed.title
        } else if (typeof body.opml === 'string') {
          let parsed
          try { parsed = parseOpml(body.opml) } catch (error) { throw new StorageError('invalid_input', (error as Error).message) }
          items = parsed.items
          if (title === undefined || title === '') title = parsed.title
        } else if (typeof body.xmind === 'string') {
          let parsed
          try { parsed = parseXmind(Buffer.from(body.xmind, 'base64')) } catch (error) { throw new StorageError('invalid_input', (error as Error).message) }
          items = parsed.items
          if (parsed.title !== undefined && parsed.title !== '') title = parsed.title
        } else if (typeof body.mindmapSvg === 'string') {
          const embedded = extractMindmapFromSvg(body.mindmapSvg)
          if (embedded === null) throw new StorageError('invalid_input', '该 SVG 不包含 dsh-mindmap 原始数据')
          items = toItems(embedded, embedded.nodes[embedded.rootId]!.children)
          if (embedded.title.trim().length > 0) title = embedded.title
        }
        ok(res, await storage.createDoc({ title, folderId: body.folderId, workspaceId: body.workspaceId, workspaceName: body.workspaceName, items }))
        return
      }
      const action = DOC_ACTION_RE.exec(path)
      if (action !== null) {
        const id = action[1]!
        switch (action[2]) {
          case 'save': ok(res, await storage.saveDoc(id, body.doc, body.baseRevision)); return
          case 'meta': ok(res, await storage.patchMeta(id, body)); return
          case 'trash': ok(res, await storage.trashDoc(id)); return
          case 'restore': ok(res, await storage.restoreDoc(id)); return
          case 'purge': await storage.purgeDoc(id); ok(res, null); return
        }
      }
      if (path === '/trash/empty') { ok(res, await storage.emptyTrash()); return }
      if (path === '/folders') { ok(res, await storage.createFolder(body.name, body.parentId ?? null)); return }
      const folder = FOLDER_ACTION_RE.exec(path)
      if (folder !== null) {
        if (folder[2] === 'rename') ok(res, await storage.renameFolder(folder[1]!, body.name))
        else if (folder[2] === 'move') ok(res, await storage.moveFolder(folder[1]!, body.parentId ?? null))
        else { await storage.deleteFolder(folder[1]!); ok(res, null) }
        return
      }
      if (path === '/backups/now') { ok(res, await storage.backupNow()); return }
      const backup = BACKUP_RE.exec(path)
      if (backup !== null && backup[2] === '/restore') { ok(res, await storage.restore({ name: backup[1]! })); return }
      if (path === '/restore') { ok(res, await storage.restore({ data: body })); return }
      fail(res, 'not_found', '未知路径')
    } catch (error) {
      if (error instanceof StorageError) {
        fail(res, error.code, error.message, error.current !== undefined ? { current: error.current } : {})
        return
      }
      console.error('[dsh-mindmap] route failed:', error)
      fail(res, 'internal', '服务器内部错误')
    }
  }
}
