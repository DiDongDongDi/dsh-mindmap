import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDoc, toItems, validateDoc, type OutlineDoc, type TreeItem } from '../src/shared/model.ts'
import * as ops from '../src/shared/ops.ts'
import { parseMarkdown, toMarkdown } from '../src/shared/markdown.ts'
import { parseOpml } from '../src/shared/opml.ts'
import { searchDoc } from '../src/shared/search.ts'
import { findMatches, replaceAll, replaceMatch } from '../src/client/outline/helpers.ts'

const item = (text: string, ...children: TreeItem[]): TreeItem => ({ text, children })
const roots = (doc: OutlineDoc) => doc.nodes[doc.rootId]!.children
const forest = (doc: OutlineDoc) => toItems(doc, roots(doc))

test('Backspace and Delete preserve notes, task state and nested content on a join', () => {
  const doc = createDoc('t', 1, [{ ...item('a'), note: 'one' }, { ...item('b', item('kid')), note: 'two', checked: false }])
  const [a, b] = roots(doc)
  for (const r of [ops.backspaceAtStart(doc, b!, a), ops.deleteAtEnd(doc, a!)]) {
    assert.ok(r)
    assert.equal(validateDoc(r.doc), null)
    assert.deepEqual(forest(r.doc), [{ ...item('ab', item('kid')), note: 'one\ntwo', checked: false }])
    assert.equal(r.caret, 1)
  }
  assert.equal(roots(doc).length, 2)
})

test('Backspace preserves notes on parent/descendant joins and keeps non-empty metadata', () => {
  const doc = createDoc('t', 1, [item('a', { ...item('kid'), note: 'first' }), { ...item('b'), note: 'second' }])
  const [a, b] = roots(doc)
  const kid = doc.nodes[a!]!.children[0]!
  assert.equal(ops.backspaceAtStart(doc, kid, a)!.doc.nodes[a!]!.note, 'first')
  assert.equal(ops.backspaceAtStart(doc, b!, kid)!.doc.nodes[kid]!.note, 'first\nsecond')
  assert.equal(ops.backspaceAtStart(ops.setText(doc, b!, ''), b!, kid), null)
  assert.equal(ops.backspaceAtStart(ops.setText(doc, a!, ''), a!, undefined), null)
})

test('implicit joins never erase a bound session or pending AI decision', () => {
  const doc = createDoc('t', 1, [item('a'), item('b')])
  const [a, b] = roots(doc)
  doc.nodes[b!]!.sessions = [{ id: 'session', createdAt: 1 }]
  assert.equal(ops.deleteAtEnd(doc, a!), null)
  assert.equal(ops.backspaceAtStart(doc, b!, a), null)
  delete doc.nodes[b!]!.sessions
  doc.nodes[b!]!.ai = { kind: 'deleted', at: 1 }
  assert.equal(ops.deleteAtEnd(doc, a!), null)
  assert.equal(ops.backspaceAtStart(doc, b!, a), null)
})

test('Enter on last blank child cannot escape the zoom root', () => {
  const doc = createDoc('t', 1, [item('zoom', item(''))])
  const zoom = roots(doc)[0]!
  const r = ops.splitAt(doc, doc.nodes[zoom]!.children[0]!, 0, zoom)
  assert.deepEqual(forest(r.doc), [item('zoom', item(''), item(''))])
})

test('batch delete removes selected subtrees once without touching surviving nodes', () => {
  const doc = createDoc('t', 1, [item('a', item('kid')), item('b', item('x'), item('y')), item('c')])
  const [a, b, c] = roots(doc)
  const x = doc.nodes[b!]!.children[0]!
  const next = ops.deleteMany(doc, [a!, doc.nodes[a!]!.children[0]!, x, x, 'missing'])
  assert.equal(validateDoc(next), null)
  assert.deepEqual(forest(next), [item('b', item('y')), item('c')])
  assert.equal(next.nodes[c!], doc.nodes[c!])
  assert.equal(ops.deleteMany(doc, [doc.rootId]), doc)
})

test('replace skips matches invalidated by edits and handles literal replacement in both fields', () => {
  const doc = createDoc('t', 1, [{ ...item('aa aa'), note: 'aa' }])
  const id = roots(doc)[0]!
  const hits = findMatches(doc, doc.rootId, 'aa', true)
  const changed = ops.setText(doc, id, 'bb bb')
  assert.equal(replaceMatch(changed, hits[0]!, 'X'), changed)
  assert.deepEqual(forest(replaceAll(changed, hits, '$&')), [{ ...item('bb bb'), note: '$&' }])
  assert.deepEqual(forest(replaceAll(doc, hits, '')), [item(' ')])
  assert.equal(replaceAll(doc, hits, 'aa'), doc)
})

test('search normalizes repeated whitespace consistently and keeps hits in snippets', () => {
  const doc = createDoc('t', 1, [{ ...item('a' + ' '.repeat(80) + 'Needle'), note: 'two\n  words' }])
  assert.match(searchDoc(doc, 't', 'needle')[0]!.snippet, /Needle/)
  assert.equal(searchDoc(doc, 't', 'two words').length, 1)
  assert.equal(searchDoc(doc, 'two  words', 'two words', 1)[0]!.nodeId, null)
})

test('Markdown round trip keeps C#, empty soft lines and literal escape prefixes', () => {
  const items = [item('a\n\n', item('kid')), item('a\n  \nb\n\\'), item('&#32;literal'), item('\\[x] literal'), item('x\ty'), item(' &#32;'), item('　中文\n\t- x'), item('x\n&#xA;')]
  const doc = createDoc('C#', 1, items)
  assert.deepEqual(parseMarkdown(toMarkdown(doc)), { title: 'C#', items })
  assert.equal(parseMarkdown('# Title ###').title, 'Title')
})

test('OPML ignores commented and out-of-body outline elements and rejects truncated trees', () => {
  const xml = '<opml><body><!-- <outline text="ghost"/> --><outline text="real"/></body><outline text="outside"/></opml>'
  assert.deepEqual(parseOpml(xml).items, [item('real')])
  assert.throws(() => parseOpml('<opml><head/></opml>'))
  assert.throws(() => parseOpml('<opml><body><outline text="lost"></body></opml>'))
})
