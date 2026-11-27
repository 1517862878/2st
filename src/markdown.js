/**
 * dsh-process-tree — Markdown 单向导入（M3）。
 *
 * 规则（快照生成新 JSON；原 .md 永不回写）：
 * - `#`   → project 根（多个 # = 多棵项目树）
 * - `##`  → subproject；`###` → process；`####`+ → task
 * - 列表项（`-`/`*`/`+`/`1.`）→ 当前标题下的 task 叶子
 * - 无任何 `#` 级标题时自动创建一个 project 根（附 warning）
 * - 标题层级跳变（如 # → ###）→ warning
 * - ``` 围栏代码块内容跳过
 * - 状态标记：`[x]` → done、`[ ]` → todo、`[doing]`/`[blocked]`/`[warning]` → 对应 status
 * - 注解 `<!-- pt:id="..." -->` 保留 id（重新导入 id 稳定，字段不丢）
 *
 * @module src/markdown.js
 */
import { makeId } from './schema.js'

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*$/
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*?)\s*$/
const ANNOTATION_RE = /<!--\s*pt:id=["']([^"'\s]+)["']\s*-->/
const STATUS_BRACKET_RE = /^\s*\[(x|X| |doing|blocked|warning|todo|done)\]\s*(.*)$/
const FENCE_RE = /^\s*```/

const H_TYPE = { 1: 'project', 2: 'subproject', 3: 'process' } // ≥4 → task

/** 清理 label：去 markdown 粗体/行内码/剩余方括号标记。 */
function cleanLabel(raw) {
  return String(raw ?? '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从行尾取注解 id；无则生成新 id。 */
function idFor(line, fallback) {
  const m = ANNOTATION_RE.exec(line)
  return m ? m[1] : fallback()
}

/** 状态解析：返回 { status, rest } 或 { status: null, rest: line }。 */
function statusOf(line) {
  const m = STATUS_BRACKET_RE.exec(line)
  if (!m) return { status: null, rest: line }
  const mark = m[1]
  let status = null
  if (mark === 'x' || mark === 'X' || mark === 'done') status = 'done'
  else if (mark === ' ') status = 'todo'
  else if (mark === 'doing' || mark === 'blocked' || mark === 'warning') status = mark
  return { status, rest: m[2] || '' }
}

/** 摘除行尾注解注释（保留其余文本）。 */
function stripAnnotation(line) {
  return line.replace(ANNOTATION_RE, '').trim()
}

/**
 * 解析 Markdown 文本为 trees。
 * @param {string} text
 * @param {string} [sourceName] 用于自动根命名
 * @returns {{ trees: object[], warnings: string[], meta: { title: string } }}
 */
export function parseMarkdown(text, sourceName = '') {
  const warnings = []
  const trees = []
  // 层栈：每层最近标题节点；stack[0] 预留给自动根（可能不存在）
  const stack = [null, null, null, null, null, null] // 1..6
  let fenced = false
  let sawRoot = false
  let lastLevel = 0

  const lineEnds = text.split(/\r\n|\n|\r/)

  const currentParent = (level) => {
    // 找最近一层 level' < level 的节点
    for (let l = level - 1; l >= 1; l--) {
      if (stack[l]) return stack[l]
    }
    return null
  }

  // 确保自动根存在（无 # 时的兜底）
  const ensureAutoRoot = () => {
    if (stack[0]) return stack[0]
    const root = mkNode('project', sourceName ? `项目（${sourceName}）` : '导入的项目', 'todo', null)
    stack[0] = root
    trees.push(root)
    warnings.push('未找到 "#" 级标题，已自动创建项目根')
    return root
  }

  function mkNode(type, label, status, id) {
    return {
      id: id ?? makeId(),
      type,
      label: label || (type === 'project' ? '新项目' : '新节点'),
      ...(status ? { status } : {}),
      children: [],
    }
  }

  for (const raw of lineEnds) {
    const line = raw.trim()
    if (fenced) {
      if (FENCE_RE.test(line)) fenced = false
      continue
    }
    if (FENCE_RE.test(line)) { fenced = true; continue }
    if (line === '') continue

    // 全行注释（非注解）跳过
    if (line.startsWith('<!--')) continue

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1].length
      const text = cleanLabel(stripAnnotation(heading[2]))
      const type = H_TYPE[level] ?? 'task'
      if (level === 1) sawRoot = true
      if (lastLevel > 0 && level > lastLevel + 1) {
        warnings.push(`标题层级跳变（第 ${lineEnds.indexOf(raw) + 1} 行：${'#'.repeat(level)} → ${'#'.repeat(lastLevel)}）`)
      }
      let parent = null
      if (level === 1) {
        parent = null // 新根
      } else {
        if (!sawRoot && level > 1) ensureAutoRoot()
        parent = currentParent(level) ?? (stack[0] || ensureAutoRoot())
      }
      const node = mkNode(type, text, null, idFor(line, makeId))
      if (parent) parent.children.push(node)
      else trees.push(node)
      stack[level] = node
      // 重置更深层
      for (let l = level + 1; l <= 6; l++) stack[l] = null
      lastLevel = level
      continue
    }

    const item = LIST_ITEM_RE.exec(line)
    if (item) {
      // 列表项挂到「最近的标题」上下文（从深到浅找）
      const parent = stack[6] || stack[5] || stack[4] || stack[3] || stack[2] || stack[1] || (sawRoot ? null : ensureAutoRoot())
      if (!parent) {
        warnings.push('列表项出现在标题之前，已跳过')
        continue
      }
      const { status, rest } = statusOf(stripAnnotation(item[1]))
      const label = cleanLabel(rest)
      if (!label) continue
      const existing = parent.children.find((c) => c.label === label && c.type === 'task')
      if (existing) {
        warnings.push(`重复列表项已合并: ${label}`)
        continue
      }
      parent.children.push(mkNode('task', label, status, idFor(line, makeId)))
      continue
    }

    // 其它非空行 → 当作当前上下文里的任务文本（宽容）
    if (sawRoot || stack[0]) {
      const parent = stack[6] || stack[5] || stack[4] || stack[3] || stack[2] || stack[1] || stack[0]
      if (parent) {
        const { status, rest } = statusOf(stripAnnotation(line))
        const label = cleanLabel(rest)
        if (label) {
          warnings.push(`普通文本行已转为任务: ${label.slice(0, 24)}${label.length > 24 ? '…' : ''}`)
          parent.children.push(mkNode('task', label, status, idFor(line, makeId)))
        }
      }
    }
  }

  // 空文档 → 至少一个空 project 根
  if (trees.length === 0) {
    const root = mkNode('project', sourceName ? `项目（${sourceName}）` : '导入的项目', null, null)
    trees.push(root)
    warnings.push('文档为空，已创建空项目根')
  }

  const title = firstTextOf(trees) ?? (sourceName || '导入的项目')
  return { trees, warnings, meta: { title } }
}

function firstTextOf(trees) {
  for (const t of trees) {
    if (t.label) return t.label
  }
  return null
}