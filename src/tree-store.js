/**
 * dsh-process-tree — 内存树 + 命令栈（undo/redo）+ 回收站 + 事务标志。
 *
 * v0.2 §5：
 * - 命令模式：每操作 { name, forward, backward }；undo/redo 栈上限 100
 * - move 记 (oldParentId, oldIndex, newParentId, newIndex)，backward 精确还原
 * - delete 整棵子树进回收站（deleted + deletedAt），独立于撤销栈；purge 才物理删除
 * - 层级矩阵与防环在 store 内先校验再执行（拖拽落点先校验再允许）
 * - inTransaction：drag/编辑复合事务期间不置 dirty，commit 才置（持久化层据此暂停 autosave）
 */
import { makeId, TYPE_MATRIX } from './schema.js'

export const UNDO_LIMIT = 100

/** 从 doc 摘除子树（连同后代）的索引登记。 */
function dropSubtree(store, node) {
  const drop = (n) => {
    store._byId.delete(n.id)
    store._parentOf.delete(n.id)
    n.children?.forEach(drop)
  }
  drop(node)
}

/** 重新登记子树（及其后代）的索引。 */
function addSubtree(store, node, parent) {
  const add = (n, p) => {
    store._byId.set(n.id, n)
    store._parentOf.set(n.id, p)
    n.children?.forEach(c => add(c, n))
  }
  add(node, parent)
}

function cloneNode(node) {
  return JSON.parse(JSON.stringify(node))
}

/** 视图层（collapsed / branchStyleOverride / 布局坐标）。只进 session + autosave，不落主文件。 */
export class ViewState {
  constructor() {
    this.map = new Map()
  }

  get(id) {
    return this.map.get(id) ?? null
  }

  set(id, partial) {
    const cur = this.map.get(id) ?? {}
    this.map.set(id, { ...cur, ...partial })
  }

  delete(id) {
    this.map.delete(id)
  }

  snapshot() {
    return Object.fromEntries(this.map)
  }

  load(snapshot) {
    this.map = new Map(Object.entries(snapshot ?? {}))
  }
}

export class TreeStore {
  constructor(document) {
    this.doc = document ?? { formatVersion: 1, meta: {}, trees: [] }
    this.undoStack = []
    this.redoStack = []
    this.trash = new Map() // id -> { node, parentId, index }
    this.view = new ViewState()
    this.inTransaction = false
    this._dirty = false
    this._txChanged = false
    this._reindex()
  }

  get dirty() {
    return this._dirty
  }

  markClean() {
    this._dirty = false
    this._txChanged = false
  }

  /** 重建 id/父级索引（加载文档后调用）。 */
  _reindex() {
    this._byId = new Map()
    this._parentOf = new Map()
    const walk = (node, parent) => {
      if (node && typeof node.id === 'string') {
        this._byId.set(node.id, node)
        if (parent) this._parentOf.set(node.id, parent)
      }
      if (Array.isArray(node?.children)) node.children.forEach((c) => walk(c, node))
    }
    for (const tree of this.doc.trees) walk(tree, null)
  }

  getNode(id) {
    return this._byId.get(id) ?? null
  }

  getParent(id) {
    return this._parentOf.get(id) ?? null
  }

  _indexOf(parent, id) {
    return parent.children.findIndex((c) => c.id === id)
  }

  _markDirty() {
    if (this.inTransaction) this._txChanged = true
    else this._dirty = true
  }

  _push(cmd) {
    this.undoStack.push(cmd)
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift()
    this.redoStack = []
    this._markDirty()
  }

  // ── 事务（复合编辑期间持久化层暂停 autosave）──

  beginTransaction() {
    if (this.inTransaction) throw new Error('tree-store: 事务已在进行中')
    this.inTransaction = true
    this._txChanged = false
  }

  commitTransaction() {
    if (!this.inTransaction) throw new Error('tree-store: 无事务可提交')
    this.inTransaction = false
    if (this._txChanged) this._dirty = true
    this._txChanged = false
  }

  abortTransaction() {
    this.inTransaction = false
    this._txChanged = false
  }

  // ── 新增节点 ──

  /** 新增顶层根树（project）。空文档建根用；入命令栈可撤销。 */
  addTree(treeData, index) {
    const tree = cloneNode(treeData ?? {})
    if (!tree.id) tree.id = makeId()
    if (this._byId.has(tree.id)) throw new Error(`addTree: id ${tree.id} 已存在`)
    // 根节点强制 project（传错 type 也自动纠正，面向大众宽容处理）
    tree.type = 'project'
    if (!Array.isArray(tree.children)) tree.children = []
    if (!tree.label) tree.label = '新项目'
    const at = index == null ? this.doc.trees.length : index

    const cmd = {
      name: 'addTree',
      forward: () => {
        this.doc.trees.splice(at, 0, tree)
        addSubtree(this, tree, null)
      },
      backward: () => {
        const i = this.doc.trees.findIndex((t) => t.id === tree.id)
        if (i >= 0) this.doc.trees.splice(i, 1)
        dropSubtree(this, tree)
      },
    }
    cmd.forward()
    this._push(cmd)
    return tree.id
  }

  addNode(parentId, nodeData, index) {
    const parent = this._byId.get(parentId)
    if (!parent) throw new Error(`addNode: 父节点 ${parentId} 不存在`)
    if (!Array.isArray(parent.children)) parent.children = []
    const node = cloneNode(nodeData ?? {})
    if (!node.id) node.id = makeId()
    if (this._byId.has(node.id)) throw new Error(`addNode: id ${node.id} 已存在`)
    if (!Array.isArray(node.children)) node.children = []
    const at = index == null ? parent.children.length : index

    const cmd = {
      name: 'add',
      forward: () => {
        parent.children.splice(at, 0, node)
        this._byId.set(node.id, node)
        this._parentOf.set(node.id, parent)
      },
      backward: () => {
        const i = this._indexOf(parent, node.id)
        parent.children.splice(i, 1)
        this._byId.delete(node.id)
        this._parentOf.delete(node.id)
      },
    }
    cmd.forward()
    this._push(cmd)
    return node.id
  }

  // ── 删除（软删进回收站 / 物理删除）──

  removeNode(id, { soft = true } = {}) {
    const node = this._byId.get(id)
    if (!node) throw new Error(`removeNode: 节点 ${id} 不存在`)
    const parent = this._parentOf.get(id)
    if (!parent) throw new Error(`removeNode: 顶层 tree 不能删除`)

    const index = this._indexOf(parent, node.id)
    const cmd = {
      name: soft ? 'softDelete' : 'delete',
      forward: () => {
        parent.children.splice(index, 1)
        dropSubtree(this, node)
        node.deleted = true
        node.deletedAt = new Date().toISOString()
        this.trash.set(id, { node, parentId: parent.id, index, soft })
      },
      backward: () => {
        this.trash.delete(id)
        delete node.deleted
        delete node.deletedAt
        parent.children.splice(Math.min(index, parent.children.length), 0, node)
        addSubtree(this, node, parent)
      },
    }
    cmd.forward()
    this._push(cmd)
    return true
  }

  // ── 修改字段（仅内容层；视图层走 ViewState）──

  patchNode(id, patch) {
    const node = this._byId.get(id)
    if (!node) throw new Error(`patchNode: 节点 ${id} 不存在`)
    const allowed = ['label', 'description', 'status', 'progress', 'branchStyle']
    const old = {}
    const chg = {}
    for (const k of allowed) {
      if (k in patch) {
        old[k] = node[k]
        chg[k] = patch[k]
      }
    }
    if (!Object.keys(chg).length) return false

    const cmd = {
      name: 'patch',
      forward: () => Object.assign(node, chg),
      backward: () => {
        for (const k of Object.keys(chg)) {
          if (old[k] === undefined) delete node[k]
          else node[k] = old[k]
        }
      },
    }
    cmd.forward()
    this._push(cmd)
    return true
  }

  // ── 移动（拖拽重挂接 / 排序）──

  moveNode(id, newParentId, newIndex) {
    const node = this._byId.get(id)
    if (!node) throw new Error(`moveNode: 节点 ${id} 不存在`)
    if (id === newParentId) throw new Error('moveNode: 不能移到自己下面')
    // 顶层 tree（根）不能移动；须在防环检查之前
    if (!this._parentOf.has(id)) throw new Error('moveNode: 顶层 tree 不能移动')
    const newParent = this._byId.get(newParentId)
    if (!newParent) throw new Error(`moveNode: 新父节点 ${newParentId} 不存在`)

    // 防环：newParent 不能是 node 的后代
    let p = newParent
    while (p) {
      if (p.id === id) throw new Error('moveNode: 不能移进自己的子树')
      p = this._parentOf.get(p.id)
    }

    // 层级矩阵校验（落点先校验再允许）
    const allowed = TYPE_MATRIX[newParent.type] ?? []
    if (!allowed.includes(node.type)) {
      throw new Error(`moveNode: type ${node.type} 不能挂在 ${newParent.type} 下（合法: ${allowed.join(', ') || '无'}）`)
    }

    const oldParent = this._parentOf.get(id)
    if (!oldParent) throw new Error('moveNode: 顶层 tree 不能移动')
    const oldIndex = this._indexOf(oldParent, id)
    const at = newIndex == null ? newParent.children.length : newIndex

    const cmd = {
      name: 'move',
      forward: () => {
        oldParent.children.splice(this._indexOf(oldParent, id), 1)
        newParent.children.splice(Math.min(at, newParent.children.length), 0, node)
        this._parentOf.set(id, newParent)
      },
      backward: () => {
        newParent.children.splice(this._indexOf(newParent, id), 1)
        oldParent.children.splice(Math.min(oldIndex, oldParent.children.length), 0, node)
        this._parentOf.set(id, oldParent)
      },
    }
    cmd.forward()
    this._push(cmd)
    return true
  }

  // ── 回收站（独立于撤销栈）──

  listTrash() {
    return [...this.trash.values()].map(({ node, parentId, index }) => ({
      id: node.id, label: node.label, type: node.type, parentId, index, deletedAt: node.deletedAt,
    }))
  }

  /** 回收站完整序列化（含完整子树，供 autosave 恢复）。 */
  serializeTrash() {
    return [...this.trash.values()].map(({ node, parentId, index }) => ({
      node: cloneNode(node), parentId, index,
    }))
  }

  restoreFromTrash(id) {
    const entry = this.trash.get(id)
    if (!entry) return { ok: false, reason: 'not-in-trash' }
    const { node, parentId, index } = entry
    const parent = this._byId.get(parentId)
    if (!parent) return { ok: false, reason: '原父节点已不存在' }

    this.trash.delete(id)
    delete node.deleted
    delete node.deletedAt
    parent.children.splice(Math.min(index, parent.children.length), 0, node)
    addSubtree(this, node, parent)

    // 还原也入撤销栈：undo 还原 = 再软删回回收站
    this._push({
      name: 'restore',
      forward: () => {},
      backward: () => {
        parent.children.splice(this._indexOf(parent, id), 1)
        dropSubtree(this, node)
        node.deleted = true
        node.deletedAt = new Date().toISOString()
        this.trash.set(id, { node, parentId, index })
      },
    })
    return { ok: true }
  }

  purgeTrash() {
    const n = this.trash.size
    this.trash.clear()
    if (n > 0) this._markDirty()
    return n
  }

  // ── undo / redo ──

  undo() {
    if (!this.undoStack.length) return false
    const cmd = this.undoStack.pop()
    cmd.backward()
    this.redoStack.push(cmd)
    this._markDirty()
    return true
  }

  redo() {
    if (!this.redoStack.length) return false
    const cmd = this.redoStack.pop()
    cmd.forward()
    this.undoStack.push(cmd)
    this._markDirty()
    return true
  }

  // ── 保存快照 ──

  /** 主文件保存内容：doc 深拷贝（trash 已摘出，不在 doc 内）。 */
  getDocumentForSave() {
    return cloneNode(this.doc)
  }

  /** autosave 载荷：doc + trash + view，全部可恢复。 */
  getAutosavePayload() {
    return {
      formatVersion: 1,
      revision: 0, // 由 Persister 覆写
      doc: this.getDocumentForSave(),
      trash: this.serializeTrash(),
      view: this.view.snapshot(),
    }
  }

  /** 从 autosave 载荷恢复（含回收站完整子树与视图状态）。 */
  loadAutosavePayload(payload) {
    if (!payload || !payload.doc) return false
    this.doc = cloneNode(payload.doc)
    this.undoStack = []
    this.redoStack = []
    this.trash = new Map()
    for (const t of payload.trash ?? []) {
      if (!t || !t.node || typeof t.node.id !== 'string') continue
      this.trash.set(t.node.id, { node: cloneNode(t.node), parentId: t.parentId, index: t.index ?? 0 })
    }
    this._reindex()
    this.view.load(payload.view)
    this._dirty = false
    return true
  }
}