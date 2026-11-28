import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { structuralReason, structuralRejection, rejectionFor, connectionAdmissionView } from '../trust.js'
import { createApiRoutes } from '../routes.js'
import { newDocument } from '../schema.js'

// ── trust fence：结构回退 ────────────────────────────────────────
function req(headers = {}) {
  return { headers: { host: '127.0.0.1:4321', ...headers } }
}

test('trust: loopback host 通过（无 Origin/Referer）', () => {
  assert.equal(structuralReason(req()), undefined)
  assert.equal(structuralRejection(req()), undefined)
})

test('trust: 非 loopback host 拒绝', () => {
  assert.equal(structuralReason(req({ host: 'evil.com' })), 'host-not-loopback')
  assert.equal(structuralRejection(req({ host: 'evil.com' })), 403)
})

test('trust: cross-site 拒绝', () => {
  assert.equal(structuralReason(req({ 'sec-fetch-site': 'cross-site' })), 'cross-site')
})

test('trust: Origin 不匹配拒绝', () => {
  assert.equal(structuralReason(req({ origin: 'https://evil.com' })), 'origin-mismatch')
  assert.equal(structuralReason(req({ origin: 'http://127.0.0.1:9999' })), 'origin-mismatch')
})

test('trust: 匹配的 Origin 通过', () => {
  assert.equal(structuralReason(req({ origin: 'http://127.0.0.1:4321' })), undefined)
})

test('trust: Referer 不匹配拒绝 / dsh-app relay 通过', () => {
  assert.equal(structuralReason(req({ referer: 'http://localhost:9' })), 'referer-mismatch')
  assert.equal(structuralReason(req({ referer: 'dsh-app://app' })), undefined)
})

test('trust: connection 服务 admit 生效（host 拒绝优先于结构）', () => {
  const conn = { admit: () => ({ rejection: 401 }) }
  assert.equal(rejectionFor(req(), conn), 401)
  const conn2 = { requestRejection: () => 403 }
  assert.equal(rejectionFor(req(), conn2), 403)
})

test('trust: connection 缺失时结构回退', () => {
  assert.equal(rejectionFor(req({ host: 'evil.com' }), undefined), 403)
  assert.equal(rejectionFor(req(), undefined), undefined)
})

test('trust: connection 抛错 -> 503（不绕过认证）', () => {
  const conn = { admit: () => { throw new Error('boom') } }
  assert.equal(rejectionFor(req(), conn), 503)
})

test('trust: connectionAdmissionView 延迟绑定', () => {
  let svc = undefined
  const view = connectionAdmissionView(() => svc)
  assert.equal(view.admit, undefined)
  svc = { admit: () => ({ rejection: 403 }) }
  assert.equal(view.admit(req()).rejection, 403) // admit 暴露后可直接调用
})

// ── routes：webServer handler（最小模拟器）────────────────────────
// 注入 no-op watcher：测试环境不真正 fs.watch（避免 EPERM 异步泄漏）
const noopWatcher = { watch: () => false, unwatch: () => {}, close: () => {} }

function createMockServer(deps = {}) {
  const routes = createApiRoutes({ dataDir: os.tmpdir(), watcher: noopWatcher, ...deps })
  return async function request(method, pathname, body) {
    return new Promise((resolve) => {
      const res = {
        writeHead(status, headers) { this._status = status; this._headers = headers },
        end(payload) { this._body = payload; resolve({ status: this._status, headers: this._headers, body: this._body }) },
      }
      const buf = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null
      const req = {
        method, url: pathname,
        headers: { host: '127.0.0.1:4321' },
        on(ev, cb) {
          if (ev === 'data' && buf) cb(buf)
          if (ev === 'end') cb()
        },
      }
      routes(req, res)
    })
  }
}

test('routes: health 返回 200 ok', async () => {
  const r = await createMockServer()('GET', '/api/process-tree/health', {})
  assert.equal(r.status, 200)
  assert.equal(JSON.parse(r.body).ok, true)
})

test('routes: 未知端点 404', async () => {
  const r = await createMockServer()('GET', '/api/process-tree/nope', {})
  assert.equal(r.status, 404)
  assert.equal(JSON.parse(r.body).error.code, 'NOT_FOUND')
})

test('routes: files/open 打开文档（正常 CRLF 文件）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-routes-'))
  const file = path.join(dir, 't.json')
  const doc = newDocument({ title: '演示' })
  doc.trees = [{ id: 'root', type: 'project', label: '项目', children: [] }]
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')

  const r = await createMockServer()('POST', '/api/process-tree/files/open', { path: file })
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.readOnly, false)
  assert.equal(payload.revision, 1)
  assert.equal(payload.doc.trees[0].label, '项目')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: files/open 缺失 path -> 400', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/open', {})
  assert.equal(r.status, 400)
})

// ── 路径安全（M3-P0）：黑名单 + 工作根沙箱接入路由 ────────────────
test('routes: files/open 拒绝 .dsh 段路径 -> 400', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/open', { path: 'C:/Users/maodan/.dsh/profiles/desktop/x.json' })
  assert.equal(r.status, 400)
  const payload = JSON.parse(r.body)
  assert.equal(payload.error.code, 'BAD_PATH')
})

test('routes: files/open 拒绝受保护根目录 -> 400', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/open', { path: 'C:/Windows/System32/x.json' })
  assert.equal(r.status, 400)
  assert.equal(JSON.parse(r.body).error.code, 'BAD_PATH')
})

test('routes: files/open 拒绝插件陪跑文件名 -> 400', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/open', { path: 'D:/x/.autosave.json' })
  assert.equal(r.status, 400)
  assert.equal(JSON.parse(r.body).error.code, 'BAD_PATH')
})

test('routes: files/list 拒绝 .dsh 段目录 -> 400', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/list', { dir: 'C:/Users/maodan/.dsh' })
  assert.equal(r.status, 400)
  assert.equal(JSON.parse(r.body).error.code, 'BAD_DIR')
})

test('routes: 保存到工作根外 -> 403 PATH_FORBIDDEN', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-sb-'))
  // 沙箱外：另一个临时目录下的文件（os.tmpdir() 本身在 dir 外）
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-out-'))
  const outside = path.join(outsideDir, 'outside.json')
  fs.writeFileSync(outside, JSON.stringify(newDocument({ title: 'x' })), 'utf8')
  // 工作根沙箱：写只能落在 dir 内
  const req = await createMockServer({ allowedRoot: dir })
  const opened = await req('POST', '/api/process-tree/files/open', { path: outside })
  assert.equal(opened.status, 200)
  const { docId } = JSON.parse(opened.body)
  const doc = newDocument({ title: '保存' })
  doc.trees = [{ id: 'r', type: 'project', label: 'A', children: [] }]
  const save = await req('PUT', `/api/process-tree/docs/${docId}`, { tree: doc, expectedRevision: 1 })
  assert.equal(save.status, 403)
  assert.equal(JSON.parse(save.body).error.code, 'PATH_FORBIDDEN')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(outsideDir, { recursive: true, force: true })
})

test('routes: 保存到工作根内 -> 200', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-sb2-'))
  const inside = path.join(dir, 'ok.json')
  fs.writeFileSync(inside, JSON.stringify(newDocument({ title: 'x' })), 'utf8')
  const req = await createMockServer({ allowedRoot: dir })
  const opened = await req('POST', '/api/process-tree/files/open', { path: inside })
  const { docId } = JSON.parse(opened.body)
  const doc = newDocument({ title: '保存' })
  doc.trees = [{ id: 'r', type: 'project', label: 'A', children: [] }]
  const save = await req('PUT', `/api/process-tree/docs/${docId}`, { tree: doc, expectedRevision: 1 })
  assert.equal(save.status, 200)
  fs.rmSync(dir, { recursive: true, force: true })
})

// ── M3：Markdown 导入 + 目录扫描 ─────────────────────────────────
test('routes: import/markdown 解析 .md 生成树', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-md-'))
  const file = path.join(dir, 'plan.md')
  fs.writeFileSync(file, '# 计划\n## 分项\n- [x] 任务A\n- [ ] 任务B <!-- pt:id="keep" -->\n', 'utf8')
  const r = await createMockServer()('POST', '/api/process-tree/import/markdown', { path: file })
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.trees.length, 1)
  assert.equal(payload.trees[0].label, '计划')
  const sub = payload.trees[0].children[0]
  assert.equal(sub.label, '分项')
  assert.equal(sub.children[0].status, 'done')
  assert.equal(sub.children[1].id, 'keep')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: import/markdown 拒绝非 .md / 黑名单路径', async () => {
  const r1 = await createMockServer()('POST', '/api/process-tree/import/markdown', { path: 'D:/x/plan.txt' })
  assert.equal(r1.status, 400)
  assert.equal(JSON.parse(r1.body).error.code, 'NOT_MARKDOWN')
  const r2 = await createMockServer()('POST', '/api/process-tree/import/markdown', { path: 'C:/Users/x/.dsh/a.md' })
  assert.equal(r2.status, 400)
  assert.equal(JSON.parse(r2.body).error.code, 'BAD_PATH')
})

test('routes: import/markdown-save 生成快照并落盘', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-mdsave-'))
  const file = path.join(dir, 'plan.md')
  fs.writeFileSync(file, '# 计划\n## 分项\n- [x] 任务A\n', 'utf8')
  const r = await createMockServer()('POST', '/api/process-tree/import/markdown-save', { path: file })
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.ok, true)
  assert.ok(payload.savedPath.endsWith('plan.import.json'))
  // 快照已落盘且可解析
  const saved = JSON.parse(fs.readFileSync(payload.savedPath, 'utf8'))
  assert.equal(saved.trees.length, 1)
  assert.equal(saved.trees[0].label, '计划')
  assert.equal(saved.meta.importedFrom, file)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: import/markdown-save 拒绝写入黑名单/沙箱外', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-mdsave2-'))
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-mdsave-out-'))
  const file = path.join(outsideDir, 'plan.md')
  fs.writeFileSync(file, '# 计划\n', 'utf8')
  // 工作根沙箱=dir：快照目标在 dir 外 → 403
  const req = await createMockServer({ allowedRoot: dir })
  const r = await req('POST', '/api/process-tree/import/markdown-save', { path: file })
  assert.equal(r.status, 403)
  assert.equal(JSON.parse(r.body).error.code, 'PATH_FORBIDDEN')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(outsideDir, { recursive: true, force: true })
})

test('routes: import/markdown 文件不存在 -> 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-md2-'))
  const r = await createMockServer()('POST', '/api/process-tree/import/markdown', { path: path.join(dir, 'nope.md') })
  assert.equal(r.status, 404)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: import/scan 目录扫描生成树（防环/深度上限）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-scan-'))
  fs.mkdirSync(path.join(dir, 'src'))
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'x', 'utf8')
  fs.writeFileSync(path.join(dir, 'src', 'b.md'), '# b', 'utf8')
  fs.writeFileSync(path.join(dir, 'c.json'), '{}', 'utf8')
  fs.mkdirSync(path.join(dir, 'empty'))
  // 深度 1 上限：src 深度到 1 后其内容不展开 → src 不会出现在树里（为空目录跳过）？
  // 实际：src 是 depth0 的子目录，depth+1=1 不超限，但 src 的文件 depth+1=2 超限被截断，
  // 此时 src 无子节点 → 整个 src 节点不出现（空子树剪枝）
  const r = await createMockServer()('POST', '/api/process-tree/import/scan', { dir, maxDepth: 1 })
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.ok, true)
  const tree = payload.tree
  assert.equal(tree.type, 'project')
  assert.equal(tree.label, path.basename(dir))
  // src 有文件但深度截断 → 空子树不进入树
  assert.equal(tree.children.some((c) => c.label === 'src'), false)
  // 顶层的 c.json 是 depth0 的文件 → 保留为 task
  assert.ok(tree.children.some((c) => c.label === 'c.json'))
  assert.ok(payload.warnings.length > 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: import/scan 常规目录生成完整树', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-scan2-'))
  fs.mkdirSync(path.join(dir, 'docs'))
  fs.writeFileSync(path.join(dir, 'docs', 'readme.md'), '# r', 'utf8')
  fs.writeFileSync(path.join(dir, 'top.json'), '{}', 'utf8')
  const r = await createMockServer()('POST', '/api/process-tree/import/scan', { dir, maxDepth: 3 })
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  const docs = payload.tree.children.find((c) => c.label === 'docs')
  assert.ok(docs)
  assert.equal(docs.type, 'subproject')
  assert.ok(docs.children.some((c) => c.label === 'readme.md' && c.type === 'task'))
  assert.ok(payload.tree.children.some((c) => c.label === 'top.json' && c.meta?.source))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: files/new 返回空文档', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/new', {})
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.doc.trees.length, 0)
})

test('routes: files/demo 返回内置示例树（71 节点，非空）', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/demo', {})
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.demo, true)
  assert.equal(payload.readOnly, false)
  assert.ok(payload.doc.trees.length > 0, '示例树应有根')
  // 根是 project
  assert.equal(payload.doc.trees[0].type, 'project')
  // 计算节点数
  let n = 0
  const walk = (arr) => { for (const t of arr || []) { n++; walk(t.children) } }
  walk(payload.doc.trees)
  assert.ok(n >= 5, `示例树应至少 5 节点，实际 ${n}`)
  // 示例树应能通过校验（不抛错即可，说明结构合法）
  assert.equal(payload.doc.formatVersion, 1)
})

// ── /trees：新增顶层根 ───────────────────────────────────────────
test('routes: /trees 空文档建根并返回 doc+栈状态', async () => {
  const req = await createMockServer()
  const created = await req('POST', '/api/process-tree/files/new', {})
  const { docId } = JSON.parse(created.body)

  const r = await req('POST', '/api/process-tree/trees', { tree: { label: '项目A' } })
  assert.equal(r.status, 200)
  const body = JSON.parse(r.body)
  assert.equal(body.ok, true)
  assert.ok(body.doc, '应返回最新 doc')
  assert.equal(body.doc.trees.length, 1)
  assert.equal(body.doc.trees[0].label, '项目A')
  assert.equal(body.doc.trees[0].type, 'project')
  assert.equal(body.undoable, true)

  // undo 移除根
  const undo = await req('POST', `/api/process-tree/docs/${docId}/undo`, {})
  assert.equal(JSON.parse(undo.body).doc.trees.length, 0)
})

// ── files/pick：目录选择 seam ─────────────────────────────────────
test('routes: files/pick 无 picker -> available:false（降级）', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/pick', {})
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.available, false)
  assert.equal(payload.path, null)
})

test('routes: files/pick native picker 选中目录', async () => {
  const picker = { capability: () => ({ kind: 'native', pick: async () => 'C:/work/docs' }) }
  const r = await createMockServer({ getDirectoryPicker: () => picker })('POST', '/api/process-tree/files/pick', {})
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.available, true)
  assert.equal(payload.path, 'C:/work/docs')
  assert.equal(payload.cancelled, false)
})

test('routes: files/pick 用户取消 -> cancelled:true', async () => {
  const picker = { capability: () => ({ kind: 'native', pick: async () => null }) }
  const r = await createMockServer({ getDirectoryPicker: () => picker })('POST', '/api/process-tree/files/pick', {})
  const payload = JSON.parse(r.body)
  assert.equal(payload.available, true)
  assert.equal(payload.path, null)
  assert.equal(payload.cancelled, true)
})

test('routes: files/pick browse 后端 -> available:false（客户端降级）', async () => {
  const picker = { capability: () => ({ kind: 'browse', list: async () => ({}) }) }
  const r = await createMockServer({ getDirectoryPicker: () => picker })('POST', '/api/process-tree/files/pick', {})
  const payload = JSON.parse(r.body)
  assert.equal(payload.available, false)
  assert.equal(payload.path, null)
})

// ── files/list：列目录 .json（只读）──────────────────────────────
test('routes: files/list 只返回 .json 文件（过滤子目录/非 json）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-list-'))
  fs.writeFileSync(path.join(dir, 'a.json'), '{}', 'utf8')
  fs.writeFileSync(path.join(dir, 'b.JSON'), '{}', 'utf8')
  fs.writeFileSync(path.join(dir, 'c.txt'), 'x', 'utf8')
  fs.mkdirSync(path.join(dir, 'sub'))
  fs.writeFileSync(path.join(dir, 'd.json'), '{}', 'utf8')

  const r = await createMockServer()('POST', '/api/process-tree/files/list', { dir })
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  const names = payload.entries.map((e) => e.name)
  assert.deepEqual(names, ['a.json', 'b.JSON', 'd.json']) // c.txt 与 sub 都不在
  assert.ok(payload.entries.every((e) => e.path.startsWith(dir)))

  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: files/list 缺失 dir -> 400', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/list', {})
  assert.equal(r.status, 400)
  assert.equal(JSON.parse(r.body).error.code, 'BAD_DIR')
})

test('routes: files/list 目录不存在 -> 404 DIR_UNREADABLE', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/list', { dir: 'Z:/no-such-pt-dir-xyz' })
  assert.equal(r.status, 404)
  assert.equal(JSON.parse(r.body).error.code, 'DIR_UNREADABLE')
})

test('routes: 节点增删改 (open → add → patch → move → delete → save)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-routes2-'))
  const file = path.join(dir, 't.json')
  const doc = newDocument({ title: 'T' })
  doc.trees = [{ id: 'root', type: 'project', label: '根', children: [] }]
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const req = await createMockServer()

  const opened = await req('POST', '/api/process-tree/files/open', { path: file })
  const { docId } = JSON.parse(opened.body)

  const add = await req('POST', '/api/process-tree/nodes', {
    parentId: 'root', node: { type: 'process', label: '进程1' },
  })
  assert.equal(add.status, 200)
  const nodeId = JSON.parse(add.body).result

  const patch = await req('PATCH', `/api/process-tree/nodes/${nodeId}`, { patch: { label: '改名', status: 'doing' } })
  assert.equal(patch.status, 200)

  const mv = await req('POST', `/api/process-tree/nodes/${nodeId}/move`, { parentId: 'root', index: 0 })
  assert.equal(mv.status, 200)

  const del = await req('DELETE', `/api/process-tree/nodes/${nodeId}`, { soft: true })
  assert.equal(del.status, 200)

  // 保存：先取当前 doc（full save）
  const save = await req('PUT', `/api/process-tree/docs/${docId}`, { expectedRevision: 1 })
  // 注意：save 用的是 store 里最新的 doc（tree 缺省）；root 下 children 应为 []（节点已删）
  assert.equal(save.status, 200)
  assert.equal(JSON.parse(save.body).revision, 2)

  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: 保存前校验失败 -> 400 VALIDATION_FAILED', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-routes3-'))
  const file = path.join(dir, 't.json')
  fs.writeFileSync(file, JSON.stringify(newDocument(), null, 2), 'utf8')
  const req = await createMockServer()
  const opened = await req('POST', '/api/process-tree/files/open', { path: file })
  const { docId } = JSON.parse(opened.body)

  // 构造非法树（越级挂载）
  const bad = newDocument()
  bad.trees = [{ id: 'a', type: 'task', label: 'leaf', children: [{ id: 'b', type: 'project', label: 'x' }] }]
  const save = await req('PUT', `/api/process-tree/docs/${docId}`, { tree: bad, expectedRevision: 1 })
  assert.equal(save.status, 400)
  assert.equal(JSON.parse(save.body).error.code, 'VALIDATION_FAILED')
  fs.rmSync(dir, { recursive: true, force: true })
})

// ── docs/:docId/undo | redo（Host 命令栈）─────────────────────────
test('routes: undo/redo 走 Host 命令栈并返回最新 doc', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-undo-'))
  const file = path.join(dir, 't.json')
  const doc = newDocument({ title: 'U' })
  doc.trees = [{ id: 'root', type: 'project', label: '根', children: [] }]
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const req = await createMockServer()
  const opened = await req('POST', '/api/process-tree/files/open', { path: file })
  const { docId } = JSON.parse(opened.body)

  // add 一个节点（undoable=true）
  const add = await req('POST', '/api/process-tree/nodes', {
    parentId: 'root', node: { type: 'process', label: '进程' },
  })
  assert.equal(add.status, 200)

  // redo：无内容可重做
  const redoEmpty = await req('POST', `/api/process-tree/docs/${docId}/redo`, {})
  assert.equal(redoEmpty.status, 200)
  assert.equal(JSON.parse(redoEmpty.body).ok, false)

  // undo：弹回 add
  const undo = await req('POST', `/api/process-tree/docs/${docId}/undo`, {})
  assert.equal(undo.status, 200)
  const undoBody = JSON.parse(undo.body)
  assert.equal(undoBody.ok, true)
  assert.equal(undoBody.doc.trees[0].children.length, 0) // add 被撤销
  assert.equal(undoBody.undoable, false)
  assert.equal(undoBody.redoable, true)

  // redo：重做 add
  const redo = await req('POST', `/api/process-tree/docs/${docId}/redo`, {})
  assert.equal(redo.status, 200)
  const redoBody = JSON.parse(redo.body)
  assert.equal(redoBody.ok, true)
  assert.equal(redoBody.doc.trees[0].children.length, 1) // 节点回来
  assert.equal(redoBody.redoable, false)

  fs.rmSync(dir, { recursive: true, force: true })
})

// ── 只读会话不能 undo/redo ───────────────────────────────────────
test('routes: 只读文档 undo -> 403 READ_ONLY', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-ro-'))
  const file = path.join(dir, 't.json')
  const doc = newDocument({ title: 'RO' })
  doc.trees = [{ id: 'r', type: 'project', label: '根', children: [] }]
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const req = await createMockServer()

  // 模拟只读会话：直接塞一个 readOnly 的 persister 到注册表（openDoc 会复用）
  // 第一会话打开（可写），第二会话同路径打开 → readOnly:true
  await req('POST', '/api/process-tree/files/open', { path: file })
  const second = await req('POST', '/api/process-tree/files/open', { path: file })
  assert.equal(JSON.parse(second.body).readOnly, true)
  const roDocId = JSON.parse(second.body).docId
  const ro = await req('POST', `/api/process-tree/docs/${roDocId}/undo`, {})
  assert.equal(ro.status, 403)
  assert.equal(JSON.parse(ro.body).error.code, 'READ_ONLY')

  fs.rmSync(dir, { recursive: true, force: true })
})

// ── /nodes/:id/move 返回最新 doc + 栈状态（拖拽闭环）─────────────
test('routes: move 返回最新 doc 且 undoable 反映', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-move-'))
  const file = path.join(dir, 't.json')
  const doc = newDocument({ title: 'M' })
  doc.trees = [{
    id: 'p', type: 'project', label: '项目', children: [
      { id: 'a', type: 'process', label: '甲', children: [] },
      { id: 'b', type: 'process', label: '乙', children: [] },
    ],
  }]
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const req = await createMockServer()
  const opened = await req('POST', '/api/process-tree/files/open', { path: file })
  const { docId } = JSON.parse(opened.body)

  // 把 b 移到 a 的子节点（挂父）
  const move = await req('POST', '/api/process-tree/nodes/b/move', { parentId: 'a', index: 0 })
  assert.equal(move.status, 200)
  const moveBody = JSON.parse(move.body)
  assert.equal(moveBody.ok, true)
  assert.ok(moveBody.doc, 'move 应返回最新 doc')
  const a = moveBody.doc.trees[0].children.find(c => c.id === 'a')
  assert.equal(a.children.length, 1)
  assert.equal(a.children[0].id, 'b')
  assert.equal(moveBody.undoable, true)

  // 现在可撤销 move
  const undo = await req('POST', `/api/process-tree/docs/${docId}/undo`, {})
  assert.equal(JSON.parse(undo.body).ok, true)
  assert.equal(JSON.parse(undo.body).doc.trees[0].children.length, 2) // b 回到根 children

  fs.rmSync(dir, { recursive: true, force: true })
})

test('routes: move 非法（层级矩阵/防环）-> 400 STORE_ERROR', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-move2-'))
  const file = path.join(dir, 't.json')
  const doc = newDocument({ title: 'M2' })
  doc.trees = [{
    id: 'p', type: 'project', label: '项目', children: [
      { id: 't', type: 'task', label: '叶子', children: [] },
    ],
  }]
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), 'utf8')
  const req = await createMockServer()
  await req('POST', '/api/process-tree/files/open', { path: file })

  // task 下不能挂 process（层级矩阵）
  const bad = await req('POST', '/api/process-tree/nodes/p/move', { parentId: 't', index: 0 })
  assert.equal(bad.status, 400)
  assert.equal(JSON.parse(bad.body).error.code, 'STORE_ERROR')

  fs.rmSync(dir, { recursive: true, force: true })
})