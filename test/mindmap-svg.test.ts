import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createDoc } from '../src/shared/model.ts'
import { embedMindmapInSvg, extractMindmapFromSvg } from '../src/shared/mindmapSvg.ts'

describe('mindmapSvg embed/extract', () => {
  it('embeds full OutlineDoc inside SVG and extracts it losslessly', () => {
    const doc = createDoc('故障处理', 1700000000000, [
      { text: '告警过滤', note: '3分钟抖动过滤', checked: true, children: [{ text: '算法判断', children: [] }] },
      { text: '初因分析', children: [{ text: '信息收集', children: [] }] },
    ])
    const baseSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200"/></svg>'
    const embedded = embedMindmapInSvg(baseSvg, doc)
    assert.match(embedded, /data-dsh-mindmap="1"/)

    const restored = extractMindmapFromSvg(embedded)
    assert.ok(restored !== null)
    assert.deepEqual(restored, doc)

    // Re-embedding replaces existing metadata instead of duplicating it.
    const doc2 = { ...doc, title: '故障处理 v2' }
    const reEmbedded = embedMindmapInSvg(embedded, doc2)
    assert.equal(reEmbedded.match(/data-dsh-mindmap="1"/g)?.length, 1)
    assert.equal(extractMindmapFromSvg(reEmbedded)?.title, '故障处理 v2')
  })

  it('returns null for plain SVG without embedded mindmap metadata', () => {
    assert.equal(extractMindmapFromSvg('<svg><rect/></svg>'), null)
  })
})
