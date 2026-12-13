import test from 'node:test'
import assert from 'node:assert/strict'
import { addCreatedDoc, canDropDoc, importDocuments } from '../src/client/docUtils.ts'
import type { CreateDocBody } from '../src/shared/api.ts'
import type { DocMeta, Library } from '../src/shared/model.ts'

test('sidebar drop validates the captured document after drag cleanup', () => {
  const groupOf = new Map([['a', 'alpha'], ['b', '']])
  const drag: { current: string | null } = { current: 'a' }
  const captured = drag.current
  drag.current = null
  assert.equal(canDropDoc(captured, groupOf, 'beta'), true)
  assert.equal(canDropDoc(captured, groupOf, ''), true)
  assert.equal(canDropDoc('b', groupOf, 'alpha'), true)
  assert.equal(canDropDoc(captured, groupOf, 'alpha'), false)
  assert.equal(canDropDoc(drag.current, groupOf, 'beta'), false)
  assert.equal(canDropDoc('missing', groupOf, 'beta'), false)
})

test('a library refresh before the create response does not duplicate or revert a document', () => {
  const meta: DocMeta = { id: 'a', title: 'draft', favorite: false, folderId: null, updatedAt: 1, createdAt: 1 }
  const lib: Library = { schema: 1, folders: [], docs: [] }
  const refreshed = addCreatedDoc(lib, { ...meta, favorite: true })
  assert.equal(lib.docs.length, 0)
  assert.equal(refreshed?.docs.length, 1)
  assert.equal(addCreatedDoc(refreshed, meta), refreshed)
  assert.equal(refreshed?.docs[0]?.favorite, true)
})

test('group import preserves the destination for both formats and reports partial failure', async () => {
  const where = { workspaceId: 'b', workspaceName: 'Beta' }
  const bodies: CreateDocBody[] = []
  const xml = '<opml><body><outline text="A"/></body></opml>'
  const md = '# New\n- Item'
  const message = await importDocuments([
    new File(['not xml'], 'bad.opml'), new File([xml], 'list.xml'), new File([md], 'test.md'),
  ], where, async body => { bodies.push(body) })
  assert.deepEqual(bodies, [{ ...where, title: 'list', opml: xml }, { ...where, title: 'New', markdown: md }])
  assert.match(message, /已导入 2 .*失败 1 .*bad.opml/)
})

test('a rejected create in 未归类 is not reported as imported', async () => {
  const message = await importDocuments([new File(['- A'], 'a.md')], { workspaceId: null }, async body => {
    assert.equal(body.workspaceId, null)
    throw new Error('quota')
  })
  assert.match(message, /^导入失败.*a.md.*quota/)
  assert.doesNotMatch(message, /已导入/)
})
