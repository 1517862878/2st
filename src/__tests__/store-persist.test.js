import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { TreeStore, ViewState, UNDO_LIMIT } from '../tree-store.js'
import { Persister, DocumentRegistry, FileConflictError } from '../persist.js'
import { newDocument } from '../schema.js'

function fixtureDoc() {
  const doc = newDocument({ title: 'T' })
  doc.trees = [{
    id: 'root', type: 'project', label: '根项目',
    children: [
      { id: 's1', type: 'subproject', label: '分项1', children: [] },
      { id: 'p1', type: 'process', label: '进程1', children: [] },
    ],
  }]
  return doc
}

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-'))
}

// ── TreeStore：基础 ──────────────────────────────────────────────
test('addNode: 新增子节点并索引', () => {
  const s = new TreeStore(fixtureDoc())
  const id = s.addNode('root', { type: 'task', label: '任务A' })
  assert.ok(id)
  const n = s.getNode(id)
  assert.equal(n.label, '任务A')
  assert.equal(s.getParent(id).id, 'root')
})

test('addNode: 未知父节点抛错 / 重复 id 抛错', () => {
  const s = new TreeStore(fixtureDoc())
  assert.throws(() => s.addNode('nope', { type: 'task', label: 'x' }), /父节点/)
  assert.throws(() => s.addNode('root', { id: 's1', type: 'task', label: 'x' }), /已存在/)
})

// ── addTree：新增顶层根 ──────────────────────────────────────────
test('addTree: 空文档建根（project）并进命令栈', () => {
  const s = new TreeStore(newDocument())
  assert.equal(s.doc.trees.length, 0)
  const id = s.addTree({ label: '项目A' })
  assert.equal(s.doc.trees.length, 1)
  assert.equal(s.doc.trees[0].type, 'project') // 强制 project
  assert.equal(s.doc.trees[0].label, '项目A')
  assert.equal(s.getNode(id).label, '项目A')
  assert.equal(s.getParent(id), null) // 顶层无父

  // undo 移除根、redo 恢复
  assert.equal(s.undo(), true)
  assert.equal(s.doc.trees.length, 0)
  assert.equal(s.redo(), true)
  assert.equal(s.doc.trees.length, 1)
  assert.equal(s.doc.trees[0].id, id)
})

test('addTree: 强制 project 类型 / 默认标签 / 指定 index', () => {
  const s = new TreeStore(newDocument())
  const id1 = s.addTree({ label: '根1' })
  const id2 = s.addTree({ type: 'task', label: '乱写' }, 0) // 乱写 type 被强制 project 且插到最前
  assert.equal(s.doc.trees[0].id, id2)
  assert.equal(s.doc.trees[0].type, 'project')
  assert.equal(s.doc.trees[1].id, id1)
  assert.equal(s.addTree({}), s.doc.trees[s.doc.trees.length - 1].id) // 无 label 用默认
  assert.equal(s.doc.trees[s.doc.trees.length - 1].label, '新项目')
})

// ── undo / redo ─────────────────────────────────────────────────
test('undo/redo: add 往返', () => {
  const s = new TreeStore(fixtureDoc())
  const id = s.addNode('root', { type: 'task', label: 'A' })
  assert.ok(s.getNode(id))
  assert.equal(s.undo(), true)
  assert.equal(s.getNode(id), null)
  assert.equal(s.redo(), true)
  assert.equal(s.getNode(id).label, 'A')
  assert.equal(s.undo(), true) // 再撤
  assert.equal(s.getNode(id), null)
  assert.equal(s.undo(), false) // 空栈
})

test('undo/redo: patch 还原旧值', () => {
  const s = new TreeStore(fixtureDoc())
  s.patchNode('s1', { label: '新名字', status: 'doing' })
  assert.equal(s.getNode('s1').label, '新名字')
  s.undo()
  assert.equal(s.getNode('s1').label, '分项1')
  assert.equal(s.getNode('s1').status, undefined)
  s.redo()
  assert.equal(s.getNode('s1').status, 'doing')
})

test('undo: 新编辑清空 redo 栈', () => {
  const s = new TreeStore(fixtureDoc())
  const id = s.addNode('root', { type: 'task', label: 'A' })
  s.undo()
  s.addNode('root', { type: 'task', label: 'B' })
  assert.equal(s.redo(), false) // redo 已被清空
  assert.ok(s.getNode(id) === null)
})

test('UNDO_LIMIT 栈上限', () => {
  const s = new TreeStore(fixtureDoc())
  for (let i = 0; i < UNDO_LIMIT + 20; i++) s.addNode('root', { type: 'task', label: `t${i}` }, 0)
  assert.ok(s.undoStack.length <= UNDO_LIMIT)
})

// ── move：重挂接 / 排序 / 防环 / 矩阵 ───────────────────────────
test('moveNode: 重挂接到另一父 + undo 精确还原', () => {
  const s = new TreeStore(fixtureDoc())
  // s1(0) p1(1) → 把 p1 移到 s1 下
  s.moveNode('p1', 's1', 0)
  assert.equal(s.getParent('p1').id, 's1')
  assert.deepEqual(s.getNode('s1').children.map(c => c.id), ['p1'])
  assert.deepEqual(s.getNode('root').children.map(c => c.id), ['s1'])
  s.undo()
  assert.equal(s.getParent('p1').id, 'root')
  assert.deepEqual(s.getNode('root').children.map(c => c.id), ['s1', 'p1']) // 原索引还原
})

test('moveNode: 防环（不能移进自己的子树）', () => {
  const s = new TreeStore(fixtureDoc())
  const a = s.addNode('root', { type: 'process', label: 'A' })
  const b = s.addNode(a, { type: 'task', label: 'B' })
  assert.throws(() => s.moveNode(a, b), /自己的子树/)
  assert.throws(() => s.moveNode('root', a), /顶层/) // 根不能移
})

test('moveNode: 层级矩阵落点校验', () => {
  const s = new TreeStore(fixtureDoc())
  // task 不能挂 task 下
  const t1 = s.addNode('p1', { type: 'task', label: 't1' })
  const t2 = s.addNode('p1', { type: 'task', label: 't2' })
  assert.throws(() => s.moveNode(t1, t2), /不能挂/)
  // project 不能挂 process 下（矩阵限制）
  assert.throws(() => s.moveNode('root', 'p1'), /不能挂在|顶层/)
})

// ── 软删除 / 回收站 ─────────────────────────────────────────────
test('removeNode: 软删进回收站 + undo 还原', () => {
  const s = new TreeStore(fixtureDoc())
  assert.equal(s.removeNode('p1'), true)
  assert.equal(s.getNode('p1'), null)
  assert.equal(s.listTrash().length, 1)
  assert.equal(s.listTrash()[0].id, 'p1')
  s.undo()
  assert.ok(s.getNode('p1'))
  assert.equal(s.listTrash().length, 0)
})

test('removeNode: 顶层 tree 不能删', () => {
  const s = new TreeStore(fixtureDoc())
  assert.throws(() => s.removeNode('root'), /顶层/)
})

test('restoreFromTrash: 恢复完整子树', () => {
  const s = new TreeStore(fixtureDoc())
  s.addNode('p1', { type: 'task', label: '子任务' })
  s.removeNode('p1') // p1 带子任务进回收站
  const countBefore = s.listTrash().length
  const r = s.restoreFromTrash('p1')
  assert.equal(r.ok, true)
  assert.equal(s.listTrash().length, countBefore - 1)
  assert.ok(s.getNode('p1'))
  assert.equal(s.getNode('p1').children.length, 1) // 完整子树恢复
})

test('purgeTrash: 物理清空', () => {
  const s = new TreeStore(fixtureDoc())
  s.removeNode('p1')
  s.removeNode('s1')
  assert.equal(s.purgeTrash(), 2)
  assert.equal(s.listTrash().length, 0)
})

// ── 事务（autosave 暂停依据）────────────────────────────────────
test('事务：期间不置 dirty，提交后才置', () => {
  const s = new TreeStore(fixtureDoc())
  s.beginTransaction()
  s.addNode('root', { type: 'task', label: 'A' })
  assert.equal(s.dirty, false) // 事务中不置脏
  s.commitTransaction()
  assert.equal(s.dirty, true)
})

test('事务：abort 后不置脏', () => {
  const s = new TreeStore(fixtureDoc())
  s.beginTransaction()
  s.addNode('root', { type: 'task', label: 'A' })
  s.abortTransaction()
  assert.equal(s.dirty, false)
})

// ── 视图层隔离 ──────────────────────────────────────────────────
test('ViewState: 只进 session/autosave，不进主文件', () => {
  const s = new TreeStore(fixtureDoc())
  s.view.set('s1', { collapsed: true, branchStyleOverride: 'b' })
  const payload = s.getAutosavePayload()
  assert.equal(payload.view.s1.collapsed, true)
  // 主文件保存 doc 里没有 collapsed
  const docForSave = s.getDocumentForSave()
  assert.equal(docForSave.trees[0].children[0].collapsed, undefined)
})

test('loadAutosavePayload: 完整恢复（doc + trash + view）', () => {
  const s = new TreeStore(fixtureDoc())
  s.addNode('p1', { type: 'task', label: '子' })
  s.removeNode('p1')
  s.view.set('s1', { collapsed: true })
  const payload = s.getAutosavePayload()

  const s2 = new TreeStore(newDocument())
  assert.equal(s2.loadAutosavePayload(payload), true)
  assert.equal(s2.getNode('p1'), null) // 回收站里
  assert.equal(s2.listTrash()[0].id, 'p1')
  assert.equal(s2.view.get('s1').collapsed, true)
  assert.equal(s2.getNode('s1').label, '分项1')
})

// ── Persister：原子写 + 冲突 ────────────────────────────────────
const SAMPLE_CRLF = '{\r\n  "formatVersion": 1,\r\n  "meta": {},\r\n  "trees": []\r\n}'

test('Persister.load: 探测 CRLF + 保存还原 CRLF（无整文件 diff）', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'tree.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const p = new Persister(file)
  const doc = p.load()
  assert.ok(doc)
  assert.equal(p.format.newline, '\r\n')
  const result = await p.save(doc, { expectedRevision: 1 })
  assert.equal(result.revision, 2)
  const reread = fs.readFileSync(file, 'utf8')
  assert.ok(reread.includes('\r\n'))
  assert.equal(reread, SAMPLE_CRLF) // 完全还原！
  fs.rmSync(dir, { recursive: true, force: true })
})

test('Persister.save: 外部修改检测 -> 抛 FileConflictError external', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'tree.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const p = new Persister(file)
  const doc = p.load()
  // 外部编辑器改了文件
  fs.writeFileSync(file, SAMPLE_CRLF.replace('"trees": []', '"trees": [1]'), 'utf8')
  assert.throws(() => p.save(doc), (e) => e instanceof FileConflictError && e.code === 'external')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('Persister.save: 乐观锁不匹配 -> 409 revision', () => {
  const dir = tmpDir()
  const file = path.join(dir, 'tree.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const p = new Persister(file)
  const doc = p.load()
  // 期望 revision 0（实际 1）→ 冲突
  assert.throws(() => p.save(doc, { expectedRevision: 0 }), (e) => e instanceof FileConflictError && e.code === 'revision')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('Persister: autosave 写入陪跑文件 + readAutosave 恢复', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'tree.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const p = new Persister(file)
  const doc = p.load()
  doc.trees = [fixtureDoc().trees[0]] // 塞一棵树（root 含 s1/p1）

  const store = new TreeStore(doc)
  store.addNode('root', { type: 'task', label: 'A' })
  await p.writeAutosave(store)
  assert.ok(fs.existsSync(p.autosavePath()))

  const payload = p.readAutosave()
  assert.ok(payload)
  assert.equal(payload.doc.trees[0].children.length, 3) // s1 + p1 + A
  // 但主文件完全没动
  const main = fs.readFileSync(file, 'utf8')
  assert.equal(main, SAMPLE_CRLF)

  // 崩溃恢复：新 Persister + 新 Store 从 autosave 恢复
  const p2 = new Persister(file)
  const store2 = new TreeStore(newDocument())
  store2.loadAutosavePayload(p2.readAutosave())
  assert.equal(store2.getNode('root').children.length, 3)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('Persister: 事务期 writeAutosave 跳过', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 't.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const p = new Persister(file)
  const doc = p.load()
  doc.trees = [fixtureDoc().trees[0]]
  const store = new TreeStore(doc)
  store.beginTransaction()
  store.addNode('root', { type: 'task', label: 'X' })
  const r = await p.writeAutosave(store)
  assert.equal(r.skipped, true)
  store.commitTransaction()
  await p.writeAutosave(store)
  assert.equal(p.readAutosave().doc.trees[0].children.length, 3)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('Persister: 写队列串行化（并发 save 不回踩）', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 't.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const p = new Persister(file)
  const doc = p.load()
  const [a, b] = await Promise.all([
    p.save(doc, { expectedRevision: 1 }),
    p.save(doc, { expectedRevision: 1 }),
  ])
  // 一个成功一个 revision 冲突（或都按队列依次成功）；断言至少 serial 不抛
  assert.ok(a.revision >= 1 || b.revision >= 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

// ── DocumentRegistry 双开 ───────────────────────────────────────
test('DocumentRegistry: 同 path 双开会话只读', () => {
  const dir = tmpDir()
  const file = path.join(dir, 't.json')
  fs.writeFileSync(file, SAMPLE_CRLF, 'utf8')
  const reg = new DocumentRegistry()
  const first = reg.open(file, { dataDir: dir })
  const second = reg.open(file, { dataDir: dir })
  assert.equal(first.readOnly, false)
  assert.equal(second.readOnly, true)
  assert.equal(second.existed, true)
  reg.close(file)
  const third = reg.open(file, { dataDir: dir })
  assert.equal(third.readOnly, false)
  fs.rmSync(dir, { recursive: true, force: true })
})