import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeLayout, branchPath, pathCommands, styleFor, hitTest, visibleNodes,
  TYPES, STATUSES, NODE_W, NODE_H, V_GAP, PAD,
} from '../layout.js'

function sampleTrees() {
  return [{
    id: 'root', type: 'project', label: '项目', children: [
      { id: 'a', type: 'subproject', label: '分项A', children: [
        { id: 'a1', type: 'task', label: '任务1' },
      ] },
      { id: 'b', type: 'process', label: '进程B', children: [] },
    ],
  }]
}

// ── computeLayout ───────────────────────────────────────────────
test('layout: 基本结构与位置', () => {
  const { nodes, width, height } = computeLayout(sampleTrees())
  assert.equal(nodes.size, 4)
  const root = nodes.get('root')
  const a = nodes.get('a')
  const b = nodes.get('b')
  assert.equal(root.depth, 0)
  assert.equal(a.depth, 1)
  assert.equal(b.depth, 1)
  const a1 = nodes.get('a1')
  assert.equal(a1.depth, 2)
  // 子节点在父节点下方
  assert.ok(a.y > root.y)
  assert.ok(b.y > root.y)
  // 叶子在同深度的 y 相同
  assert.equal(a.y, b.y)
  // 宽度为正且 >= 画布
  assert.ok(width > 0 && height > 0)
})

test('layout: 折叠节点不展开子树', () => {
  const view = { a: true } // 折叠 a（a 有子 a1）
  const { nodes } = computeLayout(sampleTrees(), view)
  assert.equal(nodes.has('a1'), false) // a1 被裁剪
  assert.ok(nodes.has('a'))
  assert.ok(nodes.has('b'))
})

test('layout: 空树', () => {
  const { nodes, width, height } = computeLayout([])
  assert.equal(nodes.size, 0)
  assert.ok(width >= PAD * 2)
  assert.ok(height >= PAD * 2)
})

test('layout: 多根树', () => {
  const trees = [
    { id: 't1', type: 'project', label: 'A', children: [] },
    { id: 't2', type: 'project', label: 'B', children: [] },
  ]
  const { nodes } = computeLayout(trees)
  assert.equal(nodes.size, 2)
  assert.ok(nodes.get('t2').x > nodes.get('t1').x)
})

// ── branchPath ──────────────────────────────────────────────────
test('branchPath: 生成三次贝塞尔路径', () => {
  const { nodes } = computeLayout(sampleTrees())
  const root = nodes.get('root')
  const a = nodes.get('a')
  const d = branchPath(root, a)
  assert.match(d, /^M /)
  assert.match(d, / C /)
  const cmds = pathCommands(d)
  assert.equal(cmds.from.length, 2)
  assert.equal(cmds.c1.length, 2)
  assert.equal(cmds.c2.length, 2)
  assert.equal(cmds.to.length, 2)
  // 起点 = 父底部，终点 = 子顶部
  assert.equal(cmds.from[0], root.x)
  assert.equal(cmds.from[1], root.y + root.h)
  assert.equal(cmds.to[0], a.x)
  assert.equal(cmds.to[1], a.y)
})

test('pathCommands: 解析数字', () => {
  const cmds = pathCommands('M 10 20 C 30 40, 50 60, 70 80')
  assert.deepEqual(cmds.from, [10, 20])
  assert.deepEqual(cmds.c1, [30, 40])
  assert.deepEqual(cmds.c2, [50, 60])
  assert.deepEqual(cmds.to, [70, 80])
})

// ── styleFor ────────────────────────────────────────────────────
test('styleFor: type 决定枝干色', () => {
  const p = styleFor({ type: 'project' }, 'tech')
  const t = styleFor({ type: 'task' }, 'tech')
  assert.notEqual(p.color, t.color)
})

test('styleFor: status 覆盖颜色', () => {
  const blocked = styleFor({ type: 'task', status: 'blocked' }, 'tech')
  const done = styleFor({ type: 'task', status: 'done' }, 'tech')
  const normal = styleFor({ type: 'task' }, 'tech')
  assert.equal(blocked.color, '#ff5d5d')
  assert.notEqual(done.color, normal.color)
  // done 变淡（宽度减小）
  assert.ok(done.width < normal.width)
})

test('styleFor: branchStyle 虚线映射', () => {
  const a = styleFor({ type: 'process', branchStyle: 'a' }, 'tech')
  const b = styleFor({ type: 'process', branchStyle: 'b' }, 'tech')
  assert.deepEqual(a.dash, [])
  assert.deepEqual(b.dash, [6, 4])
})

test('styleFor: 未知 type 回退 process', () => {
  const s = styleFor({ type: '???', branchStyle: null }, 'tech')
  assert.equal(s.width, styleFor({ type: 'process' }, 'tech').width)
})

// ── hitTest ─────────────────────────────────────────────────────
test('hitTest: 命中节点矩形', () => {
  const { nodes } = computeLayout(sampleTrees())
  const root = nodes.get('root')
  const hit = hitTest({ nodes }, root.x, root.y)
  assert.equal(hit.id, 'root')
  assert.equal(hit.node.depth, 0)
})

test('hitTest: 未命中任何节点', () => {
  const { nodes } = computeLayout(sampleTrees())
  assert.equal(hitTest({ nodes }, 0, 0), null)
})

test('hitTest: 重叠时最深层优先', () => {
  // 构造父子 y 重叠的极端情况（手工布局）
  const nodes = new Map([
    ['p', { id: 'p', x: 100, y: 100, w: NODE_W, h: NODE_H, depth: 0 }],
    ['c', { id: 'c', x: 100, y: 105, w: NODE_W, h: NODE_H, depth: 1 }],
  ])
  const hit = hitTest({ nodes }, 100, 105)
  assert.equal(hit.id, 'c')
})

// ── M2：线性布局 + byDepth + 视口裁剪 ──────────────────────────────
test('M2: computeLayout 返回 byDepth 与 xSorted 索引', () => {
  const layout = computeLayout(sampleTrees())
  assert.equal(layout.nodes.size, 4)
  assert.ok(layout.byDepth instanceof Map)
  assert.deepEqual(layout.byDepth.get(0), ['root'])
  assert.equal(layout.byDepth.get(1).length, 2)
  assert.deepEqual(layout.byDepth.get(2), ['a1'])
  assert.ok(Array.isArray(layout.xSorted))
  assert.equal(layout.xSorted.length, 4)
  // xSorted 按右界升序
  const rights = layout.xSorted.map((id) => layout.nodes.get(id).x + layout.nodes.get(id).w / 2)
  const sorted = [...rights].sort((a, b) => a - b)
  assert.deepEqual(rights, sorted)
})

test('M2: 大而深的树仍正确（线性化不破坏坐标）', () => {
  // 深链：root -> a -> b -> c，测 byDepth 深度与节点数
  const trees = [{
    id: 'root', type: 'project', label: 'R', children: [
      { id: 'a', type: 'subproject', label: 'A', children: [
        { id: 'b', type: 'process', label: 'B', children: [
          { id: 'c', type: 'task', label: 'C' },
        ] },
      ] },
    ],
  }]
  const layout = computeLayout(trees)
  assert.equal(layout.nodes.size, 4)
  assert.equal(layout.byDepth.get(0)[0], 'root')
  assert.equal(layout.byDepth.get(3)[0], 'c')
  const c = layout.nodes.get('c')
  assert.ok(c.y > layout.nodes.get('b').y)
  assert.ok(layout.nodes.get('a1') === undefined) // 无此节点，防误判
})

test('M2: 折叠后 byDepth/xSorted 一致（子树被裁剪）', () => {
  const layout = computeLayout(sampleTrees(), { a: true })
  assert.equal(layout.nodes.has('a1'), false)
  assert.equal(layout.byDepth.get(2), undefined)
  assert.equal(layout.xSorted.length, 3)
})

test('M2: hitTest 深度桶与线性结果一致（多深嵌套）', () => {
  // 构造 parent 和 child 重叠，byDepth 应命中更深的子
  const layout = computeLayout(sampleTrees())
  // 命中子 a1 的节点中心
  const hit = hitTest(layout, layout.nodes.get('a1').x, layout.nodes.get('a1').y)
  assert.equal(hit.id, 'a1')
  // 命中根
  const hitRoot = hitTest(layout, layout.nodes.get('root').x, layout.nodes.get('root').y)
  assert.equal(hitRoot.id, 'root')
})

test('M2: visibleNodes 只返回视口内节点', () => {
  const layout = computeLayout(sampleTrees())
  const root = layout.nodes.get('root')
  // 视口覆盖整个布局 → 全部可见
  const all = visibleNodes(layout, { x: 0, y: 0, width: layout.width, height: layout.height })
  assert.equal(all.nodes.size, 4)
  assert.equal(all.anyOutside, false)
  // 视口只覆盖 root 一格 → 只它可见（其余在 y 之外）
  const view = { x: root.x - root.w / 2 - 10, y: root.y - root.h / 2 - 10, width: root.w + 20, height: root.h + 20 }
  const one = visibleNodes(layout, view)
  assert.ok(one.nodes.size >= 1)
  assert.equal(one.nodes.has('root'), true)
  assert.equal(one.visibleCount <= 4, true)
})

test('M2: visibleNodes 交叉视口按 xSorted 二分起点', () => {
  const trees = []
  for (let i = 0; i < 20; i++) {
    trees.push({ id: 'n' + i, type: 'project', label: 'N' + i, children: [] })
  }
  const layout = computeLayout(trees)
  // 只给 x 中部一个窗口 → 返回窗口内的节点
  const vx = layout.width / 2
  const view = { x: vx - 100, y: 0, width: 200, height: layout.height }
  const got = visibleNodes(layout, view)
  assert.ok(got.nodes.size >= 1 && got.nodes.size <= 4) // 150 宽节点在 200 窗口内最多 2-3 个
  // 全在外部：视口在布局右侧之外
  const outside = visibleNodes(layout, { x: layout.width + 500, y: 0, width: 50, height: 50 })
  assert.equal(outside.nodes.size, 0)
})

// ── 回归：parent 必须存布局条目（带坐标），branchPath 不得 NaN ──────
test('回归: parent 字段带坐标（枝干不 NaN）', () => {
  const layout = computeLayout(sampleTrees())
  for (const [id, n] of layout.nodes) {
    if (!n.parent) continue
    // parent 必须是带 x/y/w/h 的布局条目（不是原始树节点对象）
    assert.ok(Number.isFinite(n.parent.x), `parent(${n.parent.id ?? '?'}).x 应为有限数`)
    assert.ok(Number.isFinite(n.parent.y))
    assert.ok(n.parent.h > 0)
    assert.equal(n.parent.h, NODE_H)
    const d = branchPath(n.parent, n)
    assert.ok(!d.includes('NaN'), `branchPath(${id}) 不应含 NaN: ${d}`)
    assert.match(d, /^M \d/)
  }
})

test('回归: 深层嵌套 branchPath 全部有效（5 层）', () => {
  const deep = [{
    id: 'r', type: 'project', label: 'R', children: [
      { id: 'a', type: 'subproject', label: 'A', children: [
        { id: 'b', type: 'subproject', label: 'B', children: [
          { id: 'c', type: 'process', label: 'C', children: [
            { id: 'd', type: 'task', label: 'D' },
          ] },
        ] },
      ] },
    ],
  }]
  const layout = computeLayout(deep)
  let edges = 0
  for (const [id, n] of layout.nodes) {
    if (!n.parent) continue
    edges++
    const d = branchPath(n.parent, n)
    assert.ok(!d.includes('NaN'), `${id} 枝干含 NaN`)
    // 终点 = 子节点顶部中心
    const to = d.match(/ (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)$/)
    assert.ok(to)
    assert.ok(Math.abs(parseFloat(to[1]) - n.x) < 1e-6)
    assert.ok(Math.abs(parseFloat(to[2]) - n.y) < 1e-6)
  }
  assert.equal(edges, 4)
})