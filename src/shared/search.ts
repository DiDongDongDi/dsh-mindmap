/**
 * Case-insensitive search over document titles, node text and notes. A
 * document can be reduced to a compact index (pre-order text entries) so the
 * host can search without keeping whole documents in memory.
 * @module dsh-mindmap/shared/search
 */
import type { OutlineDoc } from './model.ts'

/** One hit: a title hit has nodeId null. */
export interface SearchHit {
  docId: string
  title: string
  nodeId: string | null
  snippet: string
}

/** Compact searchable form of one document. */
export interface DocIndex {
  docId: string
  revision: number
  /** Pre-order [nodeId, text, note] triples. */
  entries: Array<[string, string, string]>
}

function matchingSnippet(text: string, query: string): string | null {
  const flat = text.replace(/\s+/g, ' ')
  const at = flat.toLowerCase().indexOf(query)
  if (at < 0) return null
  const start = Math.max(0, at - 24)
  const end = Math.min(flat.length, at + query.length + 40)
  return (start > 0 ? '…' : '') + flat.slice(start, end) + (end < flat.length ? '…' : '')
}

/** Build the index of a document (iterative pre-order). */
export function indexDoc(doc: OutlineDoc): DocIndex {
  const entries: Array<[string, string, string]> = []
  const stack = (doc.nodes[doc.rootId]?.children ?? []).slice().reverse()
  while (stack.length > 0) {
    const id = stack.pop()!
    const n = doc.nodes[id]
    if (n === undefined) continue
    entries.push([id, n.text, n.note ?? ''])
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]!)
  }
  return { docId: doc.id, revision: doc.revision, entries }
}

/** Search an index; returns at most limit hits (title first, then nodes in outline order). */
export function searchIndex(index: DocIndex, title: string, query: string, limit = 20): SearchHit[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ')
  if (q.length === 0 || limit <= 0) return []
  const hits: SearchHit[] = []
  const titleHit = matchingSnippet(title, q)
  if (titleHit !== null) hits.push({ docId: index.docId, title, nodeId: null, snippet: titleHit })
  for (const [id, text, note] of index.entries) {
    if (hits.length >= limit) break
    const snippet = matchingSnippet(text, q) ?? (note.length > 0 ? matchingSnippet(note, q) : null)
    if (snippet !== null) hits.push({ docId: index.docId, title, nodeId: id, snippet })
  }
  return hits
}

/** Search one document; returns at most limit hits. */
export function searchDoc(doc: OutlineDoc, title: string, query: string, limit = 20): SearchHit[] {
  return searchIndex(indexDoc(doc), title, query, limit)
}
