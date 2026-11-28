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
import { checkPath } from './paths.js'
import { parseMarkdown } from './markdown.js'
import { FileWatcher } from './watcher.js'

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
export function createApiRoutes({ dataDir, getConnection, getDirectoryPicker, blockedRoots, allowedRoot, watcher } = {}) {
  const registry = new DocumentRegistry()
  const session = new Map() // docId -> { store, persister, path }
  const sseClients = new Set() // res —— 外部变更实时推送

  // 文件变更 watcher（SSE 数据源；可用外部注入，便于测试）
  const fsWatcher = watcher ?? new FileWatcher({
    onChange: ({ path: changedPath }) => broadcastExternalChange(changedPath),
  })

  function broadcastExternalChange(changedPath) {
    const payload = `data: ${JSON.stringify({ type: 'external-change', path: changedPath })}\n\n`
    for (const res of sseClients) {
      try { res.write(payload) } catch { sseClients.delete(res) }
    }
  }

  /** 注册对已打开文档主文件的监听（外部编辑器修改 → SSE 通知客户端）。 */
  function watchDocumentPath(filePath) {
    if (!filePath) return
    fsWatcher.watch(filePath)
  }

  /** 路径安全统一出口（读/写都过黑名单；写另有工作根沙箱）。 */
  function safePath(filePath, forbid = 'write', label = '路径') {
    const r = checkPath(filePath, { blockedRoots, allowedRoot, forbid })
    if (!r.ok) {
      const reasons = {
        'invalid-path': '路径必须是非空字符串',
        'blocked-segment': '路径包含禁止访问的目录（如 .dsh / 回收站）',
        'blocked-root': '目标位于受保护根目录，禁止访问',
        'blocked-name': '目标文件名是插件陪跑文件，禁止作为用户文件',
        'outside-sandbox': '目标在工作根外，禁止写入',
      }
      throw new Error(`${label}不合法: ${reasons[r.reason] ?? '拒绝访问'}`, { cause: { reason: r.reason } })
    }
    return r.resolved
  }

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
    watchDocumentPath(filePath)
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
      const resolved = safePath(filePath, 'read', '文件路径')
      const opened = openDoc(resolved, { dataDir })
      return sendJson(res, 200, {
        docId: opened.docId,
        doc: opened.doc,
        revision: opened.revision,
        readOnly: opened.readOnly,
        existed: opened.existed,
      })
    } catch (err) {
      return sendError(res, 400, 'BAD_PATH', err.message)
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
   * 内置示例树（demo）：返回插件自带的示例项目树（docs/examples/dsh-process-tree-project.json）。
   * 以未落盘内存文档注册（path:''，可编辑；保存提示需先关联文件）。
   * 目的是让面板打开即能看到一棵真实树（首次体验/演示）。
   */
  function handleFileDemo(req, res) {
    let demoDoc
    try {
      const demoUrl = new URL('../docs/examples/dsh-process-tree-project.json', import.meta.url)
      demoDoc = JSON.parse(fs.readFileSync(demoUrl, 'utf8'))
    } catch (err) {
      // 示例文件缺失（发布包被裁剪等）：退回空文档而非让面板空白
      demoDoc = newDocument({ title: '演示' })
    }
    const docId = makeId()
    const persister = new Persister('', { dataDir })
    session.set(docId, { store: new TreeStore(demoDoc), persister, path: '', readOnly: false })
    sendJson(res, 200, { docId, doc: demoDoc, revision: 1, readOnly: false, demo: true })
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
   * body.ext: 可选扩展名过滤（如 'md'），默认只列 .json。
   */
  function handleFileList(req, res, body) {
    const dir = body?.dir
    if (typeof dir !== 'string' || !dir) {
      return sendError(res, 400, 'BAD_DIR', 'dir 必须是非空字符串')
    }
    let target
    try {
      target = safePath(dir, 'read', '目录路径')
    } catch (err) {
      return sendError(res, 400, 'BAD_DIR', err.message)
    }
    const ext = typeof body?.ext === 'string' && /^[a-z0-9]{1,6}$/i.test(body.ext)
      ? '.' + body.ext.toLowerCase()
      : '.json'
    let entries
    try {
      entries = fs.readdirSync(target, { withFileTypes: true })
    } catch (err) {
      return sendError(res, 404, 'DIR_UNREADABLE', `目录不可读: ${err.message}`, { path: target })
    }
    const files = entries
      .filter((e) => e.isFile() && !isBlockedFilename(e.name) && e.name.toLowerCase().endsWith(ext))
      .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    sendJson(res, 200, { dir: target, entries: files, ext: ext.slice(1) })
  }

  /** 受保护文件名判断（陪跑文件/隐藏编排文件不能作为导入目标）。 */
  function isBlockedFilename(name) {
    const lower = String(name ?? '').toLowerCase()
    return lower.startsWith('.') || lower === 'package.json' || lower.endsWith('.bak') || lower.endsWith('.tmp')
  }

  /**
   * Markdown 单向导入（M3）：读指定 .md → 解析成新树（快照）。
   * 原 .md 永不回写；返回 { ok, trees, warnings, meta, sourcePath }。
   */
  function handleImportMarkdown(req, res, body) {
    const filePath = body?.path
    if (typeof filePath !== 'string' || !filePath) {
      return sendError(res, 400, 'BAD_PATH', 'path 必须是非空字符串')
    }
    if (!filePath.toLowerCase().endsWith('.md')) {
      return sendError(res, 400, 'NOT_MARKDOWN', '仅支持 .md 文件导入')
    }
    let resolved
    try {
      resolved = safePath(filePath, 'read', '文件路径')
    } catch (err) {
      return sendError(res, 400, 'BAD_PATH', err.message)
    }
    let text
    try {
      text = fs.readFileSync(resolved, 'utf8')
    } catch (err) {
      return sendError(res, 404, 'FILE_UNREADABLE', `无法读取文件: ${err.message}`)
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_DOC_BYTES) {
      return sendError(res, 413, 'TOO_LARGE', `文件超过 ${MAX_DOC_BYTES / 1024 / 1024}MB 上限`)
    }
    const { trees, warnings, meta } = parseMarkdown(text, path.basename(resolved, '.md'))
    return sendJson(res, 200, { ok: true, trees, warnings, meta, sourcePath: resolved })
  }

  /**
   * Markdown 导入并落盘为新 JSON 快照（M3 闭环）：
   * 读 .md → 解析 → 在同目录生成 `<basename>.import.json`（原子写 + 安全校验）→
   * 返回 savedPath，客户端再 files/open 打开该快照（可继续编辑保存，与原 .md 完全分离）。
   */
  async function handleImportMarkdownSave(req, res, body) {
    const filePath = body?.path
    if (typeof filePath !== 'string' || !filePath) {
      return sendError(res, 400, 'BAD_PATH', 'path 必须是非空字符串')
    }
    if (!filePath.toLowerCase().endsWith('.md')) {
      return sendError(res, 400, 'NOT_MARKDOWN', '仅支持 .md 文件导入')
    }
    let resolved
    try {
      resolved = safePath(filePath, 'read', '文件路径')
    } catch (err) {
      return sendError(res, 400, 'BAD_PATH', err.message)
    }
    let text
    try {
      text = fs.readFileSync(resolved, 'utf8')
    } catch (err) {
      return sendError(res, 404, 'FILE_UNREADABLE', `无法读取文件: ${err.message}`)
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_DOC_BYTES) {
      return sendError(res, 413, 'TOO_LARGE', `文件超过 ${MAX_DOC_BYTES / 1024 / 1024}MB 上限`)
    }
    const { trees, warnings, meta } = parseMarkdown(text, path.basename(resolved, '.md'))
    // 落盘目标：同目录 `<basename>.import.json`（覆盖写，安全校验）
    const dir = path.dirname(resolved)
    const base = path.basename(resolved, '.md')
    const target = path.join(dir, `${base}.import.json`)
    let targetResolved
    try {
      targetResolved = safePath(target, 'write', '快照路径')
    } catch (err) {
      return sendError(res, 403, 'PATH_FORBIDDEN', err.message)
    }
    const doc = newDocument({ title: meta?.title || base, importedFrom: resolved })
    doc.trees = trees
    try {
      // save() 返回 { revision }，抛错才表示失败
      await new Persister(targetResolved, { dataDir }).save(doc, {})
    } catch (err) {
      if (err instanceof FileConflictError) {
        return sendError(res, 409, err.code.toUpperCase(), err.message, err.details)
      }
      return sendError(res, 500, 'SAVE_SNAPSHOT_FAILED', `生成快照失败: ${err.message}`)
    }
    return sendJson(res, 200, {
      ok: true, savedPath: targetResolved, trees, warnings,
    })
  }

  /**
   * 目录扫描生成树（M3）：遍历 dir 下文件名（.json/.md），生成一颗「目录树」。
   * 深度上限 + 防符号链接环；返回 { ok, tree, warnings, stats }。
   * 只生成快照（不写盘），客户端预览确认后走 /trees + /nodes 建树。
   */
  function handleImportScan(req, res, body) {
    const dir = body?.dir
    const maxDepth = Number.isInteger(body?.maxDepth) ? Math.min(Math.max(body.maxDepth, 1), 8) : 4
    if (typeof dir !== 'string' || !dir) {
      return sendError(res, 400, 'BAD_DIR', 'dir 必须是非空字符串')
    }
    let resolved
    try {
      resolved = safePath(dir, 'read', '目录路径')
    } catch (err) {
      return sendError(res, 400, 'BAD_DIR', err.message)
    }
    const warnings = []
    const seen = new Set() // realpath 防环
    let fileCount = 0, dirCount = 0, skipped = 0

    function scanDir(absDir, depth) {
      let real
      try { real = fs.realpathSync(absDir) } catch { return [] }
      if (seen.has(real)) {
        warnings.push(`检测到符号链接环，已跳过: ${absDir}`)
        return []
      }
      seen.add(real)
      let entries = []
      try { entries = fs.readdirSync(absDir, { withFileTypes: true }) } catch { return [] }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      const children = []
      for (const ent of entries) {
        const full = path.join(absDir, ent.name)
        if (isBlockedFilename(ent.name) || ent.name.startsWith('.dsh')) { skipped++; continue }
        if (depth + 1 > maxDepth) {
          // 无论文件还是目录，超出上限都截断并提示
          warnings.push(`深度超过上限 ${maxDepth}，已截断: ${full}`)
          skipped++
          continue
        }
        if (ent.isDirectory()) {
          const subs = scanDir(full, depth + 1)
          if (subs.length) {
            dirCount++
            children.push({
              id: makeId(), type: 'subproject', label: ent.name, children: subs,
            })
          }
        } else if (ent.isFile() && /\.(json|md|txt|mdx)$/i.test(ent.name)) {
          fileCount++
          children.push({
            id: makeId(), type: 'task', label: ent.name,
            meta: { source: full },
          })
        } else {
          skipped++
        }
      }
      seen.delete(real)
      return children
    }

    const tree = {
      id: makeId(), type: 'project', label: path.basename(resolved) || '目录',
      children: scanDir(resolved, 0),
    }
    return sendJson(res, 200, {
      ok: true, tree, warnings, stats: { dirs: dirCount, files: fileCount, skipped },
    })
  }

  async function handleSave(req, res, body, entry) {
    if (entry.readOnly) {
      return sendError(res, 403, 'READ_ONLY', '该文档为只读（另一会话已打开）')
    }
    // 写路径安全校验：已打开文档的落盘路径（陪跑目录 .autosave/.view 例外由 Persister 内部管理）
    if (entry.path) {
      try {
        safePath(entry.path, 'write', '保存路径')
      } catch (err) {
        return sendError(res, 403, 'PATH_FORBIDDEN', err.message)
      }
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
    if (routePath === '/files/demo' && method === 'POST') {
      return handleFileDemo(req, res)
    }
    if (routePath === '/files/pick' && method === 'POST') {
      return handleFilePick(req, res)
    }
    if (routePath === '/files/list' && method === 'POST') {
      return handleFileList(req, res, body)
    }
    if (routePath === '/import/markdown' && method === 'POST') {
      return handleImportMarkdown(req, res, body)
    }
    if (routePath === '/import/markdown-save' && method === 'POST') {
      return handleImportMarkdownSave(req, res, body)
    }
    if (routePath === '/import/scan' && method === 'POST') {
      return handleImportScan(req, res, body)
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

    // /docs/:docId/external-check (POST) —— 轮询兜底：检测外部编辑（SSE 不可用时）
    const extCheckMatch = routePath.match(/^\/docs\/([^/]+)\/external-check$/)
    if (extCheckMatch && method === 'POST') {
      const entry = docContext(req, { docId: extCheckMatch[1] }, res)
      if (!entry) return true
      try {
        const changed = entry.persister.detectExternalChange()
        return sendJson(res, 200, { changed: !!changed, path: entry.path })
      } catch (err) {
        return sendError(res, 500, 'CHECK_FAILED', err.message)
      }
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

    // SSE：外部文件变更实时推送（GET /events，长连接）
    if (routePath === '/events' && method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`)
      sseClients.add(res)
      const ping = setInterval(() => {
        try { res.write(`: ping\n\n`) } catch { /* 已关闭 */ }
      }, 15000)
      ping.unref?.()
      req.on('close', () => {
        clearInterval(ping)
        sseClients.delete(res)
        try { res.end() } catch { /* ignore */ }
      })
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