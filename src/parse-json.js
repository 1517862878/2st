/**
 * dsh-process-tree — JSON 解析与格式探测。
 *
 * v0.2 §4.4 P0：加载时探测 \r\n / 缩进风格（2/4 空格 / tab）并记忆，保存时还原，
 * 防止 `JSON.stringify(x, null, 2)` 的 LF 写回产生整文件 diff。
 *
 * 提供：
 * - parseJson(text)           → { doc, format } | throws（带行号）
 * - detectFormat(text)        → { newline: '\r\n'|'\n', indent: '\t'|'  '|'    ' }
 * - serializeJson(doc, format)→ string（按记忆格式还原）
 */
export const NEWLINE_CRLF = '\r\n'
export const NEWLINE_LF = '\n'

/** 探测文本换行与缩进风格。 */
export function detectFormat(text) {
  const crlf = (text.match(/\r\n/g) || []).length
  const lf = (text.match(/(?<!\r)\n/g) || []).length
  const newline = crlf >= lf && crlf > 0 ? NEWLINE_CRLF : NEWLINE_LF

  // 缩进：找第一个多行结构里的前导空白（选最少公共缩进作为代表，粗略但够用）
  let indent = '  '
  const lines = text.split(/\r\n|\n/)
  for (const line of lines) {
    if (!/^\s*\S/.test(line)) continue
    const leading = line.match(/^[ \t]+/)?.[0] ?? ''
    if (leading.length === 0) continue
    if (leading.startsWith('\t')) { indent = '\t'; break }
    const spaces = leading.length
    if (spaces > 0) {
      if (spaces === 4 || spaces === 8) { indent = spaces % 4 === 0 ? '    ' : '  ' }
      else indent = '  '
      break
    }
  }
  return { newline, indent }
}

/** 定位 JSON 解析错误所在行号（兼容 V8 新旧两种错误格式）。 */
export function errorLineOf(text, error) {
  const msg = String(error?.message ?? '')
  // 新格式（Node 20+）: Unexpected token '}', "{\n  \"a\": 1,\n  \"b\": }" is not valid JSON
  const v8new = msg.match(/"([\s\S]*?)"\s+is not valid JSON/)
  if (v8new) {
    const snippet = v8new[1]
    // 片段里的换行是真实 \n（V8 新格式，内层引号未转义），
    // token 位于最后一个换行之后的行
    const nl = (snippet.match(/\n/g) || []).length
    return nl + 1
  }
  // 旧格式: ... position N
  const match = /position (\d+)/.exec(msg)
  if (match) {
    const pos = Number(match[1])
    return text.slice(0, pos).split(/\r\n|\n/).length
  }
  return null
}

/**
 * 解析 JSON 文本为文档。
 * @returns {{ doc: object, format: {newline, indent} }}
 * @throws 带行号的 Error
 */
export function parseJson(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    const err = new Error('process-tree: 文件为空')
    err.line = 1
    throw err
  }
  let doc
  try {
    doc = JSON.parse(text)
  } catch (raw) {
    const err = new Error(`process-tree: JSON 解析失败（第 ${errorLineOf(text, raw) ?? '?'} 行）: ${raw.message}`)
    err.line = errorLineOf(text, raw)
    err.cause = raw
    throw err
  }
  return { doc, format: detectFormat(text) }
}

/** 按记忆的格式序列化 JSON（还原换行与缩进）。 */
export function serializeJson(doc, format = { newline: NEWLINE_LF, indent: '  ' }) {
  const nl = format.newline === NEWLINE_CRLF ? NEWLINE_CRLF : NEWLINE_LF
  const raw = JSON.stringify(doc, null, format.indent)
  if (nl === NEWLINE_CRLF) return raw.replace(/\n/g, NEWLINE_CRLF)
  return raw
}