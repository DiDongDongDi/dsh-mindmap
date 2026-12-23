/**
 * Embed and extract full `OutlineDoc` source data inside a `.mindmap.svg` file,
 * mirroring `.drawio.svg` / `.excalidraw.svg` so a single SVG file is both a
 * renderable Markdown image (`![[name.mindmap.svg]]`) and an editable source.
 * @module dsh-mindmap/shared/mindmapSvg
 */
import { validateDoc, type OutlineDoc } from './model.ts'

const META_RE = /<metadata\b[^>]*\bdata-dsh-mindmap=["']1["'][^>]*>([\s\S]*?)<\/metadata>/i

function utf8ToBase64(text: string): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64')
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

function base64ToUtf8(b64: string): string {
  const clean = b64.replace(/\s+/g, '')
  if (typeof Buffer !== 'undefined') return Buffer.from(clean, 'base64').toString('utf8')
  const bin = atob(clean)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

/**
 * Embed `doc` into `svg` as a `<metadata data-dsh-mindmap="1">` block.
 * Replaces any existing embedded mindmap metadata.
 */
export function embedMindmapInSvg(svg: string, doc: OutlineDoc): string {
  const payload = utf8ToBase64(JSON.stringify(doc))
  const tag = `<metadata data-dsh-mindmap="1" data-encoding="base64">${payload}</metadata>`
  if (META_RE.test(svg)) return svg.replace(META_RE, tag)
  const closeIdx = svg.lastIndexOf('</svg>')
  if (closeIdx < 0) return svg
  return svg.slice(0, closeIdx) + tag + svg.slice(closeIdx)
}

/** Extract and validate an embedded `OutlineDoc` from a `.mindmap.svg` string. */
export function extractMindmapFromSvg(svg: string): OutlineDoc | null {
  const m = META_RE.exec(svg)
  if (m === null) return null
  try {
    const parsed: unknown = JSON.parse(base64ToUtf8(m[1] ?? ''))
    if (validateDoc(parsed) !== null) return null
    return parsed as OutlineDoc
  } catch {
    return null
  }
}
