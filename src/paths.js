/**
 * dsh-process-tree — 路径安全（M3-P0）：黑名单 + 工作根沙箱。
 *
 * 原则（对应评审 P0「路径黑名单安全」+ M3「工作根目录沙箱」）：
 * - 禁读/禁写：DSH 自身目录（`.dsh` 段）、回收站、系统关键目录、插件自身目录；
 * - 文件名黑名单：`.autosave.json` / `.view.json` / `*.bak` / `*.tmp`
 *   （这些是插件自己的陪跑文件，绝不能作为用户文件目标）；
 * - 工作根沙箱（可选）：配置 `allowedRoot` 后，**写**必须落在沙箱内；
 *   读保持放开（黑名单之外），避免用户无法打开工作根外的已有文件。
 * - 一律 `path.resolve` 规范化后再判，防盘符/相对路径/符号串混淆。
 */
import path from 'node:path'

/** 精确文件名黑名单（小写）。 */
export const BLOCKED_NAME_EXACT = ['.autosave.json', '.view.json']

/** 扩展名黑名单（小写；只要是这些后缀即拒）。 */
export const BLOCKED_EXT = ['.bak', '.tmp']

/** 路径段黑名单（小写；路径任意位置含该段即拒）。 */
export const BLOCKED_SEGMENTS = ['.dsh', '$recycle.bin']

/** 无论如何不允许的目标根（小写；Windows 系统关键目录）。 */
export const BLOCKED_ROOTS = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
]

/** 规范化路径；非法输入返回 null。 */
export function normalizeFile(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') return null
  try {
    return path.resolve(filePath)
  } catch {
    return null
  }
}

/** 文件名是否命中黑名单（.autosave.json / .view.json / *.bak / *.tmp）。 */
export function isBlockedName(filePath) {
  const base = path.basename(filePath).toLowerCase()
  if (BLOCKED_NAME_EXACT.includes(base)) return true
  for (const ext of BLOCKED_EXT) {
    if (base.endsWith(ext)) return true
  }
  return false
}

/**
 * 完整安全校验。
 * @param {string} filePath 目标路径
 * @param {object} [opts]
 * @param {string[]} [opts.blockedRoots] 额外禁止根（如插件自身目录；自动规范化）
 * @param {string}   [opts.allowedRoot]  工作根沙箱；'write' 时目标必须在其内
 * @param {'read'|'write'} [opts.forbid] 默认 'write'；'read' 跳过沙箱限制（只黑名单）
 * @returns {{ ok: boolean, reason?: string, details?: object, resolved?: string }}
 */
export function checkPath(filePath, opts = {}) {
  const resolved = normalizeFile(filePath)
  if (!resolved) return { ok: false, reason: 'invalid-path' }
  const lower = resolved.toLowerCase()
  const forbid = opts.forbid ?? 'write'

  // 1. 段黑名单（.dsh / 回收站等）
  for (const seg of BLOCKED_SEGMENTS) {
    if (lower.includes(seg)) {
      return { ok: false, reason: 'blocked-segment', details: { segment: seg } }
    }
  }

  // 2. 根黑名单（系统关键目录）
  for (const root of BLOCKED_ROOTS) {
    if (lower === root || lower.startsWith(root + path.sep)) {
      return { ok: false, reason: 'blocked-root', details: { root } }
    }
  }

  // 3. 指定根（插件自身目录等）
  const blockedRoots = opts.blockedRoots ?? []
  for (const root of blockedRoots) {
    const r = normalizeFile(root)
    if (!r) continue
    const rl = r.toLowerCase()
    if (lower === rl || lower.startsWith(rl + path.sep)) {
      return { ok: false, reason: 'blocked-root', details: { root: r } }
    }
  }

  // 4. 文件名黑名单（插件陪跑文件）
  if (isBlockedName(resolved)) {
    return { ok: false, reason: 'blocked-name', details: { name: path.basename(resolved) } }
  }

  // 5. 工作根沙箱（仅写；读放开）
  if (forbid === 'write' && opts.allowedRoot) {
    const ar = normalizeFile(opts.allowedRoot)
    if (ar) {
      const arl = ar.toLowerCase()
      const within = lower === arl || lower.startsWith(arl + path.sep)
      if (!within) {
        return { ok: false, reason: 'outside-sandbox', details: { root: ar } }
      }
    }
  }

  return { ok: true, resolved }
}