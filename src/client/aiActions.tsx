/**
 * AI and conversation actions of the editor: node-menu entries (review AI
 * changes, start a node-bound session, insert into the chat, copy the AI
 * reference / file path), the bound-session menu and the header badge listing
 * pending AI changes. Every document change goes through DocumentState.apply
 * so it is saved and undoable.
 * @module dsh-mindmap/client/aiActions
 */
import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { OutlineDoc } from '../shared/model.ts'
import { bindSession, nodeRef, pendingAi, reviewAi, unbindSession } from '../shared/aiOps.ts'
import { api, ApiError } from './api.ts'
import { reviewMenu } from './ai.ts'
import { bridge, onBridge, type ChatBridge, type HostBridge } from './bridge.ts'
import { nodeLabel, nodePath, nodeQuote, nodeSessionPrompt } from './nodeSession.ts'
import type { DocumentState } from './useDocument.ts'
import type { DialogApi, MenuEntry, MenuState } from './ui.tsx'

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const KIND_LABEL = { added: '新增', edited: '修改', deleted: '删除' } as const

function ReviewPanel({ doc, list, reveal, decide }: {
  doc: OutlineDoc
  list: ReturnType<typeof pendingAi>
  reveal(id: string): void
  decide(ids: string[], decision: 'accept' | 'reject'): void
}): ReactNode {
  const [index, setIndex] = useState(0)
  const { id, kind } = list[index]!
  const n = doc.nodes[id]!
  const m = n.ai!
  const check = (v?: boolean | null) => v == null ? '非待办' : v ? '已完成' : '未完成'
  const content = (label: string, text: string, note?: string, checked?: boolean | null) => (
    <div className="mm-ai-version">
      <strong>{label} · {check(checked)}</strong>
      <div>{text || '（空节点）'}</div>
      {note ? <div>备注：{note}</div> : null}
    </div>
  )
  return (
    <div className="mm-ai-review">
      <div className="mm-ai-controls">
        <button className="mm-btn mm-mini" disabled={!index} onClick={() => setIndex(index - 1)}>上一处</button>
        <span aria-live="polite">{index + 1} / {list.length} · {KIND_LABEL[kind]}</span>
        <button className="mm-btn mm-mini" disabled={index === list.length - 1} onClick={() => setIndex(index + 1)}>下一处</button>
      </div>
      <button className="mm-link-btn" onClick={() => reveal(id)}>定位：{nodePath(doc, id)}</button>
      <div key={id} className="mm-ai-versions" tabIndex={0}>
        {m.prevText !== undefined ? content('原内容', m.prevText, m.prevNote, m.prevChecked) : null}
        {content(kind === 'deleted' ? '待删除' : '建议内容', n.text, n.note, n.checked)}
      </div>
      {kind === 'deleted' ? <div>接受将删除此节点及其全部子节点。</div> : null}
      {kind === 'added' && n.children.length > 0 ? <div>拒绝会一并撤回下级新增，保留人工内容及其路径。</div> : null}
      <div className="mm-ai-controls">
        <button className="mm-btn mm-primary" onClick={() => decide([id], 'accept')}>接受此处</button>
        <button className="mm-btn" onClick={() => decide([id], 'reject')}>拒绝此处</button>
      </div>
      {list.length > 1 ? <div className="mm-ai-controls">
        <button className="mm-btn mm-mini" onClick={() => decide(list.map(p => p.id), 'accept')}>全部接受（{list.length}）</button>
        <button className="mm-btn mm-mini" onClick={() => decide(list.map(p => p.id), 'reject')}>全部拒绝（{list.length}）</button>
      </div> : null}
    </div>
  )
}

/** Current host bridge (re-renders when the client entry replaces it). */
export function useBridge(): HostBridge {
  return useSyncExternalStore(onBridge, bridge, bridge)
}

export interface AiActionsInput {
  doc: OutlineDoc | null
  state: DocumentState
  dialogs: DialogApi
  /** Set in the right-sidebar view: the conversation next to the map. */
  chat?: ChatBridge
  onMenu(menu: MenuState): void
  /** Reveal and focus a node (switches to the outline). */
  reveal(id: string): void
}

export interface AiActions {
  /** Entries appended to a node's context menu. */
  extraMenu(id: string): MenuEntry[]
  /** Open the bound-sessions menu of a node at (x, y). */
  sessionsMenu(id: string, x: number, y: number): void
  /** Pending AI changes in the document. */
  pending: number
  /** Open the pending-changes list at (x, y). */
  pendingMenu(x: number, y: number): void
}

/** Hook building the AI / conversation actions for the open document. */
export function useAiActions(input: AiActionsInput): AiActions {
  const host = useBridge()
  const ref = useRef(input)
  ref.current = input
  const hostRef = useRef(host)
  hostRef.current = host

  const copy = useCallback((text: string, done: string): void => {
    void navigator.clipboard.writeText(text).then(() => ref.current.dialogs.toast(done), () => ref.current.dialogs.toast('无法写入剪贴板'))
  }, [])

  /** Apply a document change with an undo toast. */
  const applyWithUndo = useCallback((next: OutlineDoc, message: string): void => {
    const { state, dialogs } = ref.current
    state.apply(next)
    dialogs.toast(message, { label: '撤销', onClick: () => ref.current.state.undo() })
  }, [])

  const startSession = useCallback(async (id: string): Promise<void> => {
    const { doc, state, dialogs, chat } = ref.current
    const h = hostRef.current
    if (doc === null || h.newSession === undefined) return
    try {
      const sid = await h.newSession(nodeSessionPrompt(doc, id), chat?.sessionId)
      const cur = ref.current.state.doc
      if (cur !== null && cur.id === doc.id && cur.nodes[id] !== undefined) {
        state.apply(bindSession(cur, id, { id: sid, title: nodeLabel(cur, id).slice(0, 120), createdAt: Date.now() }))
        await state.flush()
      }
      h.openSession?.(sid)
      // Put the map next to the new conversation once it is on screen.
      const beside = (): boolean => h.openBeside?.({ docId: doc.id, nodeId: id }, sid) ?? false
      window.setTimeout(() => { if (!beside()) window.setTimeout(beside, 900) }, 300)
      dialogs.toast('已新建会话并填好草稿，确认后发送即可')
    } catch (error) {
      dialogs.toast('新建会话失败：' + errText(error))
    }
  }, [])

  const copyPath = useCallback(async (docId: string): Promise<void> => {
    try {
      const info = await api.info()
      const sep = info.docsDir.includes('\\') ? '\\' : '/'
      copy(info.docsDir + sep + docId + '.json', '已复制文件路径（仅供只读参考；请让 AI 用 mindmap 工具修改，直接改文件不会留痕）')
    } catch (error) {
      // An unknown route means the host still runs an older plugin build (new page, old host).
      const stale = error instanceof ApiError && error.code === 'not_found'
      ref.current.dialogs.toast(stale ? '获取路径失败：思维导图服务仍是旧版本，请重启 DSH 后再试' : '获取路径失败：' + errText(error))
    }
  }, [copy])

  const sessionItems = useCallback((id: string): MenuEntry[] => {
    const { doc, state } = ref.current
    const h = hostRef.current
    const links = doc?.nodes[id]?.sessions ?? []
    if (doc === null || links.length === 0) return []
    const title = (l: { id: string; title?: string }): string => h.sessionTitle?.(l.id) ?? l.title ?? l.id
    const items: MenuEntry[] = [{ kind: 'label', label: '关联的会话' }]
    for (const l of links) {
      const gone = h.sessionExists?.(l.id) === false
      items.push({ label: (gone ? '（已不存在）' : '打开：') + title(l), disabled: gone || h.openSession === undefined, onSelect: () => h.openSession?.(l.id) })
    }
    for (const l of links) {
      items.push({ label: '解除关联：' + title(l), onSelect: () => {
        const cur = state.doc
        if (cur !== null) applyWithUndo(unbindSession(cur, id, l.id), '已解除关联')
      } })
    }
    return items
  }, [applyWithUndo])

  const extraMenu = useCallback((id: string): MenuEntry[] => {
    const { doc, chat } = ref.current
    const h = hostRef.current
    if (doc === null) return []
    const items: MenuEntry[] = reviewMenu(doc, id, (next, message) => {
      if (ref.current.state.doc !== doc) return ref.current.dialogs.toast('文档已更新，请重新审阅')
      applyWithUndo(next, message)
    })
    if (items.length > 0) items.push({ kind: 'sep' })
    items.push({ kind: 'label', label: 'AI 与会话' })
    if (h.newSession !== undefined) items.push({ label: '以此节点新建会话', onSelect: () => void startSession(id) })
    if (chat !== undefined) items.push({ label: '插入到对话', onSelect: () => {
      const cur = ref.current.state.doc
      if (cur === null || cur.nodes[id] === undefined) return
      const q = nodeQuote(cur, id)
      if (!chat.insertQuote(q.text, q.summary)) copy(q.text, '无法插入输入框，已复制到剪贴板')
    } })
    const sess = sessionItems(id)
    if (sess.length > 0) items.push(...sess)
    items.push({ label: '复制 AI 引用', onSelect: () => copy(nodeRef(doc.id, id === doc.rootId ? undefined : id), '已复制引用；在对话里发给 AI，它会用 mindmap 工具读取') })
    items.push({ label: '复制文档文件路径', onSelect: () => void copyPath(doc.id) })
    return items
  }, [applyWithUndo, startSession, sessionItems, copy, copyPath])

  const sessionsMenu = useCallback((id: string, x: number, y: number): void => {
    const items = sessionItems(id)
    if (items.length > 0) ref.current.onMenu({ x, y, items })
  }, [sessionItems])

  const pendingList = useMemo(() => (input.doc === null ? [] : pendingAi(input.doc)), [input.doc])

  const pendingMenu = useCallback((_x: number, _y: number): void => {
    const { doc, dialogs, reveal } = ref.current
    if (doc === null) return
    const list = pendingAi(doc)
    if (!list.length) return
    dialogs.show({ title: `审阅 AI 修改（${list.length}）`, body: close => (
      <ReviewPanel doc={doc} list={list} reveal={id => { close(); reveal(id) }} decide={(ids, decision) => {
        close()
        if (ref.current.state.doc !== doc) return dialogs.toast('文档已更新，请重新审阅')
        applyWithUndo(reviewAi(doc, ids, decision), (decision === 'accept' ? '已接受' : '已拒绝') + ' AI 修改，可撤销')
      }} />
    ) })
  }, [applyWithUndo])

  return { extraMenu, sessionsMenu, pending: pendingList.length, pendingMenu }
}

/** Header badge: number of pending AI changes; opens the review list. */
export function PendingBadge(props: { count: number; onOpen(x: number, y: number): void }): ReactNode {
  if (props.count === 0) return null
  return (
    <button type="button" className="mm-ai-badge" title="AI 修改待审阅" onClick={e => { const r = e.currentTarget.getBoundingClientRect(); props.onOpen(r.left, r.bottom + 4) }}>
      <span className="mm-ai-dot mm-ai-edited" aria-hidden="true" />AI 修改 {props.count}
    </button>
  )
}
