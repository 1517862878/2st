#!/usr/bin/env node
/**
 * dsh-process-tree — M2 性能基准。
 *
 * 生成 5 万节点文档（project → subproject → process → task），测量：
 *   1. computeLayout 全量布局时间（含索引构建）
 *   2. hitTest 深度桶命中（模拟 100 次随机点击）
 *   3. visibleNodes 视口裁剪（模拟 1080p 视口）
 *   4. 内存（进程 RSS 差，粗略）
 *
 * 验收指标（M2 计划）：首帧 <200ms；滚动 ≥60fps（16.7ms/帧内完成布局+裁剪）；
 * 命中 O(1)；内存 <500MB @5万节点。
 * 沙箱限制：本脚本是纯函数基准，不含 spawnSync（selfcheck 的 spawn 已由 --check 替代）。
 */
import { computeLayout, hitTest, visibleNodes } from '../src/layout.js'

const N = 50000

/** 生成 5 万节点：森林 × 10 个 project，每个 100 subproject × 50 线性 process/task。 */
function buildTrees(count = N) {
  const trees = []
  let made = 0
  const mk = (type, label, children = []) => ({ id: `n${made++}`, type, label, children })
  const projectCount = 10
  for (let p = 0; p < projectCount && made < count; p++) {
    const subs = []
    for (let s = 0; s < 100 && made < count; s++) {
      const procs = []
      for (let q = 0; q < 50 && made < count; q++) {
        procs.push(mk('process', `进程 ${p}.${s}.${q}`, [
          mk('task', `任务 ${p}.${s}.${q}.1`),
          mk('task', `任务 ${p}.${s}.${q}.2`),
        ]))
      }
      subs.push(mk('subproject', `分项 ${p}.${s}`, procs))
    }
    trees.push(mk('project', `项目 ${p}`, subs))
  }
  return trees
}

function ms() { return performance.now() }

const trees = buildTrees()
const nodeCount = countNodes(trees)
console.log(`节点数: ${nodeCount}（目标 ${N}）`)

// 1. computeLayout
let t0 = ms()
const layout = computeLayout(trees)
const tLayout = ms() - t0
console.log(`computeLayout: ${tLayout.toFixed(1)} ms  (nodes=${layout.nodes.size}, depth=${layout.byDepth.size}, width=${Math.round(layout.width)}, height=${Math.round(layout.height)})`)

// 2. hitTest（100 次随机命中）
const ids = [...layout.nodes.keys()]
const pick = (arr) => arr[(Math.random() * arr.length) | 0]
t0 = ms()
let hits = 0
for (let i = 0; i < 100; i++) {
  const n = layout.nodes.get(pick(ids))
  const hit = hitTest(layout, n.x, n.y + (Math.random() - 0.5) * 8)
  if (hit) hits++
}
const tHit = (ms() - t0) / 100
console.log(`hitTest 平均: ${(tHit * 1000).toFixed(1)} µs/次（100 次，命中 ${hits}/100）`)

// 3. visibleNodes（1080p 视口）
const viewport = { x: layout.width / 2 - 480, y: 0, width: 960, height: 540 }
t0 = ms()
const vis = visibleNodes(layout, viewport)
const tVis = ms() - t0
console.log(`visibleNodes(960x540): ${tVis.toFixed(2)} ms, 可见 ${vis.visibleCount}/${nodeCount}`)

// 4. 内存（粗略）
const rss = Math.round(process.memoryUsage().rss / 1024 / 1024)
console.log(`RSS: ${rss} MB`)

// 结论
const passLayout = tLayout < 200
const passHit = tHit * 1000 < 1000 // 1ms/次
const passVis = tVis < 8 // 裁剪足够快
const passMem = rss < 500
console.log(`\n验收: 布局<200ms ${passLayout ? '✔' : '✘'} ${tLayout.toFixed(1)}ms | 命中<1ms ${passHit ? '✔' : '✘'} ${(tHit * 1000).toFixed(1)}µs | 裁剪<8ms ${passVis ? '✔' : '✘'} ${tVis.toFixed(2)}ms | 内存<500MB ${passMem ? '✔' : '✘'} ${rss}MB`)
process.exit(passLayout && passHit && passVis && passMem ? 0 : 1)

function countNodes(trees) {
  let n = 0
  const walk = (arr) => { for (const t of arr || []) { n++; walk(t.children) } }
  walk(trees)
  return n
}