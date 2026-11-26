import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeLayout, branchPath, pathCommands, styleFor, hitTest,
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