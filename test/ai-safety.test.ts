import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDoc, validateDoc } from '../src/shared/model.ts'
import { applyAiOps, reviewAi, nodeRef, pendingAi } from '../src/shared/aiOps.ts'
import { MindmapStorage } from '../src/host/storage.ts'
import { runMindmapTool } from '../src/host/tools.ts'
import { mergeDocs } from '../src/shared/merge.ts'
import { retainManualEdits } from '../src/shared/aiOps.ts'

test('reject restores only the suggestion, not concurrent typing or notes', () => {
  const base = createDoc('实验', 1)
  const id = base.nodes[base.rootId].children[0]!
  const theirs = applyAiOps(base, [{ op: 'edit', nodeId: id, text: 'AI', checked: true }], { now: 2 }).doc
  const mine = structuredClone(base)
  mine.nodes[id].text = '人工输入'
  mine.nodes[id].note = '中文备注'
  const merged = mergeDocs(base, mine, theirs).doc
  assert.equal(merged.nodes[id].checked, true)
  assert.deepEqual(reviewAi(merged, [id], 'reject').nodes[id], mine.nodes[id])
  const manual = { ...theirs, nodes: { ...theirs.nodes, [id]: { ...theirs.nodes[id], text: mine.nodes[id].text } } }
  assert.equal(retainManualEdits(theirs, manual).nodes[id].ai, undefined)
  assert.equal(theirs.nodes[id].ai?.kind, 'edited')
})

test('mixed subtree: AI retraction cannot discard accepted work; reject keeps its path only', () => {
  const doc = createDoc('课题', 1)
  const r = applyAiOps(doc, [{ op: 'add', parentId: doc.rootId, text: '计划', children: [{ text: '已确认' }, { text: '待审' }] }], { now: 1 })
  const [parent, kept, other] = r.added
  const mixed = reviewAi(r.doc, [kept], 'accept')
  assert.throws(() => applyAiOps(mixed, [{ op: 'delete', nodeId: parent }], { now: 2 }), /review/)
  const rejected = reviewAi(mixed, [parent], 'reject')
  assert.equal(rejected.nodes[kept].text, '已确认')
  assert.deepEqual(rejected.nodes[parent].children, [kept])
  assert.equal(rejected.nodes[other], undefined)
  assert.deepEqual(pendingAi(rejected), [])
  assert.equal(validateDoc(rejected), null)
})

test('tool: scoped, atomic writes and optimistic concurrency', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mindmap-ai-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new MindmapStorage(dir)
  const { doc } = await store.createDoc({ title: '研究', items: [{ text: '一', children: [] }, { text: '二', children: [] }] })
  const [a, b] = doc.nodes[doc.rootId].children
  const ref = nodeRef(doc.id, a)
  const apply = (ops: unknown[], ifRevision: unknown = doc.revision) => runMindmapTool(store, { action: 'apply', docId: ref, ifRevision, ops })
  const add = { op: 'add', parentId: a, text: '研究结论' }
  assert.match((await apply([add, { op: 'edit', nodeId: b, text: '越界' }])).text, /op #1.*scope/)
  assert.match((await apply([add], '0')).text, /ifRevision/)
  assert.match((await apply([{ ...add, children: [null] }])).text, /op #0/)
  for (const nodeId of ['constructor', 'mindmap://bad', nodeRef('abcdef', a), b]) {
    assert.equal((await runMindmapTool(store, { action: 'read', docId: ref, nodeId })).ok, false)
  }
  const results = await Promise.all([apply([add]), apply([add])])
  assert.equal(results.filter(r => r.ok).length, 1)
  assert.match(results.find(r => !r.ok)!.text, /revision.*read/i)
  const saved = await store.getDoc(doc.id)
  assert.equal(saved.revision, doc.revision + 1)
  assert.equal(saved.nodes[a].children.length, 1)
  assert.equal(saved.nodes[b].text, '二')
})
