/**
 * XMind (.xmind) import parser.
 *
 * A `.xmind` file is a ZIP archive containing either:
 * - `content.json` (XMind ZEN / 2020+): an array of sheets with `rootTopic`.
 * - `content.xml` (XMind 8 and earlier): XML `<xmap-content>` with `<sheet>` and `<topic>` elements.
 *
 * Uses Node's built-in `node:zlib` so no third-party ZIP dependency is needed.
 * @module dsh-mindmap/host/xmind
 */
import { inflateRawSync } from 'node:zlib'
import type { TreeItem } from '../shared/model.ts'

const MAX_ENTRY_BYTES = 16 * 1024 * 1024
const MAX_DEPTH = 200

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50

function invalid(detail?: string): Error {
  return new Error(detail ? `不是有效的 XMind 文件（${detail}）` : '不是有效的 XMind 文件')
}

/** Extract a single entry by exact path from a ZIP buffer. Returns null if not found. */
function readZipEntry(buf: Buffer, targetName: string): Buffer | null {
  // Locate End of Central Directory (search backwards from end, max comment 65535 bytes).
  const minPos = Math.max(0, buf.length - 65557)
  let eocd = -1
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw invalid('非 ZIP 格式')

  const totalEntries = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdOffset + cdSize > buf.length) throw invalid('ZIP 目录损坏')

  let pos = cdOffset
  for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i++) {
    if (buf.readUInt32LE(pos) !== CD_SIG) throw invalid('ZIP 目录项损坏')
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const uncompSize = buf.readUInt32LE(pos + 24)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOffset = buf.readUInt32LE(pos + 42)
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    pos += 46 + nameLen + extraLen + commentLen

    if (name !== targetName) continue
    if (uncompSize > MAX_ENTRY_BYTES) throw invalid('内容过大')
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LFH_SIG) {
      throw invalid('ZIP 文件头损坏')
    }
    const lfhNameLen = buf.readUInt16LE(localOffset + 26)
    const lfhExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > buf.length) throw invalid('ZIP 数据截断')
    const raw = buf.subarray(dataStart, dataEnd)
    if (method === 0) return raw
    if (method === 8) {
      const out = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES })
      return out
    }
    throw invalid(`不支持的压缩方式 ${method}`)
  }
  return null
}

// ---------- content.json (XMind ZEN / 2020+) ----------

interface XmindJsonTopic {
  title?: unknown
  notes?: { plain?: { content?: unknown } }
  markers?: Array<{ markerId?: unknown }>
  children?: { attached?: unknown; detached?: unknown }
}

interface XmindJsonSheet {
  title?: unknown
  rootTopic?: XmindJsonTopic
}

function cleanText(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : ''
}

function parseMarkers(markers: unknown): boolean | undefined {
  if (!Array.isArray(markers)) return undefined
  for (const m of markers) {
    const id = typeof m === 'object' && m !== null ? (m as { markerId?: unknown }).markerId : undefined
    if (typeof id !== 'string') continue
    if (id === 'task-done') return true
    if (id.startsWith('task-')) return false
  }
  return undefined
}

function convertJsonTopic(topic: XmindJsonTopic, depth: number): TreeItem {
  if (depth > MAX_DEPTH) throw invalid(`层级超过 ${MAX_DEPTH} 级`)
  const item: TreeItem = { text: cleanText(topic.title), children: [] }
  const note = cleanText(topic.notes?.plain?.content)
  if (note.trim().length > 0) item.note = note
  const checked = parseMarkers(topic.markers)
  if (checked !== undefined) item.checked = checked
  const lists = [topic.children?.attached, topic.children?.detached]
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const child of list) {
      if (typeof child === 'object' && child !== null) {
        item.children.push(convertJsonTopic(child as XmindJsonTopic, depth + 1))
      }
    }
  }
  return item
}

function parseContentJson(raw: string): { title?: string; items: TreeItem[] } {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw invalid('content.json 解析失败')
  }
  if (!Array.isArray(data) || data.length === 0) throw invalid('content.json 缺少画布')
  const sheets = data.filter((s): s is XmindJsonSheet => typeof s === 'object' && s !== null && typeof (s as XmindJsonSheet).rootTopic === 'object' && (s as XmindJsonSheet).rootTopic !== null)
  if (sheets.length === 0) throw invalid('content.json 缺少中心主题')

  if (sheets.length === 1) {
    const root = convertJsonTopic(sheets[0]!.rootTopic!, 0)
    const title = root.text.trim() || cleanText(sheets[0]!.title).trim()
    return title.length > 0 ? { title, items: root.children } : { items: root.children }
  }

  // Multiple sheets: keep each sheet as a top-level branch so nothing is lost.
  const items: TreeItem[] = []
  for (const sheet of sheets) {
    const root = convertJsonTopic(sheet.rootTopic!, 1)
    const sheetTitle = cleanText(sheet.title).trim()
    if (!root.text.trim() && sheetTitle.length > 0) root.text = sheetTitle
    items.push(root)
  }
  const firstTitle = cleanText(sheets[0]!.title).trim() || items[0]!.text.trim()
  return firstTitle.length > 0 ? { title: firstTitle, items } : { items }
}

// ---------- content.xml (XMind 8 and earlier) ----------

function unescXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (_m, ent: string) => {
    if (ent === 'lt') return '<'
    if (ent === 'gt') return '>'
    if (ent === 'quot') return '"'
    if (ent === 'apos') return "'"
    if (ent === 'amp') return '&'
    const code = ent[1] === 'x' ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10)
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

interface XmlTopicFrame {
  item: TreeItem
  hasTitle: boolean
}

function parseContentXml(xml: string): { title?: string; items: TreeItem[] } {
  const source = xml.replace(/<!--[\s\S]*?-->/g, '')
  if (!/<xmap-content\b/i.test(source)) throw invalid('content.xml 缺少 xmap-content')

  const sheetRoots: Array<{ sheetTitle: string; root: TreeItem }> = []
  const topicStack: XmlTopicFrame[] = []
  let inSheet = false
  let currentSheetTitle = ''
  let currentSheetRoot: TreeItem | null = null
  let inNotes = false

  // Tokenize relevant tags and text inside <title> / <plain>.
  const tokenRe = /<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g
  let captureTag: 'title' | 'plain' | null = null
  let captureBuf = ''
  let m: RegExpExecArray | null

  while ((m = tokenRe.exec(source)) !== null) {
    if (m[5] !== undefined) {
      if (captureTag !== null) captureBuf += m[5]
      continue
    }
    const closing = m[1] === '/'
    const tag = m[2]!.toLowerCase()
    const selfClosing = m[4] === '/'

    if (!closing) {
      if (tag === 'sheet') {
        inSheet = true
        currentSheetTitle = ''
        currentSheetRoot = null
      } else if (tag === 'topic' && inSheet) {
        if (topicStack.length >= MAX_DEPTH) throw invalid(`层级超过 ${MAX_DEPTH} 级`)
        const item: TreeItem = { text: '', children: [] }
        if (topicStack.length === 0) currentSheetRoot = item
        else topicStack[topicStack.length - 1]!.item.children.push(item)
        if (!selfClosing) topicStack.push({ item, hasTitle: false })
      } else if (tag === 'notes' && !selfClosing) {
        inNotes = true
      } else if (tag === 'title' && !selfClosing) {
        captureTag = 'title'
        captureBuf = ''
      } else if (tag === 'plain' && inNotes && !selfClosing) {
        captureTag = 'plain'
        captureBuf = ''
      }
    } else {
      if (tag === 'title' && captureTag === 'title') {
        const text = unescXml(captureBuf).replace(/\r\n?/g, '\n')
        if (topicStack.length > 0 && !topicStack[topicStack.length - 1]!.hasTitle) {
          topicStack[topicStack.length - 1]!.item.text = text
          topicStack[topicStack.length - 1]!.hasTitle = true
        } else if (inSheet && topicStack.length === 0 && currentSheetTitle.length === 0) {
          currentSheetTitle = text.trim()
        }
        captureTag = null
        captureBuf = ''
      } else if (tag === 'plain' && captureTag === 'plain') {
        const note = unescXml(captureBuf).replace(/\r\n?/g, '\n')
        if (topicStack.length > 0 && note.trim().length > 0) {
          topicStack[topicStack.length - 1]!.item.note = note
        }
        captureTag = null
        captureBuf = ''
      } else if (tag === 'notes') {
        inNotes = false
      } else if (tag === 'topic') {
        topicStack.pop()
      } else if (tag === 'sheet') {
        if (currentSheetRoot !== null) {
          sheetRoots.push({ sheetTitle: currentSheetTitle, root: currentSheetRoot })
        }
        inSheet = false
        currentSheetRoot = null
      }
    }
  }

  if (sheetRoots.length === 0) throw invalid('content.xml 缺少中心主题')
  if (sheetRoots.length === 1) {
    const { sheetTitle, root } = sheetRoots[0]!
    const title = root.text.trim() || sheetTitle
    return title.length > 0 ? { title, items: root.children } : { items: root.children }
  }
  const items = sheetRoots.map(({ sheetTitle, root }) => {
    if (!root.text.trim() && sheetTitle.length > 0) root.text = sheetTitle
    return root
  })
  const title = sheetRoots[0]!.sheetTitle || items[0]!.text.trim()
  return title.length > 0 ? { title, items } : { items }
}

/** Parse a `.xmind` ZIP buffer into a document title and outline tree. */
export function parseXmind(buf: Buffer): { title?: string; items: TreeItem[] } {
  if (buf.length < 22) throw invalid('文件过小')
  const jsonEntry = readZipEntry(buf, 'content.json')
  if (jsonEntry !== null) return parseContentJson(jsonEntry.toString('utf8'))
  const xmlEntry = readZipEntry(buf, 'content.xml')
  if (xmlEntry !== null) return parseContentXml(xmlEntry.toString('utf8'))
  throw invalid('缺少 content.json 或 content.xml')
}
