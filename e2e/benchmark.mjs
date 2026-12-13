// Run after building the host. The client comes directly from source; lib is never rewritten.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import puppeteer from 'puppeteer-core'
import { createDoc } from '../src/shared/model.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const executablePath = process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
// Optional paired control: only these two modules come from the comparison commit.
async function bundleClient(revision) {
  const bundle = await build({
    plugins: revision ? [{ name: 'baseline', setup(api) {
      api.onLoad({ filter: /[\\/](MindMap[.]tsx|mapLayout[.]ts)$/ }, ({ path }) => {
        const tsx = path.endsWith('.tsx')
        const source = tsx ? 'src/client/MindMap.tsx' : 'src/client/mapLayout.ts'
        const contents = execFileSync('git', ['show', revision + ':' + source], { cwd: root, encoding: 'utf8' })
        return { contents, loader: tsx ? 'tsx' : 'ts' }
      })
    } }] : [],
    absWorkingDir: root, bundle: true, write: false, format: 'cjs', target: 'es2022', jsx: 'automatic', minify: true,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    stdin: { resolveDir: root, contents: [
      "export * from './src/client/index.tsx'",
      "import { layoutMap, canvasMeasure } from './src/client/mapLayout.ts'",
      'window.benchmarkLayout = { layoutMap, canvasMeasure }',
    ].join('\n') },
  })
  const client = 'window.__ModuleLoader__.load({id:"@huoweifang/dsh-mindmap",factory:function(require){var module={exports:{}},exports=module.exports;\n' + bundle.outputFiles[0].text + '\nreturn module.exports}})'

  return client
}

// Depth 1 and 2 only: the automatic depth-2 fold cannot hide any of the workload.
function fixture(count) {
  const groups = []
  for (let i = 1; i < count; i++) {
    const item = { text: '项目任务 ' + i + ' · review', children: [] }
    if (i % 20 === 1) groups.push(item)
    else groups.at(-1).children.push(item)
  }
  return createDoc('Benchmark ' + count, Date.now(), groups)
}

async function measure(browser, url, count, client) {
  const response = await fetch(url + 'dsh-mindmap/api/docs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ copy: fixture(count) }),
  })
  const result = await response.json()
  assert.ok(result.ok, JSON.stringify(result.error))
  const { doc } = result.value
  assert.equal(Object.keys(doc.nodes).length, count)
  const context = await browser.createBrowserContext()
  try {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewport({ width: 1280, height: 800 })
    await page.setRequestInterception(true)
    page.on('request', req => req.url() === url + 'client.js' ? req.respond({ contentType: 'text/javascript', body: client }) : req.continue())
    await page.goto(url)
    await page.waitForSelector('[data-node-id]')
    const cdp = await page.createCDPSession()
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      return +((await page.metrics()).JSHeapUsedSize / 1048576).toFixed(2)
    }
    const outlineMiB = await heap()
    const timings = await page.evaluate(async rootId => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())))
      async function timed(action, ready) {
        const start = performance.now()
        action()
        while (!ready()) if (await frame() - start > 10000) throw new Error('Timeout: ' + ready)
        await frame()
        return +(await frame() - start).toFixed(1)
      }
      // React may create and discard an entire SVG tree before the first paint.
      let createdGroups = 0
      const create = document.createElementNS
      document.createElementNS = function (...args) {
        if (args[0] === 'http://www.w3.org/2000/svg' && args[1] === 'g') createdGroups++
        return create.apply(this, args)
      }
      const tab = [...document.querySelectorAll('[role=tab]')].find(el => el.textContent.trim() === '导图')
      const openMs = await timed(() => tab.click(), () => document.querySelector('.mm-map-node'))
      document.createElementNS = create
      const nodes = [...document.querySelectorAll('.mm-map-node')]
      if (document.querySelector('.mm-map-node.mm-root')?.dataset.mapNode !== rootId) throw new Error('Wrong document')
      const map = document.querySelector('.mm-map')
      const rect = map.getBoundingClientRect()
      const target = nodes.find(n => {
        const r = n.getBoundingClientRect()
        return !n.classList.contains('mm-root') && r.top > rect.top + 50 && r.bottom < rect.bottom - 50
      })
      const editMs = await timed(() => target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), () => document.querySelector('.mm-map-edit'))
      const editor = document.querySelector('.mm-map-edit')
      document.execCommand('insertText', false, 'Edited')
      const commitMs = await timed(() => editor.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', cancelable: true })), () => target.textContent.includes('Edited'))
      const both = document.querySelector('.mm-map-seg button:last-child')
      const switchMs = await timed(() => both.click(), () => both.getAttribute('aria-pressed') === 'true')
      const frames = []
      let last = await frame()
      const zoom = document.querySelector('.mm-map-zoom')
      const startZoom = zoom.textContent
      for (let i = 0; i < 40; i++) {
        map.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: i < 20 ? 24 : -24, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2, cancelable: true }))
        const now = await frame()
        frames.push(now - last)
        last = now
        if (i === 19 && zoom.textContent === startZoom) throw new Error('Zoom did not change')
      }
      frames.sort((a, b) => a - b)
      return { openMs, createdGroups, mounted: nodes.length, editMs, commitMs, switchMs, frameP50: +frames[19].toFixed(1), frameP95: +frames[37].toFixed(1) }
    }, doc.rootId)
    await page.waitForFunction(() => document.querySelector('.mm-status')?.textContent === '已保存')
    const mapMiB = await heap()
    const layoutMs = await page.evaluate(d => {
      const { layoutMap, canvasMeasure } = window.benchmarkLayout
      const measure = canvasMeasure(getComputedStyle(document.querySelector('.mm-map')).fontFamily)
      const times = []
      for (let i = 0; i < 11; i++) {
        const start = performance.now()
        const layout = layoutMap(d, d.rootId, d.title, measure)
        times.push(performance.now() - start)
        if (layout.nodes.length !== Object.keys(d.nodes).length) throw new Error('Incomplete layout')
      }
      return +times.slice(1).sort((a, b) => a - b)[4].toFixed(2)
    }, doc)
    assert.deepEqual(errors, [])
    return { count, ...timings, layoutMs, outlineMiB, mapMiB }
  } finally { await context.close() }
}

const clients = [['source', await bundleClient()]]
if (process.env.MAP_BASELINE) {
  const revision = process.env.MAP_BASELINE
  assert.match(revision, /^(HEAD|[a-f0-9]{7,40})$/)
  clients.unshift([revision, await bundleClient(revision)])
}
const dataDir = await mkdtemp(join(tmpdir(), 'mindmap-benchmark-'))
const proc = spawn(process.execPath, [join(root, 'scripts/harness.mjs'), '0'], {
  env: { ...process.env, DSH_MINDMAP_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'],
})
const closed = once(proc, 'close')
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Harness startup timeout')), 10000)
    proc.once('error', reject)
    proc.once('exit', () => { clearTimeout(timeout); reject(new Error('Harness exited')) })
    proc.stdout.on('data', chunk => {
      const match = String(chunk).match(/harness (http:\/\/127\.0\.0\.1:\d+\/)/)
      if (match) { clearTimeout(timeout); resolve(match[1]) }
    })
  })
  const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-first-run', '--lang=zh-CN'] })
  try {
    console.log(process.version, await browser.version(), url)
    const runs = Number(process.env.MAP_RUNS ?? '1')
    assert.ok(Number.isInteger(runs) && runs >= 1 && runs <= 10, 'MAP_RUNS must be an integer from 1 to 10')
    for (const [, client] of clients) await measure(browser, url, 100, client)
    const sizes = [100, 500, 1000, 5000]
    for (let run = 1; run <= runs; run++) {
      for (const [index, n] of sizes.entries()) {
        // Both variants see the same workload. Alternate order across pairs and repetitions.
        const order = (run + index) % 2 === 1 ? clients : [...clients].reverse()
        for (const [version, client] of order) {
          const row = await measure(browser, url, n, client)
          console.log(JSON.stringify({ run, version, ...row }))
          if (version === 'source' && n >= 1000) assert.ok(row.createdGroups < n / 2, 'unculled initial render')
        }
      }
    }
  } finally { await browser.close() }
} finally {
  proc.kill()
  await closed
  await rm(dataDir, { recursive: true, force: true, maxRetries: 3 })
}
