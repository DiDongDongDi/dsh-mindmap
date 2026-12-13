import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDoc } from '../src/shared/model.ts'
import { ellipsize, layoutMap, MAX_LINES, MAX_TEXT_W, wrap, type Measure } from '../src/client/mapLayout.ts'
import { plainText } from '../src/client/plain.ts'

const measure: Measure = (text, _bold, size = 14) => Array.from(text).length * 8 * size / 14

test('5000 visible single-line labels need one width lookup each, in either layout', () => {
  const items = Array.from({ length: 4999 }, (_, i) => ({ text: '**任务** ' + i, children: [] }))
  const doc = createDoc('Root', 1, items)
  for (const layout of ['right', 'both'] as const) {
    let calls = 0
    const map = layoutMap(doc, doc.rootId, doc.title, (...args) => { calls++; return measure(...args) }, { layout })
    assert.equal(map.nodes.length, 5000)
    assert.equal(calls, map.nodes.length)
    assert.equal(map.nodes.at(-1)!.full, '任务 4998')
    assert.deepEqual(map.nodes.at(-1)!.lines, ['任务 4998'])
  }
})

test('layout stops measuring clipped tails and keeps full tooltips; public wrap is not capped', () => {
  for (const text of ['节'.repeat(20000), 'abc '.repeat(5000), '🪴'.repeat(10000), '段落\n'.repeat(2000)]) {
    const doc = createDoc('T', 1, [{ text, children: [] }])
    let calls = 0
    const map = layoutMap(doc, doc.rootId, doc.title, (...args) => { calls++; return measure(...args) })
    const n = map.nodes[1]!
    assert.equal(n.full, text)
    assert.equal(n.clipped, true)
    assert.equal(n.lines.length, MAX_LINES)
    assert.ok(n.lines.at(-1)!.endsWith('…'))
    assert.ok(calls < 500, 'unexpected width lookups: ' + calls)
    const lines = wrap(text, measure, false)
    assert.ok(lines.length > 100)
    assert.deepEqual(n.lines, ellipsize(lines, measure, false).lines)
  }
})

test('fast and clipped paths match full wrapping for markdown, newlines, spaces and exact boundaries', () => {
  const line = 'x'.repeat(Math.floor(MAX_TEXT_W / 8))
  for (const label of ['', '**[label](https://example.org)**', line, line + 'y', '  leading  ',
    'one ' + line + 'y', '汉字和🪴 mixed '.repeat(60), 'a\nb\nc\nd\ne\nf', 'a\nb\nc\nd\ne\nf\n']) {
    const doc = createDoc('T', 1, [{ text: label, children: [] }])
    const nodes = layoutMap(doc, doc.rootId, label, measure).nodes
    for (const n of nodes) {
      const root = n.depth === 0
      const expected = ellipsize(wrap(label || ' ', measure, root, n.fs), measure, root, n.fs)
      assert.deepEqual({ lines: n.lines, clipped: n.clipped }, expected)
      assert.equal(n.full, plainText(label))
    }
  }
})
