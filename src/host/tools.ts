/**
 * The `mindmap` agent tool: lets the model list, read, search and edit
 * mind-map documents. Every edit goes through applyAiOps, so nothing the
 * model does is destructive: additions are marked, rewrites keep the
 * original, deletions are only struck through, and only the user can accept
 * or reject them in the UI. The tool has no file-system access.
 * @module dsh-mindmap/host/tools
 */
import { applyAiOps, AiOpError, nodeRef, parseRef } from '../shared/aiOps.ts'
import { ancestors, parentMap, type DocMeta, type OutlineDoc, type TreeItem } from '../shared/model.ts'
import { StorageError, type MindmapStorage } from './storage.ts'

export const TOOL_NAME = 'mindmap'

export const TOOL_DESCRIPTION = [
  'Mind maps (思维导图): list, read, search, create, apply. Use create to make a new document (with optional items tree). For edits: read first; use bracketed ids and ifRevision. Apply is atomic (≤200 ops).',
  'Ops: {op:"add",parentId,index?,text,note?,checked?,children?:[{text,note?,children?}]}, {op:"edit",nodeId,text?,note?,checked?:boolean|null}, {op:"delete",nodeId}.',
  'Only users review changes. Delete marks existing nodes or retracts unreviewed additions. No moves.',
].join(' ')

/** JSON-Schema parameters of the tool. */
export const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'read', 'search', 'create', 'apply'], description: 'What to do.' },
    title: { type: 'string', description: 'create: document title.' },
    workspaceId: { type: 'string', description: 'create: optional workspace id.' },
    workspaceName: { type: 'string', description: 'create: optional workspace name.' },
    items: { type: 'array', description: 'create: optional initial outline tree [{text,note?,checked?,children?}].', items: { type: 'object' } },
    docId: { type: 'string', description: 'Document id, or a mindmap:// reference (read, apply).' },
    nodeId: { type: 'string', description: 'read/apply: restrict to this subtree (also via docId mindmap://doc/node).' },
    ifRevision: { type: 'integer', minimum: 0, description: 'apply: revision from read. On mismatch re-read before editing.' },
    depth: { type: 'number', description: 'read: max depth below the start node (default 8).' },
    query: { type: 'string', description: 'search: text to find.' },
    ops: { type: 'array', description: 'apply: list of add / edit / delete operations.', items: { type: 'object' } },
  },
  required: ['action'],
  additionalProperties: false,
} as const

/** Max nodes printed by one read. */
export const READ_NODE_LIMIT = 1500

export interface ToolContext { sessionId?: string; now?: () => number }

export interface ToolResult { ok: boolean; text: string; data?: unknown }

const MARK: Record<string, string> = { added: ' ⟨AI 新增·待审⟩', edited: ' ⟨AI 修改·待审⟩', deleted: ' ⟨AI 删除·待审⟩' }

function oneLine(s: string): string {
  return s.replace(/\r?\n/g, ' ⏎ ')
}

/** Indented outline of a document (or a subtree) with node ids and review marks. */
export function renderOutline(doc: OutlineDoc, startId: string = doc.rootId, maxDepth = 8): { text: string; nodes: number; truncated: boolean } {
  const lines: string[] = []
  const start = doc.nodes[startId]
  if (start === undefined) return { text: '', nodes: 0, truncated: false }
  const header = startId === doc.rootId
    ? `# ${doc.title}  (${nodeRef(doc.id)}, rootId ${doc.rootId}, revision ${doc.revision})`
    : `# ${doc.title} › ${ancestors(doc, startId).filter(a => a !== doc.rootId).map(a => oneLine(doc.nodes[a]!.text)).concat(oneLine(start.text)).join(' › ')}  (${nodeRef(doc.id, startId)}, revision ${doc.revision})`
  lines.push(header)
  let count = 0
  let truncated = false
  const stack: Array<[string, number]> = []
  const kids = startId === doc.rootId ? start.children : [startId]
  for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i]!, 0])
  while (stack.length > 0) {
    const [id, depth] = stack.pop()!
    const n = doc.nodes[id]
    if (n === undefined) continue
    if (count >= READ_NODE_LIMIT) { truncated = true; break }
    count++
    const pad = '  '.repeat(depth)
    const box = n.checked === true ? '[x] ' : n.checked === false ? '[ ] ' : ''
    const mark = n.ai !== undefined ? MARK[n.ai.kind] + (n.ai.kind === 'edited' && n.ai.prevText !== undefined ? ` (原文: ${oneLine(n.ai.prevText)})` : '') : ''
    const bound = n.sessions !== undefined && n.sessions.length > 0 ? ` ⟨绑定会话 ${n.sessions.length}⟩` : ''
    lines.push(`${pad}- [${id}] ${box}${oneLine(n.text)}${mark}${bound}`)
    if (n.note !== undefined && n.note.length > 0) lines.push(`${pad}  note: ${oneLine(n.note)}`)
    if (n.children.length === 0) continue
    if (depth + 1 > maxDepth) { lines.push(`${pad}  … ${n.children.length} child node(s) not shown (read nodeId ${id})`); continue }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push([n.children[i]!, depth + 1])
  }
  if (truncated) lines.push(`… output truncated at ${READ_NODE_LIMIT} nodes; read a subtree with nodeId`)
  return { text: lines.join('\n'), nodes: count, truncated }
}

function resolve(args: Record<string, unknown>): { docId: string; nodeId?: string } {
  const raw = typeof args.docId === 'string' ? args.docId.trim() : ''
  if (raw.length === 0) throw new AiOpError('docId is required (use action "list" to find one)')
  const ref = raw.startsWith('mindmap://') ? parseRef(raw) : { docId: raw }
  if (ref === null) throw new AiOpError('invalid mindmap:// reference')
  let nodeId = ref.nodeId
  if (args.nodeId !== undefined) {
    if (typeof args.nodeId !== 'string' || !args.nodeId.trim()) throw new AiOpError('invalid nodeId')
    const target = args.nodeId.startsWith('mindmap://') ? parseRef(args.nodeId) : { docId: ref.docId, nodeId: args.nodeId }
    if (!target?.nodeId || target.docId !== ref.docId || (nodeId && target.nodeId !== nodeId)) throw new AiOpError('invalid or conflicting node reference')
    nodeId = target.nodeId
  }
  return nodeId !== undefined ? { docId: ref.docId, nodeId } : { docId: ref.docId }
}

const CREATE_NODE_LIMIT = 1500

function parseCreateItems(raw: unknown): { items: TreeItem[]; count: number } {
  if (raw === undefined) return { items: [], count: 0 }
  if (!Array.isArray(raw)) throw new AiOpError('items must be an array')
  let count = 0
  const walk = (list: unknown[], depth: number): TreeItem[] => {
    if (depth > 200) throw new AiOpError('items depth exceeds 200')
    const out: TreeItem[] = []
    for (const entry of list) {
      if (typeof entry !== 'object' || entry === null) throw new AiOpError('each item must be an object')
      const obj = entry as Record<string, unknown>
      if (typeof obj.text !== 'string') throw new AiOpError('item.text must be a string')
      count++
      if (count > CREATE_NODE_LIMIT) throw new AiOpError(`items exceed ${CREATE_NODE_LIMIT} nodes`)
      const item: TreeItem = { text: obj.text, children: [] }
      if (obj.note !== undefined) {
        if (typeof obj.note !== 'string') throw new AiOpError('item.note must be a string')
        if (obj.note.length > 0) item.note = obj.note
      }
      if (obj.checked !== undefined) {
        if (typeof obj.checked !== 'boolean') throw new AiOpError('item.checked must be a boolean')
        item.checked = obj.checked
      }
      if (obj.children !== undefined) {
        if (!Array.isArray(obj.children)) throw new AiOpError('item.children must be an array')
        item.children = walk(obj.children, depth + 1)
      }
      out.push(item)
    }
    return out
  }
  return { items: walk(raw, 0), count }
}

/** Run one tool call. Never throws: errors come back as `{ ok: false }`. */
export async function runMindmapTool(storage: MindmapStorage, argsIn: unknown, ctx: ToolContext = {}): Promise<ToolResult> {
  const args = typeof argsIn === 'object' && argsIn !== null ? argsIn as Record<string, unknown> : {}
  try {
    switch (args.action) {
      case 'list': {
        const lib = await storage.getLibrary()
        const docs = lib.docs.filter(d => d.trashedAt === undefined).sort((a, b) => b.updatedAt - a.updatedAt)
        const ws = (d: DocMeta): string => (d.workspaceId ? `  workspace ${d.workspaceName ?? d.workspaceId}` : '')
        const rows = docs.map(d => `- ${d.title}  docId ${d.id}${ws(d)}  updated ${new Date(d.updatedAt).toISOString()}`)
        return { ok: true, text: docs.length === 0 ? 'No documents.' : `${docs.length} document(s):\n${rows.join('\n')}`, data: docs.map(d => ({ id: d.id, title: d.title, workspaceId: d.workspaceId ?? null })) }
      }
      case 'read': {
        const { docId, nodeId } = resolve(args)
        const doc = await storage.getDoc(docId)
        if (nodeId !== undefined && !Object.hasOwn(doc.nodes, nodeId)) throw new AiOpError(`unknown nodeId ${nodeId}`)
        const depth = typeof args.depth === 'number' && args.depth >= 0 ? Math.min(Math.floor(args.depth), 200) : 8
        const r = renderOutline(doc, nodeId ?? doc.rootId, depth)
        return { ok: true, text: r.text, data: { docId, revision: doc.revision, nodes: r.nodes, truncated: r.truncated } }
      }
      case 'search': {
        const q = typeof args.query === 'string' ? args.query.trim().slice(0, 200) : ''
        if (q.length === 0) throw new AiOpError('query is required')
        const hits = await storage.search(q, 50)
        const rows = hits.map(h => `- ${h.title}  ${h.nodeId === null ? nodeRef(h.docId) + ' (title)' : nodeRef(h.docId, h.nodeId)}  ${h.snippet}`)
        return { ok: true, text: hits.length === 0 ? 'No matches.' : rows.join('\n'), data: hits }
      }
      case 'create': {
        const title = typeof args.title === 'string' ? args.title.trim() : undefined
        const workspaceId = typeof args.workspaceId === 'string' && args.workspaceId.trim().length > 0 ? args.workspaceId.trim() : undefined
        const workspaceName = typeof args.workspaceName === 'string' && args.workspaceName.trim().length > 0 ? args.workspaceName.trim() : undefined
        const { items, count } = parseCreateItems(args.items)
        const { doc } = await storage.createDoc({ title, workspaceId, workspaceName, items })
        return {
          ok: true,
          text: `Created "${doc.title}" (${nodeRef(doc.id)}, docId ${doc.id}, rootId ${doc.rootId}, revision ${doc.revision}) with ${count} node(s).`,
          data: { docId: doc.id, title: doc.title, rootId: doc.rootId, revision: doc.revision, nodes: count },
        }
      }
      case 'apply': {
        const { docId, nodeId } = resolve(args)
        const rev = args.ifRevision
        if (rev !== undefined && (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 0)) throw new AiOpError('ifRevision must be a non-negative integer')
        const ops = args.ops
        if (!Array.isArray(ops)) throw new AiOpError('ops must be an array')
        const now = (ctx.now ?? Date.now)()
        const r = await storage.mutateDoc(docId, doc => {
          if (rev !== undefined && rev !== doc.revision) throw new AiOpError(`revision mismatch: expected ${rev}, current ${doc.revision}; read again and reconcile`)
          if (nodeId !== undefined) {
            if (!Object.hasOwn(doc.nodes, nodeId)) throw new AiOpError(`unknown nodeId ${nodeId}`)
            const parents = parentMap(doc)
            for (const [index, op] of ops.entries()) {
              let id = op?.op === 'add' ? op.parentId : op?.nodeId
              if (typeof id !== 'string' || !Object.hasOwn(doc.nodes, id)) continue
              while (id !== nodeId && Object.hasOwn(parents, id)) id = parents[id]
              if (id !== nodeId) throw new AiOpError('target outside subtree scope', index)
            }
          }
          const applied = applyAiOps(doc, ops, ctx.sessionId !== undefined ? { now, sessionId: ctx.sessionId } : { now })
          return { doc: applied.doc, result: applied }
        })
        const a = r.result
        const summary = r.changed
          ? `Applied to "${r.doc.title}" (revision ${r.doc.revision}): ${a.added.length} added, ${a.edited.length} edited, ${a.deleted.length} marked for deletion${a.removed.length > 0 ? `, ${a.removed.length} unreviewed AI node(s) removed` : ''}. The user reviews these changes in the mind map.`
          : 'No change (the ops left the document as it was).'
        const ids = a.added.length > 0 ? `\nNew node ids: ${a.added.join(', ')}` : ''
        return { ok: true, text: summary + ids, data: { docId, revision: r.doc.revision, added: a.added, edited: a.edited, deleted: a.deleted, removed: a.removed } }
      }
      default:
        throw new AiOpError('action must be one of list, read, search, create, apply')
    }
  } catch (error) {
    if (error instanceof AiOpError || error instanceof StorageError) return { ok: false, text: 'Error: ' + error.message }
    console.error('[dsh-mindmap] tool failed:', error)
    return { ok: false, text: 'Error: internal failure' }
  }
}
