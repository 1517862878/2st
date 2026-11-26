/**
 * dsh-process-tree — Host API 路由（/api/process-tree/*）。
 *
 * v0.2 §7 路由清单（M1 子集）+ 错误契约统一 {error:{code,message,details}}：
 *   GET  /health                      存活探针
 *   POST /files/open     {path}       打开文档 → {doc, revision, readOnly}
 *   POST /files/new      {}           新建空文档 → {doc, revision}
 *   POST /files/pick     {}           弹系统目录选择框 → {path|null, cancelled, available}
 *   POST /files/list     {dir}        列目录内 *.json 文件（只读）→ {dir, entries[]}
 *   PUT  /docs/:docId    {tree, expectedRevision}   显式保存（全量；含格式还原 + 冲突）
 *   POST /docs/:docId/undo   {}       撤销（Host 命令栈）→ {ok, doc, undoable, redoable}
 *   POST /docs/:docId/redo   {}       重做（Host 命令栈）→ {ok, doc, undoable, redoable}
 *   POST /trees             {tree, index?}   新增顶层根树 → {ok, result, doc, undoable, redoable}
 *   POST /nodes          {parentId, index, node}    新增节点
 *   PATCH /nodes/:id     {patch}                    节点级字段修改
 *   DELETE /nodes/:id    {soft:true}                软删除进回收站
 *   POST /nodes/:id/move {parentId, index}          移动/重挂接
 *
 * host 挂载（index.js）：server.register({kind:'prefix', path:'/api/process-tree', handler})
 * 先过 trust fence，再分派；所有响应 application/json。
 */
import fs from 'node:fs'
import path from 'node:path'
import { TreeStore } from './tree-store.js'
import {
  Persister, DocumentRegistry, FileConflictError, MAX_DOC_BYTES,
} from './persist.js'
import { validateDocument, validateNode, newDocument, makeId } from './schema.js'
import { rejectionFor } from './trust.js'

const AUTH_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function sendJson(res, status, body) {
  res.writeHead(status, AUTH_HEADERS)
  res.end(JSON.stringify(body))
}

function sendError(res, status, code, message, details) {
  sendJson(res, status, { error: { code, message, details } })
}

/**
 * 创建路由 handler。
 * @param {object} deps - { dataDir, openDoc, getDirectoryPicker } 等宿主提供的依赖。
 *   getDirectoryPicker: () => ctx.directoryPicker 服务（DSH 平台 seam；缺失时 files/pick 返回不可用）
 */
export function createApiRoutes({ dataDir, getConnection, getDirectoryPicker } = {}) {
  const registry = new DocumentRegistry()
  const session = new Map() // docId -> { store, persister, path }

  /**
   * 打开/登记文档。files/open 用；内部按 path 去重（第二会话只读）。
   */
  function openDoc(filePath, opts = {}) {
    const { persister, readOnly, existed } = registry.open(filePath, opts)
    const doc = existed
      ? readSessionDoc(filePath) ?? null
      : (() => {
          try { return persister.load() } catch (err) { return null }
        })()
    if (!doc && !existed) {
      // 文件不存在 → 空文档
      const d = newDocument()
      registry.close(filePath)
      return { doc: d, persister: new Persister(filePath, opts), readOnly: false, existed: false }
    }
    const store = new TreeStore(doc)
    const docId = makeId()
    // readOnly 必须进 session entry：handleSave/handleUndoRedo/mutateStore 的只读检查读它
    session.set(docId, { store, persister, path: filePath, readOnly })
    return { docId, doc, revision: persister.revision, readOnly, existed }
  }

  function readSessionDoc(filePath) {
    for (const s of session.values()) {
      if (s.path === filePath || s.path?.toLowerCase() === filePath.toLowerCase()) return s.store.doc
    }
    return null
  }

  function docContext(req, params, res) {
    const id = params?.docId ?? req.url.split('/')[3]
    const entry = session.get(id)
    if (!entry) {
      sendError(res, 404, 'DOC_NOT_FOUND', `文档 ${id} 不存在`)
      return null
    }
    return entry
  }

  async function handleFileOpen(req, res, body) {
    const filePath = body?.path
    if (typeof filePath !== 'string' || !filePath) {
      return sendError(res, 400, 'BAD_PATH', 'path 必须是非空字符串')
    }
    try {
      const opened = openDoc(filePath, { dataDir })
      return sendJson(res, 200, {
        docId: opened.docId,
        doc: opened.doc,
        revision: opened.revision,
        readOnly: opened.readOnly,
        existed: opened.existed,
      })
    } catch (err) {
      return sendError(res, 500, 'OPEN_FAILED', err.message)
    }
  }

  function handleFileNew(req, res) {
    const doc = newDocument()
    const docId = makeId()
    const persister = new Persister('', { dataDir }) // 未落盘新品
    session.set(docId, { store: new TreeStore(doc), persister, path: '', readOnly: false })
    sendJson(res, 200, { docId, doc, revision: 1, readOnly: false })
  }

  /**
   * 弹系统目录选择框（依赖 DSH 平台 directory-picker seam）。
   * - native seam：调 pick() 打开 OS 文件夹对话框 → { path | null（取消） }
   * - seam 缺失：{ available:false }，客户端降级为路径输入框
   */
  async function handleFilePick(req, res) {
    const getPicker = getDirectoryPicker
    const picker = typeof getPicker === 'function' ? getPicker() : undefined
    if (!picker || typeof picker.capability !== 'function') {
      return sendJson(res, 200, { available: false, path: null, cancelled: false })
    }
    let capability
    try {
      capability = picker.capability()
    } catch {
      return sendJson(res, 200, { available: false, path: null, cancelled: false })
    }
    // 只支持能弹对话框的 native 后端；browse 后端无 pick()，交由客户端列目录
    if (capability?.kind !== 'native' || typeof capability.pick !== 'function') {
      return sendJson(res, 200, { available: false, path: null, cancelled: false })
    }
    try {
      const controller = new AbortController()
      // 防挂起：对话框最长等待 30s（用户取消会更快返回 null）
      const timer = setTimeout(() => controller.abort(), 30_000)
      timer.unref?.()
      const picked = await capability.pick(controller.signal)
      clearTimeout(timer)
      if (typeof picked !== 'string' || picked === '') {
        return sendJson(res, 200, { available: true, path: null, cancelled: true })
      }
      return sendJson(res, 200, { available: true, path: picked, cancelled: false })
    } catch (err) {
      return sendError(res, 500, 'PICK_FAILED', `目录选择失败: ${err.message}`)
    }
  }

  /**
   * 列出目录下 *.json 文件（只读，不递归）。
   * 客户端在「打开」流程里：选目录 → 这里拿文件列表 → 用户点一个 → files/open。
   * 安全：只读目录列表 + 只返回 .json 文件；不进入子目录、不跟随符号链接。
   */
  function handleFileList(req, res, body) {
    const dir = body?.dir
    if (typeof dir !== 'string' || !dir) {
      return sendError(res, 400, 'BAD_DIR', 'dir 必须是非空字符串')
    }
    let target
    try {
      target = path.resolve(dir)
    } catch {
      return sendError(res, 400, 'BAD_DIR', '目录路径无效')
    }
    let entries
    try {
      entries = fs.readdirSync(target, { withFileTypes: true })
    } catch (err) {
      return sendError(res, 404, 'DIR_UNREADABLE', `目录不可读: ${err.message}`, { path: target })
    }
    const files = entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.json'))
      .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    sendJson(res, 200, { dir: target, entries: files })
  }

  async function handleSave(req, res, body, entry) {
    if (entry.readOnly) {
      return sendError(res, 403, 'READ_ONLY', '该文档为只读（另一会话已打开）')
    }
    const tree = body?.tree ?? entry.store.getDocumentForSave()
    const expectedRevision = body?.expectedRevision
    // 保存前校验
    if (tree === null || typeof tree !== 'object') {
      return sendError(res, 400, 'BAD_TREE', 'tree 必须是对象')
    }
    const vr = validateDocument(tree)
    if (!vr.ok) {
      return sendError(res, 400, 'VALIDATION_FAILED', '文档校验失败', { errors: vr.errors })
    }
    try {
      const result = await entry.persister.save(tree, { expectedRevision })
      entry.store.markClean()
      return sendJson(res, 200, { revision: result.revision })
    } catch (err) {
      if (err instanceof FileConflictError) {
        return sendError(res, 409, err.code.toUpperCase(), err.message, err.details)
      }
      return sendError(res, 500, 'SAVE_FAILED', err.message)
    }
  }

  const nodeIdFromUrl = (url) => decodeURIComponent(url.split('/')[3] ?? '')

  function mutateStore(entry, fnName, args, res) {
    if (entry.readOnly) return sendError(res, 403, 'READ_ONLY', '只读文档不能编辑')
    try {
      const result = entry.store[fnName](...args)
      // 所有编辑操作统一返回最新 doc + 栈状态（result 兼容旧契约，doc 供客户端刷新）
      return sendJson(res, 200, {
        ok: true,
        result,
        doc: entry.store.getDocumentForSave(),
        undoable: entry.store.undoStack.length > 0,
        redoable: entry.store.redoStack.length > 0,
      })
    } catch (err) {
      return sendError(res, 400, 'STORE_ERROR', err.message)
    }
  }

  /** undo/redo：Host 命令栈执行，返回最新 doc 深拷贝 + 栈状态（客户端据此重算布局）。 */
  function handleUndoRedo(entry, action, res) {
    if (entry.readOnly) return sendError(res, 403, 'READ_ONLY', '只读文档不能编辑')
    try {
      const applied = entry.store[action]()
      return sendJson(res, 200, {
        ok: applied,
        doc: entry.store.getDocumentForSave(),
        undoable: entry.store.undoStack.length > 0,
        redoable: entry.store.redoStack.length > 0,
      })
    } catch (err) {
      return sendError(res, 400, 'STORE_ERROR', err.message)
    }
  }

  async function handleRequest(req, res, routePath, method, body) {
    // 路由分派（M1 子集；返回 true=已处理）
    if (routePath === '/health' && method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'process-tree' })
    }
    if (routePath === '/files/open' && method === 'POST') {
      return handleFileOpen(req, res, body)
    }
    if (routePath === '/files/new' && method === 'POST') {
      return handleFileNew(req, res)
    }
    if (routePath === '/files/pick' && method === 'POST') {
      return handleFilePick(req, res)
    }
    if (routePath === '/files/list' && method === 'POST') {
      return handleFileList(req, res, body)
    }

    // /docs/:docId (PUT=save)
    const saveMatch = routePath.match(/^\/docs\/([^/]+)$/)
    if (saveMatch && method === 'PUT') {
      const entry = docContext(req, { docId: saveMatch[1] }, res)
      if (!entry) return true
      return handleSave(req, res, body, entry)
    }

    // /docs/:docId/undo | /docs/:docId/redo (POST) —— Host 命令栈是权威
    const undoMatch = routePath.match(/^\/docs\/([^/]+)\/undo$/)
    if (undoMatch && method === 'POST') {
      const entry = docContext(req, { docId: undoMatch[1] }, res)
      if (!entry) return true
      return handleUndoRedo(entry, 'undo', res)
    }
    const redoMatch = routePath.match(/^\/docs\/([^/]+)\/redo$/)
    if (redoMatch && method === 'POST') {
      const entry = docContext(req, { docId: redoMatch[1] }, res)
      if (!entry) return true
      return handleUndoRedo(entry, 'redo', res)
    }

    // /trees (POST) —— 新增顶层根树（空文档建根）
    if (routePath === '/trees' && method === 'POST') {
      const entry = [...session.values()][0]
      if (!entry) return sendError(res, 404, 'NO_DOC', '没有已打开的文档')
      return mutateStore(entry, 'addTree', [body?.tree ?? {}, body?.index], res)
    }

    // /nodes (POST)
    if (routePath === '/nodes' && method === 'POST') {
      const parentId = body?.parentId
      const idx = body?.index
      const node = body?.node ?? {}
      const entry = [...session.values()].find(e => e.store.getNode(parentId)) ?? [...session.values()][0]
      if (!entry) return sendError(res, 404, 'NO_DOC', '没有已打开的文档')
      // 服务端为新增节点生成 id（客户端可不传；传了则保留）
      if (!node.id) node.id = makeId()
      const errs = validateNode(node)
      if (errs.length) return sendError(res, 400, 'VALIDATION_FAILED', '节点校验失败', { errors: errs })
      return mutateStore(entry, 'addNode', [parentId, node, idx], res)
    }

    // /nodes/:id (PATCH / DELETE)
    const nodeMatch = routePath.match(/^\/nodes\/([^/]+)$/)
    if (nodeMatch) {
      const id = nodeMatch[1]
      const entry = [...session.values()].find(e => e.store.getNode(id))
      if (!entry) return sendError(res, 404, 'NODE_NOT_FOUND', `节点 ${id} 不存在或没有打开的文档`)
      if (method === 'PATCH') return mutateStore(entry, 'patchNode', [id, body?.patch ?? {}], res)
      if (method === 'DELETE') return mutateStore(entry, 'removeNode', [id, { soft: body?.soft !== false }], res)
    }

    // /nodes/:id/move (POST) —— 返回最新 doc + 栈状态（客户端拖拽后据此刷新）
    const moveMatch = routePath.match(/^\/nodes\/([^/]+)\/move$/)
    if (moveMatch && method === 'POST') {
      const id = moveMatch[1]
      const entry = [...session.values()].find(e => e.store.getNode(id))
      if (!entry) return sendError(res, 404, 'NODE_NOT_FOUND', `节点 ${id} 不存在`)
      if (entry.readOnly) return sendError(res, 403, 'READ_ONLY', '只读文档不能编辑')
      try {
        entry.store.moveNode(id, body?.parentId, body?.index)
        return sendJson(res, 200, {
          ok: true,
          doc: entry.store.getDocumentForSave(),
          undoable: entry.store.undoStack.length > 0,
          redoable: entry.store.redoStack.length > 0,
        })
      } catch (err) {
        return sendError(res, 400, 'STORE_ERROR', err.message)
      }
    }

    return sendError(res, 404, 'NOT_FOUND', `未知端点 ${method} ${routePath}`)
  }

  /**
   * webServer handler（模板同款签名 (req, res)）。
   * 先 trust fence 再分派；body 小（≤1MB）同步读取，JSON 解析。
   */
  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const marker = '/api/process-tree'
    const markerAt = url.pathname.indexOf(marker)
    const routePath = url.pathname.slice(markerAt >= 0 ? markerAt + marker.length : 0).replace(/\/+$/, '') || '/'
    const method = String(req.method ?? 'GET').toUpperCase()

    // trust fence
    const rejection = rejectionFor(req, getConnection?.())
    if (rejection !== undefined) {
      res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(rejection === 401 ? 'unauthorized' : rejection === 503 ? 'admission unavailable' : 'forbidden')
      return
    }

    // 读取 body（POST/PUT）
    if (!['GET', 'HEAD'].includes(method)) {
      let raw = ''
      req.on('data', (chunk) => {
        raw += chunk
        if (raw.length > 1 * 1024 * 1024) req.destroy()
      })
      req.on('end', () => {
        let body = {}
        try { body = raw ? JSON.parse(raw) : {} } catch { /* 坏 body → 当 {} */ }
        void handleRequest(req, res, routePath, method, body)
      })
      return
    }
    void handleRequest(req, res, routePath, method, {})
  }
}