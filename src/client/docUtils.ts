/**
 * Pure, React-free helpers shared by the sidebar and the app shell (unit-tested).
 * @module dsh-mindmap/client/docUtils
 */
import { flatten, type DocMeta, type Folder, type Library, type OutlineDoc } from '../shared/model.ts'
import { parseMarkdown } from '../shared/markdown.ts'
import { parseOpml } from '../shared/opml.ts'
import type { CreateDocBody } from '../shared/api.ts'

/** A library refresh may already have included the newly created document. */
export function addCreatedDoc(lib: Library | null, meta: DocMeta): Library | null {
  if (lib === null || lib.docs.some(d => d.id === meta.id)) return lib
  return { ...lib, docs: [...lib.docs, meta] }
}

/** Use the captured drag id, not a ref that may already have been cleared. */
export function canDropDoc(id: string | null, groupOf: ReadonlyMap<string, string>, targetKey: string): boolean {
  return id !== null && groupOf.has(id) && groupOf.get(id) !== targetKey
}

export interface WorkspaceTarget { workspaceId: string | null; workspaceName?: string }

function bufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

/** A batch keeps its original destination even as each created document opens. */
export async function importDocuments(files: readonly File[], where: WorkspaceTarget, create: (body: CreateDocBody) => Promise<void>): Promise<string> {
  let imported = 0
  const failures: string[] = []
  for (const file of files) {
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error('文件超过 8 MB')
      const base = file.name.replace(/\.[^.]+$/, '')
      if (/\.xmind$/i.test(file.name)) {
        const xmind = bufferToBase64(await file.arrayBuffer())
        await create({ ...where, title: base, xmind })
        imported++
        continue
      }
      const text = await file.text()
      if (/\.svg$/i.test(file.name) && text.includes('data-dsh-mindmap=')) {
        await create({ ...where, title: base.replace(/\.mindmap$/i, ''), mindmapSvg: text })
        imported++
        continue
      }
      const isOpml = /\.(opml|xml)$/i.test(file.name) || /^\s*(?:<\?xml|<opml)/i.test(text)
      const parsed = isOpml ? parseOpml(text) : parseMarkdown(text)
      await create({ ...where, title: parsed.title ?? base, ...(isOpml ? { opml: text } : { markdown: text }) })
      imported++
    } catch (error) {
      failures.push('「' + file.name + '」：' + (error instanceof Error ? error.message : String(error)))
    }
  }
  if (files.length === 1) return failures.length === 0 ? '已导入「' + files[0]!.name + '」' : '导入失败' + failures[0]
  return '已导入 ' + imported + ' 个文件' + (failures.length === 0 ? '' : '，失败 ' + failures.length + ' 个：' + failures[0])
}

export type SortKey = 'updated' | 'title' | 'created'

/** Sorted copy of the document list. */
export function sortDocs(docs: readonly DocMeta[], key: SortKey): DocMeta[] {
  const out = [...docs]
  if (key === 'title') out.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN') || b.updatedAt - a.updatedAt)
  else if (key === 'created') out.sort((a, b) => b.createdAt - a.createdAt)
  else out.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

/** The folder and every folder nested below it. */
export function folderSubtree(folders: readonly Folder[], id: string): Set<string> {
  const out = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) if (f.parentId != null && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true }
  }
  return out
}

/** Node / character / to-do counts for the visible (sub)tree. */
export function countTree(doc: OutlineDoc, rootId: string): { nodes: number; chars: number; todo: number; done: number } {
  let nodes = 0
  let chars = 0
  let todo = 0
  let done = 0
  for (const r of flatten(doc, rootId, false)) {
    const n = doc.nodes[r.id]!
    nodes++
    chars += n.text.replace(/\s/g, '').length + (n.note ?? '').replace(/\s/g, '').length
    if (typeof n.checked === 'boolean') { todo++; if (n.checked) done++ }
  }
  return { nodes, chars, todo, done }
}
