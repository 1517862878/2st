#!/usr/bin/env node
/**
 * 生成示例项目树的 SVG 预览图（用真实 layout 引擎）。
 * 输出 docs/examples/dsh-process-tree-preview.svg
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const examplePath = path.join(root, 'docs/examples/dsh-process-tree-project.json')
const outPath = path.join(root, 'docs/examples/dsh-process-tree-preview.svg')

const layoutMod = await import(pathToFileURL(path.join(root, 'src/layout.js')).href)
const { computeLayout, branchPath, THEMES } = layoutMod

const example = JSON.parse(fs.readFileSync(examplePath, 'utf8'))
const layout = computeLayout(example.trees, {})

const theme = THEMES.tech
const SCALE = 0.5 // 缩小以便整树适合预览

// SVG 尺寸
const W = Math.ceil(layout.width * SCALE) + 40
const H = Math.ceil(layout.height * SCALE) + 40

const parts = []
parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="background:#0b1220;font-family:system-ui,sans-serif">`)

// 枝干
for (const [id, n] of layout.nodes) {
  if (!n.parent) continue
  const d = branchPath(n.parent, n)
  if (d.includes('NaN')) continue
  const childType = n.node?.type || 'process'
  const color = theme.branch[childType] || theme.branch.process
  const width = childType === 'project' ? 3.5 : childType === 'subproject' ? 2.6 : childType === 'process' ? 2 : 1.5
  // SVG path：把 canvas 坐标乘 SCALE
  const scaled = d.replace(/(-?\d+(?:\.\d+)?)/g, (m) => (Number(m) * SCALE).toFixed(1))
  parts.push(`<path d="${scaled}" fill="none" stroke="${color}" stroke-width="${(width * SCALE).toFixed(2)}" />`)
}

// 节点
const typeIcon = { project: '📁', subproject: '📂', process: '⚙', task: '▸' }
for (const [id, n] of layout.nodes) {
  const x = (n.x - n.w / 2) * SCALE
  const y = (n.y - n.h / 2) * SCALE
  const w = n.w * SCALE
  const h = n.h * SCALE
  const type = n.node?.type || 'process'
  const stroke = theme.branch[type] || theme.branch.process
  const status = n.node?.status
  const statusColor = status === 'done' ? '#33e0b0' : status === 'doing' ? '#ffffff' : status === 'blocked' ? '#ff5d5d' : status === 'warning' ? '#ffd166' : null
  parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#0d1626" stroke="${stroke}" stroke-width="${statusColor ? 2.2 : 1.1}" />`)
  // 状态点
  if (statusColor) {
    const sx = x + 5, sy = y + h / 2
    parts.push(`<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="2" fill="${statusColor}" />`)
  }
  const label = String(n.node?.label || '').slice(0, 16)
  const fontSize = (type === 'project' ? 11 : type === 'subproject' ? 10 : 9) * SCALE * 2
  parts.push(`<text x="${(x + 10).toFixed(1)}" y="${(y + h / 2 + fontSize * 0.32).toFixed(1)}" fill="${status === 'done' ? '#8aa5c8' : '#dcebff'}" font-size="${fontSize.toFixed(1)}">${label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</text>`)
}

parts.push('</svg>')
fs.writeFileSync(outPath, parts.join('\n'), 'utf8')
console.log('已生成:', outPath)
console.log('尺寸:', W + 'x' + H, '| 节点:', layout.nodes.size)