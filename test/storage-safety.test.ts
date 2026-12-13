import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { MindmapStorage } from '../src/host/storage.ts'
import { createHandler } from '../src/host/routes.ts'
import { validateDoc, createDoc } from '../src/shared/model.ts'
import type { BackupFile } from '../src/shared/api.ts'

async function fixture(t: TestContext): Promise<MindmapStorage> {
  const dir = await mkdtemp(join(tmpdir(), 'mindmap-safety-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return new MindmapStorage(dir)
}

test('restore rejects mismatched or duplicate ids before replacing any data', async t => {
  const s = await fixture(t)
  const { doc, meta } = await s.createDoc({ title: 'original' })
  const library = await s.getLibrary()
  const backup: BackupFile = { schema: 1, kind: 'dsh-mindmap-backup', createdAt: 1, library, docs: [doc] }
  for (const bad of [
    { docs: [] }, { docs: [doc, doc] }, { docs: [createDoc('other', 1)] },
    { library: { ...library, docs: [] } }, { library: { ...library, docs: [meta, meta] } },
    { schema: 2 }, { library: { ...library, schema: 2 } },
  ]) await assert.rejects(s.restore({ data: { ...backup, ...bad } }), { code: 'invalid_input' })
  assert.deepEqual(await s.listBackups(), [])
  assert.deepEqual(await new MindmapStorage(s.dir).getDoc(doc.id), doc)
})

test('an incomplete snapshot cannot authorize destructive restore or purge', async t => {
  const s = await fixture(t)
  const { doc } = await s.createDoc({ title: 'keep' })
  const backup = await s.backupNow()
  await s.trashDoc(doc.id)
  const fresh = new MindmapStorage(s.dir)
  await fresh.ready()
  await writeFile(s.docPath(doc.id), '{broken')
  await assert.rejects(fresh.backupNow())
  await assert.rejects(fresh.restore({ name: backup.name }))
  await assert.rejects(fresh.purgeDoc(doc.id))
  assert.equal((await fresh.getLibrary()).docs.length, 1)
  assert.equal((await fresh.listQuarantine()).length, 1)
})

test('quarantine survives a subsequent restore after restart', async t => {
  const s = await fixture(t)
  const { doc } = await s.createDoc({ title: 'A' })
  const backup = await s.backupNow()
  await writeFile(s.docPath(doc.id), 'damaged')
  await assert.rejects(new MindmapStorage(s.dir).getDoc(doc.id))
  const fresh = new MindmapStorage(s.dir)
  const [file] = await fresh.listQuarantine()
  await fresh.restore({ name: backup.name })
  assert.equal(await readFile(join(s.dir, file!.name), 'utf8'), 'damaged')
  assert.deepEqual(await fresh.getDoc(doc.id), doc)
})

test('a new document cannot be purged against an earlier snapshot', async t => {
  const s = await fixture(t)
  for (const title of ['first', 'second']) {
    const { doc } = await s.createDoc({ title })
    await s.trashDoc(doc.id)
    await s.purgeDoc(doc.id)
  }
  const backups = (await s.listBackups()).filter(b => b.kind === 'purge')
  assert.equal(backups.length, 2)
  const titles = await Promise.all(backups.map(async b => JSON.parse(await s.readBackup(b.name)).docs[0].title))
  assert.deepEqual(titles.sort(), ['first', 'second'])
})

test('invalid workspace does not leak a file or a partial folder change', async t => {
  const s = await fixture(t)
  await assert.rejects(s.createDoc({ workspaceId: 'bad id' }), { code: 'invalid_input' })
  assert.deepEqual(await readdir(s.documentsDir), [])
  const { doc } = await s.createDoc({})
  const folder = await s.createFolder('F')
  await assert.rejects(s.patchMeta(doc.id, { folderId: folder.id, workspaceId: 'bad id' }))
  assert.equal((await s.getLibrary()).docs[0]!.folderId, null)
})

test('recovery preserves the original directory if the restore marker is unreadable', async t => {
  const s = await fixture(t)
  const { doc } = await s.createDoc({})
  await rename(s.documentsDir, join(s.dir, 'docs.old'))
  await mkdir(join(s.dir, 'docs.new'))
  await mkdir(join(s.dir, 'restore.pending.json'))
  await assert.rejects(new MindmapStorage(s.dir).ready())
  assert.deepEqual(JSON.parse(await readFile(join(s.dir, 'docs.old', doc.id + '.json'), 'utf8')), doc)
})

test('a failed library write after the swap cannot leave the old cache live', async t => {
  const s = await fixture(t)
  const { doc } = await s.createDoc({ title: 'before' })
  const backup = await s.backupNow()
  await s.patchMeta(doc.id, { title: 'after' })
  const target = join(s.dir, 'library.json')
  await rename(target, join(s.dir, 'original.json'))
  await mkdir(target)
  await assert.rejects(s.restore({ name: backup.name }))
  await rm(target, { recursive: true })
  assert.equal((await s.getDoc(doc.id)).title, 'before')
  assert.equal((await s.getLibrary()).docs[0]!.title, 'before')
  assert.ok(!(await readdir(s.dir)).includes('restore.pending.json'))
})

test('a missing swapped document never discards the retired directory', async t => {
  const s = await fixture(t)
  const { doc } = await s.createDoc({})
  await rename(s.documentsDir, join(s.dir, 'docs.old'))
  await mkdir(s.documentsDir)
  await writeFile(join(s.dir, 'restore.pending.json'), JSON.stringify(await s.getLibrary()))
  await assert.rejects(new MindmapStorage(s.dir).ready())
  assert.deepEqual(JSON.parse(await readFile(join(s.dir, 'docs.old', doc.id + '.json'), 'utf8')), doc)
})

test('filesystem errors are not treated as malformed JSON', async t => {
  const s = await fixture(t)
  const { doc } = await s.createDoc({})
  await rename(s.docPath(doc.id), join(s.dir, 'original.json'))
  await mkdir(s.docPath(doc.id))
  await assert.rejects(new MindmapStorage(s.dir).getDoc(doc.id))
  assert.deepEqual(await readdir(s.documentsDir), [doc.id + '.json'])
})

test('invalid node shapes return validation errors instead of throwing', () => {
  const doc = createDoc('A', 1)
  assert.ok(validateDoc({ ...doc, nodes: { [doc.rootId]: null } }))
  assert.ok(validateDoc({ ...doc, nodes: [], rootId: null }))
  assert.ok(validateDoc({ ...doc, revision: Number.MAX_SAFE_INTEGER + 1 }))
})

test('routes only accept the JSON media type and matching scheme', async t => {
  const s = await fixture(t)
  const server = createServer(createHandler(s))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close() })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const base = 'http://127.0.0.1:' + addr.port
  const post = (type: string, origin = base) => fetch(base + '/dsh-mindmap/api/docs', { method: 'POST', headers: { 'content-type': type, origin }, body: '{}' })
  assert.equal((await post('application/jsonp')).status, 400)
  assert.equal((await post('application/json', base.replace('http:', 'https:'))).status, 403)
  assert.equal((await post('application/json; charset=utf-8')).status, 200)
})
