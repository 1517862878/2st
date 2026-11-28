/**
 * client 真实渲染冒烟（强化版）：
 * - 与 render-smoke.mjs 相同结构，但执行 useEffect 体 + 驱动 state 更新
 * - 模拟：首次渲染 → useEffect 触发 demo 加载 → setDoc → 重渲染 → drawStatic/drawAnim
 * - 暴露真实 React 环境下组件体/effect/绘制的任何抛错
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const src = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

// mock canvas
function mockCtx2d() {
  return new Proxy({}, { get: () => () => {}, set: () => true })
}
function mockCanvas() {
  const c = { width: 800, height: 600, clientWidth: 800, clientHeight: 600, style: {} }
  c.getContext = () => mockCtx2d()
  return c
}

// ── 可执行 hooks 的 React stub ──
let hookState = []
let hookIndex = 0
let effects = []
let stateSetters = []

function useState(init) {
  const i = hookIndex++
  if (hookState[i] === undefined) {
    hookState[i] = { value: typeof init === 'function' ? init() : init }
  }
  const setter = (v) => {
    const cur = hookState[i]
    cur.value = typeof v === 'function' ? v(cur.value) : v
  }
  return [hookState[i].value, setter]
}
function useRef(init) { const i = hookIndex++; if (!hookState[i]) hookState[i] = { value: { current: init } }; return hookState[i].value }
function useEffect(fn, deps) { effects.push({ fn, deps }) }  // 收集，由外层手动执行
function useCallback(fn) { return fn }
function useMemo(fn) { return fn() }

const reactStub = { createElement: (type, props = {}, ...children) => ({ type, props: props || {}, children }), useState, useRef, useEffect, useCallback, useMemo }

// collect 组件树里的文本/组件，驱动渲染后检查
const registeredSlots = []
const sandbox = {
  window: {
    __ModuleLoader__: { load: (def) => { sandbox.__factory = def.factory } },
    devicePixelRatio: 2,
  },
  require: (name) => { if (name === 'react') return reactStub; throw new Error('unexpected require ' + name) },
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: (cb) => { sandbox.__raf = cb; return 1 },
  cancelAnimationFrame: () => {},
  document: {
    baseURI: 'http://127.0.0.1:57670/',
    location: { href: 'http://127.0.0.1:57670/' },
    createElement: (tag) => tag === 'canvas' ? mockCanvas() : { style: {} },
    dispatchEvent: () => true,
    addEventListener: () => {},
  },
  AbortController,
  location: { href: 'http://127.0.0.1:57670/' },
  navigator: { language: 'zh-CN' },
  sessionStorage: { getItem: () => null, setItem: () => {} },
  structuredClone: (o) => JSON.parse(JSON.stringify(o)),
  EventSource: function () {},
  fetch: async () => ({ ok: true, json: async () => ({ ok: true, docId: 'demo-1', doc: { formatVersion: 1, meta: {}, trees: [{ id: 'r', type: 'project', label: '根', children: [{ id: 'c', type: 'task', label: '子' }] }] }, revision: 1, readOnly: false, demo: true }) }),
}
sandbox.window.location = sandbox.location

try { vm.runInNewContext(src, sandbox) } catch (e) { console.error('✘ 加载失败:', e.message); process.exit(1) }

const factory = sandbox.__factory
const result = factory(sandbox.require)

const ctxStub = {
  slots: {
    inject: (name, cb) => { const reg = cb(); if (reg && reg.component) registeredSlots.push({ name, ...reg }); return () => {} },
    register: (opts, component) => ({ ...opts, component }),
  },
}
// 真实 ownerProps：DSH 传 close
result.apply(ctxStub)
const slot = registeredSlots.find(s => s.name === 'settings.section')
if (!slot) { console.error('✘ 未注册 settings.section'); process.exit(1) }
console.log('✔ 注册:', slot.name + '#' + slot.id)

const ownerProps = { close: () => { sandbox.__closed = true } }

// 渲染函数：执行组件体，展开子函数组件（限深）
function renderComponent(fn, props) {
  hookIndex = 0
  effects = []
  const vnode = fn(props || {})
  // 展平子组件
  const seen = new Set()
  const expand = (n, depth) => {
    if (typeof n === 'string' || typeof n === 'number') return n
    if (depth > 8 || seen.has(n)) return n
    seen.add(n)
    if (typeof n.type === 'function') {
      hookIndex = 0
      return expand(n.type(n.props || {}), depth + 1)
    }
    n.props = n.props || {}
    for (let i = 0; i < n.children.length; i++) {
      const c = n.children[i]
      if (typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean' || c === null || c === undefined) continue
      n.children[i] = expand(c, depth + 1)
    }
    return n
  }
  return expand(vnode, 0)
}

try {
  const vnode = renderComponent(slot.component, ownerProps)
  console.log('✔ 首次渲染成功（组件体无抛错）')
  // 执行收集的 effects（模拟 React 提交阶段）；setInterval 类副作用跳过
  for (const e of effects) {
    try { e.fn() } catch (err) {
      console.error('✘ useEffect 抛错:', err.message)
      console.error(err.stack?.split('\n').slice(0, 10).join('\n'))
      process.exit(1)
    }
  }
  console.log('✔ useEffect 全部执行成功（含 demo 自动加载）')
  // 微任务让 setDoc 生效后重渲染
  await new Promise(r => setTimeout(r, 50))
  const vnode2 = renderComponent(slot.component, ownerProps)
  console.log('✔ 二次渲染（doc 已设置后）成功')
  // 执行 effects（第二次）
  for (const e of effects) { try { e.fn() } catch (err) { console.error('✘ 二次 effect 抛错:', err.message); process.exit(1) } }
  // 触发 rAF 绘制
  if (typeof sandbox.__raf === 'function') sandbox.__raf()
  console.log('✔ rAF 绘制回调成功')
  console.log('🎉 完整渲染冒烟通过')
  process.exit(0)
} catch (err) {
  console.error('✘ 渲染失败:', err.message)
  console.error(err.stack?.split('\n').slice(0, 12).join('\n'))
  process.exit(1)
}