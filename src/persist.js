/**
 * dsh-process-tree — 持久化：原子写 + autosave + revision/冲突检测 + 写队列。
 *
 * v0.2 §5（CMS 评审 P0 全部采纳）：
 * - 原子写：tmp 与目标同目录 → fsync → rename → 保留 .bak
 * - 三类冲突源分开：多会话 = revision 乐观锁；外部编辑器 = mtime+sha256；崩溃 = .autosave
 * - autosave 只写陪跑文件；原文件只显式保存时写（CRLF/缩进还原，见 parse-json）
 * - 写队列串行化：同一文件同一时刻只允许一个写操作
 * - 事务期（tree-store inTransaction）不触发 autosave
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { parseJson, serializeJson } from './parse-json.js'

export const AUTOSAVE_FILENAME = '.autosave.json'
export const VIEW_FILENAME = '.view.json'
const BACKUP_SUFFIX = '.bak'
export const MAX_DOC_BYTES = 20 * 1024 * 1024 // 413 上限

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

export class FileConflictError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'FileConflictError'
    this.code = code // 'revision' | 'external'
    this.details = details
  }
}

/**
 * Persister 管理单个文档文件的读写。
 * @param {string} filePath 主文件绝对路径
 * @param {{ dataDir?: string }} opts 陪跑文件目录（默认与主文件同目录）
 */
export class Persister {
  constructor(filePath, opts = {}) {
    this.filePath = path.resolve(filePath)
    this.dataDir = opts.dataDir ? path.resolve(opts.dataDir) : path.dirname(this.filePath)
    this.format = null // 加载时探测
    this.revision = 0
    this.lastHash = null
    this._writeQueue = Promise.resolve()
    this._autosaveTimer = null
    this._savedRevision = 0
    this._autosavePath = path.join(this.dataDir, AUTOSAVE_FILENAME)
    this._viewPath = path.join(this.dataDir, VIEW_FILENAME)
  }

  autosavePath() { return this._autosavePath }
  viewPath() { return this._viewPath }

  /** 读取主文件（同时探测格式 + 记录 hash + revision 基线）。 */
  load() {
    let text
    try {
      text = fs.readFileSync(this.filePath, 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_DOC_BYTES) {
      const e = new Error(`文件超过 ${MAX_DOC_BYTES / 1024 / 1024}MB 上限`)
      e.code = 'TOO_LARGE'
      throw e
    }
    const { doc, format } = parseJson(text)
    this.format = format
    this.lastHash = sha256(Buffer.from(text, 'utf8'))
    this.revision = 1
    this._savedRevision = 1
    return doc
  }

  /** mtime + sha256 检测外部改动（保存前、加载后各比一次）。 */
  detectExternalChange() {
    if (!this.lastHash) return null
    let text
    try {
      text = fs.readFileSync(this.filePath, 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return null // 文件被删，交由上层处理
      throw err
    }
    const h = sha256(Buffer.from(text, 'utf8'))
    if (h === this.lastHash) return null
    return { externalHash: h }
  }

  /** 校验乐观锁：期望 revision 与当前不符则抛 409（携带最新 revision）。 */
  _checkRevision(expectedRevision) {
    if (expectedRevision !== undefined && expectedRevision !== null && expectedRevision !== this.revision) {
      throw new FileConflictError('revision', '文档已被其它会话修改', {
        expected: expectedRevision, latest: this.revision,
      })
    }
  }

  /** 显式保存主文件（原子写 + 格式还原 + revision++ + hash 更新）。 */
  save(doc, { expectedRevision } = {}) {
    this._checkRevision(expectedRevision)
    const external = this.detectExternalChange()
    if (external) {
      throw new FileConflictError('external', '文件已被外部编辑器修改', {
        latestHash: external.externalHash, savedHash: this.lastHash,
      })
    }
    return this._enqueue(() => {
      const nl = this.format?.newline ?? '\n'
      const indent = this.format?.indent ?? '  '
      const raw = serializeJson(doc, { newline: nl, indent })
      const buf = Buffer.from(raw, 'utf8')
      if (buf.byteLength > MAX_DOC_BYTES) {
        const e = new Error(`内容超过 ${MAX_DOC_BYTES / 1024 / 1024}MB 上限`)
        e.code = 'TOO_LARGE'
        throw e
      }
      const dir = path.dirname(this.filePath)
      fs.mkdirSync(dir, { recursive: true })
      // .bak 备份上一良好版本
      if (fs.existsSync(this.filePath)) {
        fs.copyFileSync(this.filePath, this.filePath + BACKUP_SUFFIX)
      }
      const tmp = path.join(dir, `.${path.basename(this.filePath)}.tmp`)
      const fd = fs.openSync(tmp, 'w')
      try {
        fs.writeSync(fd, buf)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, this.filePath)
      this.lastHash = sha256(buf)
      this.revision += 1
      this._savedRevision = this.revision
      return { revision: this.revision }
    })
  }

  /** 写 autosave 陪跑文件（+ 视图文件）。事务期由调用方控制；这里只管写。 */
  writeAutosave(store) {
    if (store.inTransaction) return Promise.resolve({ skipped: true })
    const payload = store.getAutosavePayload()
    payload.revision = this.revision
    const data = {
      savedAt: new Date().toISOString(),
      format: this.format, // 恢复时还原主文件格式（CRLF/LF + 缩进），防止写回产生整文件 diff
      payload,
    }
    return this._writeJsonAtomic(this._autosavePath, data)
  }

  /** 显式保存视图状态（用户主动触发才落盘）。 */
  writeViewFile(viewSnapshot) {
    return this._writeJsonAtomic(this._viewPath, {
      savedAt: new Date().toISOString(),
      view: viewSnapshot,
    })
  }

  _writeJsonAtomic(dest, dataObj) {
    return this._enqueue(() => {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      const raw = JSON.stringify(dataObj, null, 2)
      const tmp = dest + '.tmp'
      const fd = fs.openSync(tmp, 'w')
      try {
        fs.writeSync(fd, Buffer.from(raw, 'utf8'))
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, dest)
      return { ok: true }
    })
  }

  /** 串行化写队列：同一 Persister 同一时刻只允许一个写操作。 */
  _enqueue(fn) {
    const run = this._writeQueue.then(() => fn())
    // 吞掉前序错误，避免队列死锁
    this._writeQueue = run.then(() => {}, () => {})
    return run
  }

  /** 读取 autosave（崩溃恢复用）。同时恢复主文件格式（CRLF/LF + 缩进）。 */
  readAutosave() {
    try {
      const text = fs.readFileSync(this._autosavePath, 'utf8')
      const data = JSON.parse(text)
      if (data?.format) this.format = data.format
      return data?.payload ?? null
    } catch {
      return null
    }
  }

  readViewFile() {
    try {
      const text = fs.readFileSync(this._viewPath, 'utf8')
      const obj = JSON.parse(text)
      return obj?.view ?? null
    } catch {
      return null
    }
  }
}

/**
 * 文档注册表：按 path 记录已打开的 Persister，防止双会话同时写同一文件。
 * 返回 { persister, readOnly }（第二会话只读）。
 */
export class DocumentRegistry {
  constructor() {
    this.map = new Map()
  }

  open(filePath, opts = {}) {
    const key = path.resolve(filePath).toLowerCase()
    const existing = this.map.get(key)
    if (existing) {
      return { persister: existing.persister, readOnly: true, existed: true }
    }
    const persister = new Persister(filePath, opts)
    this.map.set(key, { persister })
    return { persister, readOnly: false, existed: false }
  }

  close(filePath) {
    const key = path.resolve(filePath).toLowerCase()
    return this.map.delete(key)
  }

  list() {
    return [...this.map.entries()].map(([k, v]) => ({ path: k, readOnly: v.readOnly ?? false }))
  }
}