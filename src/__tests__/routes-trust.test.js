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
function createMockServer() {
  const routes = createApiRoutes({ dataDir: os.tmpdir() })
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

test('routes: files/new 返回空文档', async () => {
  const r = await createMockServer()('POST', '/api/process-tree/files/new', {})
  assert.equal(r.status, 200)
  const payload = JSON.parse(r.body)
  assert.equal(payload.doc.trees.length, 0)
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