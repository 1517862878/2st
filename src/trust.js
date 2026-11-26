/**
 * dsh-process-tree — 请求信任围栏（复刻 dsh-our-free-model/src/trust.js 的机制）。
 *
 * Host 半身要任意读写文件，这是本插件风险面最大的地方（CMS 评审 P0）。
 * 两层判定，顺序尝试：
 *   1. 组合里的 `connection` 服务（内核 /api 同样的准入决策：fence + browser-auth cookie）
 *   2. 结构回退（connection 缺失时）：loopback host + 拒绝 cross-site + Origin/Referer 与 Host 匹配
 *
 * @module src/trust.js
 */

/** 同机调用方可以合法使用的主机名。 */
const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

/** 拆 Host/Origin/Referer 为 {scheme, hostname, port}，缺失时按默认 scheme 补。 */
function authorityOf(value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let url
  try {
    url = new URL(value.includes('://') ? value.trim() : `${defaultScheme ?? 'http'}://${value.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  return { scheme: url.protocol.replace(':', ''), hostname: url.hostname.toLowerCase(), port }
}

/** 仅拥有方应用页面，绝不接受任意自定义协议页。 */
function isDesktopRelayReferer(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'dsh-app:' && url.hostname === 'app' && url.port === ''
      && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

/** 结构回退：返回拒绝原因（固定字符串，不暴露调用方输入），通过则 undefined。 */
export function structuralReason(req) {
  const host = authorityOf(req?.headers?.host, 'http')
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return 'host-not-loopback'
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site === 'cross-site') return 'cross-site'
  for (const header of ['origin', 'referer']) {
    const raw = req.headers[header]
    if (typeof raw !== 'string' || raw.trim() === '') continue
    if (header === 'referer' && isDesktopRelayReferer(raw)) {
      if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) return 'desktop-relay-markers'
      continue
    }
    const authority = authorityOf(raw.trim())
    if (authority === null) return `${header}-invalid`
    if (authority.scheme !== host.scheme || authority.hostname !== host.hostname || authority.port !== host.port) return `${header}-mismatch`
  }
  return undefined
}

/** 结构回退：拒绝则 403。 */
export function structuralRejection(req) {
  return structuralReason(req) === undefined ? undefined : 403
}

/**
 * connection 服务的延迟绑定视图（宿主 publish 晚于插件加载；区分 admit / requestRejection 两代）。
 */
export function connectionAdmissionView(service) {
  return {
    get admit() {
      const current = typeof service === 'function' ? service() : service
      if (current === undefined) return undefined
      if (typeof current.admit !== 'function' && typeof current.requestRejection === 'function') {
        return (req) => {
          const status = current.requestRejection(req)
          return status === undefined ? undefined : { rejection: status }
        }
      }
      return (req) => current.admit(req)
    },
  }
}

/**
 * 决定一个请求：返回要拒绝的 HTTP 状态，或 undefined 放行。
 * @param {object} req
 * @param {object|undefined} connection - 宿主的 connection 服务（可为 undefined）
 * @returns {number|undefined}
 */
export function rejectionFor(req, connection) {
  let decision
  try {
    const admit = connection?.admit
    if (typeof admit === 'function') {
      const admission = admit.call(connection, req)
      const status = admission && typeof admission === 'object' ? admission.rejection : undefined
      if (status !== undefined) decision = { status, source: 'connection', reason: 'host-rejected' }
    } else {
      const reject = connection?.requestRejection
      if (typeof reject === 'function') {
        const status = reject.call(connection, req)
        if (status !== undefined) decision = { status, source: 'connection', reason: 'host-rejected' }
      }
    }
  } catch {
    // Host 服务失败时绝不绕过浏览器认证
    decision = { status: 503, source: 'connection', reason: 'admission-error' }
  }
  if (decision === undefined) {
    const reason = structuralReason(req)
    if (reason !== undefined) decision = { status: 403, source: 'structural', reason }
  }
  return decision?.status
}