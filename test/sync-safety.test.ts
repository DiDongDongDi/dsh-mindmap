import assert from 'node:assert/strict'
import { test } from 'node:test'
import { api, ApiError } from '../src/client/api.ts'
import { saveOnClose } from '../src/client/useDocument.ts'
import { createDoc, validateDoc, type OutlineDoc } from '../src/shared/model.ts'

test('keepalive uses UTF-8 bytes of the actual save envelope', async t => {
  const doc = createDoc('中文', 1)
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(init)
    return Response.json({ ok: true, value: doc })
  })
  await api.saveDoc(doc, 0, true)
  await api.saveDoc({ ...doc, title: '文'.repeat(23_000) }, 0, true)
  await api.saveDoc(doc, 0)
  assert.ok(String(requests[1]!.body).length < 60_000)
  assert.ok(Buffer.byteLength(String(requests[1]!.body)) > 65_536)
  assert.deepEqual(requests.map(r => r.keepalive), [true, false, false])
})

for (const mode of ['debounced', 'in flight', 'typed during flight'] as const) {
  test(`close merges a 409 with the latest draft: ${mode}`, async t => {
    const base = createDoc('original', 1)
    const remote = { ...base, title: 'outside', revision: 1 }
    const draft = structuredClone(base)
    draft.nodes[draft.rootId]!.note = 'latest'
    const calls: number[] = []
    t.mock.method(api, 'saveDoc', async (doc: OutlineDoc, rev: number) => {
      calls.push(rev)
      assert.equal(doc.revision, rev)
      if (rev === 0) throw new ApiError('conflict', '409', remote)
      return { ...doc, revision: rev + 1 }
    })
    const sent = mode === 'in flight' ? draft : base
    const pending = mode === 'debounced' ? null : { sent, request: api.saveDoc(sent, 0) }
    const saved = await saveOnClose(base, draft, pending)
    assert.ok(saved)
    assert.equal(validateDoc(saved), null)
    assert.equal(saved.title, 'outside')
    assert.equal(saved.nodes[saved.rootId]!.note, 'latest')
    assert.deepEqual(calls, [0, 1])
  })
}

test('a successful in-flight save covers only the snapshot actually sent', async t => {
  const base = createDoc('base', 1)
  const sent = { ...base, title: 'first' }
  const pending = { sent, request: Promise.resolve({ ...sent, revision: 1 }) }
  const calls: number[] = []
  t.mock.method(api, 'saveDoc', async (doc: OutlineDoc, rev: number) => {
    calls.push(rev)
    return { ...doc, revision: rev + 1 }
  })
  assert.equal(await saveOnClose(base, sent, pending), null)
  const saved = await saveOnClose(base, { ...sent, title: 'second' }, pending)
  assert.equal(saved?.title, 'second')
  assert.deepEqual(calls, [1])
})

test('close never retries against an unrelated document or an older backup', async t => {
  const base = { ...createDoc('base', 1), revision: 4 }
  const save = t.mock.method(api, 'saveDoc')
  for (const remote of [{ ...base, revision: 1 }, { ...createDoc('other', 1), revision: 9 }]) {
    const request = Promise.reject(new ApiError('conflict', '409', remote))
    await assert.rejects(saveOnClose(base, base, { sent: base, request }), ApiError)
  }
  assert.equal(save.mock.callCount(), 0)
})

test('a failed in-flight request does not discard later edits on close', async t => {
  const base = createDoc('first', 1)
  const request = Promise.reject(new ApiError('network', 'offline'))
  const save = t.mock.method(api, 'saveDoc', async (doc: OutlineDoc, rev: number) => ({ ...doc, revision: rev + 1 }))
  const saved = await saveOnClose(base, { ...base, title: 'latest' }, { sent: base, request })
  assert.equal(saved?.title, 'latest')
  assert.equal(save.mock.callCount(), 1)
})

test('conflicts on every close attempt stop after two retries', async t => {
  const base = createDoc('base', 1)
  const save = t.mock.method(api, 'saveDoc', async (doc: OutlineDoc, rev: number) => {
    throw new ApiError('conflict', '409', { ...doc, revision: rev + 1 })
  })
  await assert.rejects(saveOnClose(base, base, null), ApiError)
  assert.equal(save.mock.callCount(), 3)
})
