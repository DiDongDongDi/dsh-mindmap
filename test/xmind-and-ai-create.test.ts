import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseXmind } from '../src/host/xmind.ts'
import { MindmapStorage } from '../src/host/storage.ts'
import { runMindmapTool } from '../src/host/tools.ts'

/** Build a minimal valid ZIP buffer for tests (supports Stored or Deflate). */
function makeZip(entries: Array<{ name: string; data: Buffer | string; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let offset = 0

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8')
    const raw = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : e.data
    const method = e.deflate ? 8 : 0
    const comp = e.deflate ? deflateRawSync(raw) : raw

    const lfh = Buffer.alloc(30)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt32LE(comp.length, 18)
    lfh.writeUInt32LE(raw.length, 22)
    lfh.writeUInt16LE(nameBuf.length, 26)
    localParts.push(lfh, nameBuf, comp)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(method, 10)
    cd.writeUInt32LE(comp.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    cdParts.push(cd, nameBuf)

    offset += lfh.length + nameBuf.length + comp.length
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

describe('parseXmind', () => {
  it('parses XMind ZEN/2020+ content.json (deflated)', () => {
    const content = [
      {
        title: '画布 1',
        rootTopic: {
          title: '产品规划',
          children: {
            attached: [
              {
                title: '需求分析',
                notes: { plain: { content: '重点关注核心用户' } },
                markers: [{ markerId: 'task-done' }],
                children: {
                  attached: [
                    { title: '用户访谈', markers: [{ markerId: 'task-start' }] },
                  ],
                },
              },
              { title: '技术方案' },
            ],
            detached: [{ title: '待定想法' }],
          },
        },
      },
    ]
    const zip = makeZip([{ name: 'content.json', data: JSON.stringify(content), deflate: true }])
    const parsed = parseXmind(zip)
    assert.equal(parsed.title, '产品规划')
    assert.equal(parsed.items.length, 3)
    assert.equal(parsed.items[0]!.text, '需求分析')
    assert.equal(parsed.items[0]!.note, '重点关注核心用户')
    assert.equal(parsed.items[0]!.checked, true)
    assert.equal(parsed.items[0]!.children[0]!.text, '用户访谈')
    assert.equal(parsed.items[0]!.children[0]!.checked, false)
    assert.equal(parsed.items[1]!.text, '技术方案')
    assert.equal(parsed.items[2]!.text, '待定想法')
  })

  it('keeps all sheets when content.json has multiple sheets', () => {
    const content = [
      { title: '第一页', rootTopic: { title: '主题A', children: { attached: [{ title: 'A1' }] } } },
      { title: '第二页', rootTopic: { title: '主题B', children: { attached: [{ title: 'B1' }] } } },
    ]
    const zip = makeZip([{ name: 'content.json', data: JSON.stringify(content) }])
    const parsed = parseXmind(zip)
    assert.equal(parsed.title, '第一页')
    assert.equal(parsed.items.length, 2)
    assert.equal(parsed.items[0]!.text, '主题A')
    assert.equal(parsed.items[0]!.children[0]!.text, 'A1')
    assert.equal(parsed.items[1]!.text, '主题B')
    assert.equal(parsed.items[1]!.children[0]!.text, 'B1')
  })

  it('parses legacy XMind 8 content.xml', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xmap-content>
  <sheet id="s1">
    <topic id="r1">
      <title>旧版导图 &amp; 测试</title>
      <children>
        <topics type="attached">
          <topic id="t1">
            <title>分支一</title>
            <notes><plain>备注内容</plain></notes>
            <children>
              <topics type="attached">
                <topic id="t1a"><title>子节点</title></topic>
              </topics>
            </children>
          </topic>
        </topics>
      </children>
    </topic>
    <title>画布 1</title>
  </sheet>
</xmap-content>`
    const zip = makeZip([{ name: 'content.xml', data: xml, deflate: true }])
    const parsed = parseXmind(zip)
    assert.equal(parsed.title, '旧版导图 & 测试')
    assert.equal(parsed.items.length, 1)
    assert.equal(parsed.items[0]!.text, '分支一')
    assert.equal(parsed.items[0]!.note, '备注内容')
    assert.equal(parsed.items[0]!.children[0]!.text, '子节点')
  })

  it('rejects non-zip or missing content', () => {
    assert.throws(() => parseXmind(Buffer.from('not a zip')), /不是有效的 XMind 文件/)
    const emptyZip = makeZip([{ name: 'manifest.json', data: '{}' }])
    assert.throws(() => parseXmind(emptyZip), /缺少 content\.json 或 content\.xml/)
  })
})

describe('mindmap tool create action', () => {
  it('creates a new mindmap document with initial tree and allows reading it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-mm-create-'))
    try {
      const storage = new MindmapStorage(dir)

      const created = await runMindmapTool(storage, {
        action: 'create',
        title: 'AI 生成的架构图',
        items: [
          {
            text: '前端',
            note: 'React + TypeScript',
            children: [{ text: '大纲视图' }, { text: '导图视图', checked: true }],
          },
          { text: '后端' },
        ],
      })
      assert.equal(created.ok, true)
      const data = created.data as { docId: string; title: string; nodes: number }
      assert.equal(data.title, 'AI 生成的架构图')
      assert.equal(data.nodes, 4)

      const read = await runMindmapTool(storage, { action: 'read', docId: data.docId })
      assert.equal(read.ok, true)
      assert.match(read.text, /AI 生成的架构图/)
      assert.match(read.text, /前端/)
      assert.match(read.text, /\[x\] 导图视图/)
      assert.match(read.text, /React \+ TypeScript/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects invalid items payload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-mm-create-err-'))
    try {
      const storage = new MindmapStorage(dir)
      const res = await runMindmapTool(storage, { action: 'create', title: 'Bad', items: [{ text: 123 }] })
      assert.equal(res.ok, false)
      assert.match(res.text, /item\.text must be a string/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
