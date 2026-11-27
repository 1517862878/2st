/**
 * dsh-process-tree — 文件变更 watcher（M3 SSE 实时推送的数据源）。
 *
 * - 每个 path 一个 FSWatcher（去重）
 * - 防抖 300ms：一次写入风暴只触发一次 onChange({path})
 * - watch 幂等；unwatch 可恢复；close 全清
 * - 与 routes 解耦，可独立单元测试（真实 fs.watch）
 */
import fs from 'node:fs'

const DEBOUNCE_MS = 300

export class FileWatcher {
  /**
   * @param {{ onChange?: (e:{path:string}) => void, debounceMs?: number }} [opts]
   */
  constructor(opts = {}) {
    this.onChange = opts.onChange ?? (() => {})
    this.debounceMs = opts.debounceMs ?? DEBOUNCE_MS
    this._watchers = new Map() // path -> FSWatcher
    this._timers = new Map()   // path -> Timeout
    this._closed = false
  }

  /** 开始监听 path（幂等）。返回是否已注册（true=新注册）。 */
  watch(targetPath) {
    if (this._closed || this._watchers.has(targetPath)) return false
    let watcher
    try {
      watcher = fs.watch(targetPath, (eventType, filename) => {
        if (eventType === 'rename' && !fs.existsSync(targetPath)) {
          // 文件被删 → 也通知（客户端可提示）
        }
        this._schedule(targetPath)
      })
    } catch {
      return false // 目录不存在/无权限：静默跳过（读文件时已有错误路径）
    }
    this._watchers.set(targetPath, watcher)
    return true
  }

  _schedule(targetPath) {
    if (this._timers.has(targetPath)) clearTimeout(this._timers.get(targetPath))
    const t = setTimeout(() => {
      this._timers.delete(targetPath)
      this.onChange({ path: targetPath })
    }, this.debounceMs)
    t.unref?.()
    this._timers.set(targetPath, t)
  }

  /** 停止监听 path。 */
  unwatch(targetPath) {
    const w = this._watchers.get(targetPath)
    if (w) {
      try { w.close() } catch { /* 已有清理 */ }
      this._watchers.delete(targetPath)
    }
    const t = this._timers.get(targetPath)
    if (t) { clearTimeout(t); this._timers.delete(targetPath) }
  }

  /** 全部关闭。 */
  close() {
    this._closed = true
    for (const w of this._watchers.values()) {
      try { w.close() } catch { /* ignore */ }
    }
    this._watchers.clear()
    for (const t of this._timers.values()) clearTimeout(t)
    this._timers.clear()
  }
}