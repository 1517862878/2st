/**
 * dsh-process-tree — 渲染引擎（纯函数，Node 可测；client.js 内联同构实现）。
 *
 * M2 性能重构（相对 v2.0）：
 * - 布局线性化：宽度 memo 化（首次后序、此后 O(1) 命中），place 单趟前序 →
 *   整树 O(N)（v2.0 的 measure 在 place 内逐层重算，最坏 O(N·depth)）
 * - 命中测试用深度桶（layout.byDepth）：从最深到最浅逐桶扫描，
 *   平均 O(1)~O(桶宽)，替代全表线性扫描 O(N)
 * - visibleNodes 视口裁剪：只枚举与视口相交的节点（绘制跳过视口外/折叠内）
 * - layout.xSorted：按节点右界排序的 id 数组，供二分定位视口起点
 *
 * 职责（与视觉层分离）：
 * - computeLayout：递归分层布局（叶子=1 单位宽，内部节点=子节点宽之和，子节点均分父区间）
 * - branchPath：父→子枝干的三次贝塞尔（每个分项都是分叉点 = 每个子节点一条独立枝干）
 * - styleFor：type/status/branchStyle → { color, glow, width, dash } 科技风映射
 * - 折叠（collapsed）参与布局：折叠节点不展开子树宽度
 *
 * 坐标系：画布坐标（px）。根树横排在顶部，向下生长。
 */

export const NODE_W = 150
export const NODE_H = 32
export const V_GAP = 64
export const H_GAP = 14
export const PAD = 48
export const TYPES = ['project', 'subproject', 'process', 'task']
export const STATUSES = ['todo', 'doing', 'done', 'blocked', 'warning', 'none']

/** 主题 A（默认科技风深色）与主题 B（霓虹暖）的枝干颜色。 */
export const THEMES = {
  tech: {
    branch: { project: '#4da3ff', subproject: '#33e0b0', process: '#b07bff', task: '#67e8f9' },
    nodeFill: 'rgba(13,22,38,0.92)',
    nodeStroke: '#2c4a6e',
    label: '#dcebff',
    dimLabel: '#7a93b8',
    grid: 'rgba(40,70,120,0.10)',
    glow: '#4da3ff',
    textPrimary: '#dcebff',
  },
  neon: {
    branch: { project: '#ff9e4d', subproject: '#ff4d6d', process: '#ffd166', task: '#c77dff' },
    nodeFill: 'rgba(30,12,28,0.92)',
    nodeStroke: '#7a4568',
    label: '#ffe8f0',
    dimLabel: '#b08ba0',
    grid: 'rgba(200,90,150,0.10)',
    glow: '#ff4d6d',
    textPrimary: '#ffe8f0',
  },
}

/** status → 枝干/节点强调色的亮度/色调覆盖。 */
export const STATUS_COLOR = {
  todo: null,        // 继承 type 色
  doing: '#ffffff',  // 提亮（做动效）
  done: null,        // 变淡由 glow/width 表达
  blocked: '#ff5d5d',
  warning: '#ffd166',
  none: null,
}

/** 节点尺寸（含折叠按钮区）。 */
export const BRANCH_STYLE_DASH = {
  a: [],        // 实线
  b: [6, 4],    // 虚线
  c: [2, 5],    // 点线
  d: [12, 6],   // 长虚线
}

/**
 * 计算整树布局（O(N)）。
 * @param {Array<object>} trees 文档 trees
 * @param {object} view collapsed: { [id]: true }
 * @returns {{ nodes: Map<string,{x,y,w,h,depth,node,parent}>, byDepth: Map<number,string[]>,
 *             xSorted: string[], width, height }}
 */
export function computeLayout(trees, view = {}) {
  const nodes = new Map()
  const byDepth = new Map()
  const collapsed = view ?? {}
  const memoW = new Map() // id -> 子树宽度（memo 使 measure 摊还 O(1)）
  let maxDepth = 0
  let totalWidth = 0

  // 后序宽度（memo 化；折叠=1，叶子=1，内部=子宽之和）
  function measure(node) {
    if (!node || typeof node !== 'object') return 1
    if (memoW.has(node.id)) return memoW.get(node.id)
    let w
    const children = Array.isArray(node.children) ? node.children : []
    if (!children.length || collapsed[node.id]) w = 1
    else {
      w = 0
      for (const c of children) w += measure(c)
    }
    memoW.set(node.id, w)
    return w
  }

  // 前序定位（单趟；子区间按各自宽度均分父区间）
  // parent 存的是【父节点的布局条目】（带 x/y/w/h 坐标），不是原始树节点——
  // branchPath/client 绘制读 parent.x/y/h，原始节点对象没有这些字段（NaN 根因）。
  function place(node, x0, x1, depth, parentEntry) {
    const w = Math.max(measure(node), 1)
    const x = x0 + (x1 - x0) / 2
    const y = PAD + depth * (NODE_H + V_GAP)
    const entry = { x, y, w: NODE_W, h: NODE_H, depth, node, parent: parentEntry }
    nodes.set(node.id, entry)
    let bucket = byDepth.get(depth)
    if (!bucket) byDepth.set(depth, (bucket = []))
    bucket.push(node.id)
    if (depth > maxDepth) maxDepth = depth
    const children = Array.isArray(node.children) ? node.children : []
    if (children.length && !collapsed[node.id]) {
      const step = (x1 - x0) / w
      let cx = x0
      for (const child of children) {
        const cw = Math.max(measure(child), 1)
        const chX0 = cx
        cx += cw * step
        place(child, chX0, cx, depth + 1, entry)
      }
    }
    return x
  }

  const roots = Array.isArray(trees) ? trees : []
  if (roots.length) {
    totalWidth = roots.reduce((s, t) => s + measure(t), 0)
    let cursor = 0
    for (const tree of roots) {
      const tw = measure(tree)
      const x0 = PAD + cursor * (NODE_W + H_GAP)
      cursor += tw + H_GAP / NODE_W
      place(tree, x0, x0 + tw * NODE_W, 0, null)
    }
  }
  const width = Math.max(PAD * 2, totalWidth * NODE_W + (roots.length - 1) * H_GAP + PAD * 2)
  const height = PAD * 2 + (maxDepth + 1) * NODE_H + maxDepth * V_GAP

  // 按节点右界升序的 id 列表（视口裁剪二分起点）
  const xSorted = [...nodes.entries()]
    .map(([id, n]) => [id, n.x + n.w / 2])
    .sort((a, b) => a[1] - b[1])
    .map(([id]) => id)

  // 每深度桶按 x 升序 + 二分命中（同 depth 节点的 x 区间互不重叠、y 相同 →
  // 命中 = 桶内二分找含 px 区间，O(log 桶宽)）
  const byDepthSorted = new Map()
  for (const [d, ids] of byDepth) {
    byDepthSorted.set(d, ids.slice().sort((a, b) => nodes.get(a).x - nodes.get(b).x))
  }

  return { nodes, byDepth, byDepthSorted, xSorted, width, height }
}

/**
 * 视口裁剪：只返回与 viewport 矩形相交的节点（含 padding 外扩）。
 * @param {object} layout
 * @param {{x:number,y:number,width:number,height:number}} viewport 世界坐标（未缩放）
 * @param {number} [padding]
 * @returns {{ nodes: Map<string, entry>, anyOutside: boolean, visibleCount: number }}
 */
export function visibleNodes(layout, viewport, padding = 0) {
  const out = new Map()
  const vx0 = viewport.x - padding
  const vy0 = viewport.y - padding
  const vx1 = viewport.x + viewport.width + padding
  const vy1 = viewport.y + viewport.height + padding
  let anyOutside = false
  let visibleCount = 0

  // 二分：定位第一个右界 ≥ vx0 的节点，减少左端无关扫描（O(logN + k)）
  const ids = layout.xSorted
  const half = NODE_W / 2
  const rightOf = (id) => layout.nodes.get(id).x + half
  let lo = 0
  let hi = ids.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rightOf(ids[mid]) < vx0) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < ids.length; i++) {
    const id = ids[i]
    const n = layout.nodes.get(id)
    const nx0 = n.x - half
    if (nx0 > vx1) break
    if (n.y + n.h / 2 < vy0 || n.y - n.h / 2 > vy1) {
      anyOutside = true
      continue
    }
    out.set(id, n)
    visibleCount++
  }
  return { nodes: out, anyOutside: visibleCount < layout.nodes.size, visibleCount }
}

/**
 * 命中最深层优先。
 * 每层桶按 x 排序做二分（同层 x 区间不重叠、y 相同），从深到浅找第一个含 (px,py) 的节点。
 * 兼容旧签名：layout 无 byDepthSorted 时退化为全表扫描。
 */
export function hitTest(layout, px, py, padding = 0) {
  const sorted = layout?.byDepthSorted
  if (sorted && sorted.size) {
    const depths = [...sorted.keys()].sort((a, b) => b - a)
    for (const d of depths) {
      const bucket = sorted.get(d)
      const nodes = layout.nodes
      // 二分找第一个右界 >= px-padding 的节点
      let lo = 0, hi = bucket.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        const n = nodes.get(bucket[mid])
        if (n.x + n.w / 2 < px - padding) lo = mid + 1
        else hi = mid
      }
      // 从 lo 起向后扫（最多越过相邻几个节点；同层 x 区间互不重叠）
      for (let i = lo; i < bucket.length; i++) {
        const n = nodes.get(bucket[i])
        if (n.x - n.w / 2 > px + padding) break
        if (py >= n.y - n.h / 2 - padding && py <= n.y + n.h / 2 + padding) {
          return { id: bucket[i], node: n }
        }
      }
    }
    return null
  }
  // 回退：线性扫描
  let hit = null
  for (const [id, n] of layout?.nodes ?? []) {
    if (px >= n.x - n.w / 2 - padding && px <= n.x + n.w / 2 + padding &&
        py >= n.y - n.h / 2 - padding && py <= n.y + n.h / 2 + padding) {
      if (!hit || n.depth >= hit.node.depth) hit = { id, node: n }
    }
  }
  return hit
}

/**
 * 父→子枝干的三次贝塞尔路径（SVG/Canvas path 数据）。
 * 每个子节点一条独立曲线——「每个分项都是分叉点」。
 */
export function branchPath(parent, child, tension = 0.55) {
  const x1 = parent.x
  const y1 = parent.y + parent.h
  const x2 = child.x
  const y2 = child.y
  const dy = Math.max(V_GAP * tension, 12)
  // 从父节点底部下滑到子节点顶部，带锚点控制的有机曲线
  return `M ${round(x1)} ${round(y1)} C ${round(x1)} ${round(y1 + dy)}, ${round(x2)} ${round(y2 - dy)}, ${round(x2)} ${round(y2)}`
}

/** 解析 path 为画布绘制用的 {moveTo, bezierCurveTo} 命令序列。 */
export function pathCommands(d) {
  const nums = d.match(/-?\d+(\.\d+)?/g).map(Number)
  return { from: [nums[0], nums[1]], c1: [nums[2], nums[3]], c2: [nums[4], nums[5]], to: [nums[6], nums[7]] }
}

/** type → 枝干样式（theme + 继承）。 */
export function styleFor(node, theme = 'tech', inheritedType = null, status = null) {
  const t = THEMES[theme] || THEMES.tech
  const nodeType = node?.type && TYPES.includes(node.type) ? node.type : (inheritedType ?? 'process')
  const base = t.branch[nodeType] ?? t.branch.process
  let color = base
  const statusColor = STATUS_COLOR[status ?? node?.status] ?? null
  if (statusColor) color = statusColor

  // branchStyle：粗细/虚实
  let width = nodeType === 'project' ? 3.5 : nodeType === 'subproject' ? 2.6 : nodeType === 'process' ? 2 : 1.5
  let dash = BRANCH_STYLE_DASH[node?.branchStyle] ?? null
  if (node?.branchStyle === 'custom') { width += 0.6 }

  // done 变淡、blocked/warning 加粗
  if (node?.status === 'done') { color = lighten(base, 0.45); width = Math.max(1, width - 0.5) }
  if (node?.status === 'blocked' || node?.status === 'warning') width += 0.6

  return { color, width, dash, glow: t.glow, nodeFill: t.nodeFill, nodeStroke: t.nodeStroke, label: t.label, dimLabel: t.dimLabel, grid: t.grid, textPrimary: t.textPrimary }
}

/** 16 进制 → rgba 变淡/变亮。 */
export function lighten(hex, amount = 0.3) {
  const m = hex.replace('#', '')
  const r = parseInt(m.slice(0, 2), 16)
  const g = parseInt(m.slice(2, 4), 16)
  const b = parseInt(m.slice(4, 6), 16)
  const mix = (c) => Math.round(c + (255 - c) * amount)
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`
}

function round(n) { return Math.round(n * 100) / 100 }