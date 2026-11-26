/**
 * dsh-process-tree — schema：文档结构、节点校验、type 层级矩阵。
 *
 * 依据 v0.2 方案 §4：
 * - formatVersion：minor=兼容新增字段；major=结构破坏 → 解析器按 version 分派
 * - 未知字段加载时保留透传（旧文件 + 新版本互不破坏）
 * - type 父→子白名单矩阵（host 权威校验，拖拽落点先校验再允许）
 * - id 导入时生成、此后永不变；重复 id 报错
 * - label 限 200 字符、禁换行；progress 0-100 整数；status 含 none（继承父级）
 */
export const FORMAT_VERSION = 1
export const MAX_LABEL_LENGTH = 200

export const TYPES = ['project', 'subproject', 'process', 'task']

/** 父→子白名单矩阵（v0.2 §4.3）。task 是叶子，无 children。 */
export const TYPE_MATRIX = {
  project: ['subproject', 'process', 'task'],
  subproject: ['subproject', 'process', 'task'],
  process: ['process', 'task'],
  task: [],
}

export const STATUSES = ['todo', 'doing', 'done', 'blocked', 'warning', 'none']
export const BRANCH_STYLES = ['inherit', 'a', 'b', 'c', 'd', 'e', 'custom']

/** 文档根结构（v0.2 §4.1）：{ formatVersion, meta, trees[] } */
export function isDocumentShape(node) {
  return (
    node &&
    typeof node === 'object' &&
    !Array.isArray(node) &&
    typeof node.meta === 'object' &&
    Array.isArray(node.trees)
  )
}

export function newDocument(meta = {}) {
  return {
    formatVersion: FORMAT_VERSION,
    meta: { title: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...meta },
    trees: [],
  }
}

/** 生成短 uuid（导入时一次性，之后永不变）。 */
export function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return 'n-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

export class ValidationError extends Error {
  constructor(errors) {
    super('process-tree: schema validation failed')
    this.name = 'ValidationError'
    this.errors = Array.isArray(errors) ? errors : [errors]
  }
}

/** 节点校验（单节点，不含父级矩阵）。返回错误数组；未知字段保留，不报错。 */
export function validateNode(node, path = '') {
  const errors = []
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return [`${path || 'node'}: 必须是对象`]
  }
  if (typeof node.id !== 'string' || !node.id) {
    errors.push(`${path || 'node'}.id: 必须是非空字符串`)
  }
  if (typeof node.type !== 'string' || !TYPES.includes(node.type)) {
    errors.push(`${path || 'node'}.type: 必须是 ${TYPES.join('|')}`)
  }
  if (typeof node.label !== 'string') {
    errors.push(`${path || 'node'}.label: 必须是字符串`)
  } else {
    if (node.label.length > MAX_LABEL_LENGTH) errors.push(`${path || 'node'}.label: 超过 ${MAX_LABEL_LENGTH} 字符`)
    if (/[\r\n]/.test(node.label)) errors.push(`${path || 'node'}.label: 不允许换行`)
  }
  if (node.description !== undefined && typeof node.description !== 'string') {
    errors.push(`${path || 'node'}.description: 必须是字符串`)
  }
  if (node.status !== undefined && node.status !== null && !STATUSES.includes(node.status)) {
    errors.push(`${path || 'node'}.status: 必须是 ${STATUSES.join('|')}`)
  }
  if (node.progress !== undefined && node.progress !== null) {
    if (!Number.isInteger(node.progress) || node.progress < 0 || node.progress > 100) {
      errors.push(`${path || 'node'}.progress: 必须是 0-100 整数`)
    }
  }
  if (node.branchStyle !== undefined && node.branchStyle !== null && !BRANCH_STYLES.includes(node.branchStyle)) {
    errors.push(`${path || 'node'}.branchStyle: 必须是 ${BRANCH_STYLES.join('|')}`)
  }
  if (node.children !== undefined && !Array.isArray(node.children)) {
    errors.push(`${path || 'node'}.children: 必须是数组`)
  }
  // meta 透传：允许任意对象（含 null）
  if (node.meta !== undefined && node.meta !== null && (typeof node.meta !== 'object' || Array.isArray(node.meta))) {
    errors.push(`${path || 'node'}.meta: 必须是对象或 null`)
  }
  return errors
}

/**
 * 深度校验文档：层级矩阵 + 节点字段 + id 唯一。
 * 未知字段（含 meta 内未知 key）一律保留透传，不报错。
 * 返回 { ok, errors }，errors 每项含 { path, message }。
 */
export function validateDocument(doc, { collectIds = true } = {}) {
  const errors = []
  const seenIds = new Set()
  const stack = []

  if (!isDocumentShape(doc)) {
    return { ok: false, errors: [{ path: '', message: '文档结构必须是 { formatVersion, meta, trees[] }' }] }
  }
  if (typeof doc.formatVersion !== 'number' || doc.formatVersion > FORMAT_VERSION) {
    errors.push({ path: 'formatVersion', message: `不支持 formatVersion=${doc.formatVersion}（当前 ${FORMAT_VERSION}）` })
    return { ok: false, errors }
  }

  function walk(node, parentType, p) {
    if (stack.includes(node)) {
      errors.push({ path: p, message: '存在循环引用' })
      return
    }
    stack.push(node)
    // 节点字段校验
    for (const msg of validateNode(node, p)) {
      errors.push({ path: derivePath(p, msg), message: msg })
    }
    // id 唯一
    if (collectIds && typeof node.id === 'string') {
      if (seenIds.has(node.id)) errors.push({ path: p + '.id', message: `重复 id: ${node.id}` })
      seenIds.add(node.id)
    }
    // type 层级矩阵（父→子合法）
    if (parentType && node.type) {
      const allowed = TYPE_MATRIX[parentType]
      if (!allowed || !allowed.includes(node.type)) {
        errors.push({ path: p, message: `type ${node.type} 不能挂在 ${parentType} 下（合法子类型: ${allowed.join(', ')}）` })
      }
    }
    // children 递归
    if (Array.isArray(node.children)) {
      node.children.forEach((child, i) => walk(child, node.type, `${p}.children[${i}]`))
    }
    stack.pop()
  }

  doc.trees.forEach((tree, i) => walk(tree, null, `trees[${i}]`))
  return { ok: errors.length === 0, errors }
}

function derivePath(p, msg) {
  // 校验函数返回的错误消息形如 "<path>: msg" 或首 token 是路径；这里直接拼接前缀避免重复
  if (msg.startsWith(p)) return msg
  const idx = msg.indexOf(':')
  if (idx === -1) return p + ' ' + msg
  return msg
}