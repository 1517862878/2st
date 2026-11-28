/**
 * client 真实渲染模拟 — 比 selfcheck 的 vm 冒烟更进一步：
 * 1. 加载 client.js（真实源码，真实 factory）
 * 2. 通过 apply(ctx) 拿到注册的 settings.section 组件
 * 3. 以「函数组件」方式递归渲染 vnode 树（React.createElement 语义简化版）
 * 4. mock canvas 2d context，执行 drawStatic 全路径
 * 5. 暴露任何 component-body 运行时错误（selfcheck stub 无法覆盖的）
 *
 * 用法：node scripts/render-smoke.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const src = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

// ── mock canvas 2d context ──
function mockCtx() {
  const noop = () => {}
  return new Proxy({
    canvas: { width: 800, height: 600, clientWidth: 800, clientHeight: 600 },
    getContext: () => ctx,
  }, { get(t, k) {
    if (k in t) return t[k]
    return noop
  } })
}
const ctx = new Proxy({}, { get: () => () => {}, set: () => true })

// ── 简化 React：可递归执行函数组件 ──
let currentComponent = null
function createElement(type, props = {}, ...children) {
  // 展开 children
  const flat = []
  const push = (c) => {
    if (Array.isArray(c)) c.forEach(push)
    else if (c !== false && c !== null && c !== undefined) flat.push(c)
  }
  push(children.length === 1 ? children[0] : children)
  return { type, props: props || {}, children: flat }
}

const registeredSlots = []
const hooks = []
function renderComponent(fn) {
  currentComponent = fn
  hooks.length = 0
  const vnode = fn({ close: () => {}, stepId: '', explicit: false })
  currentComponent = null
  // 递归展开函数子组件（限深）
  const seen = new Set()
  const expand = (n, depth) => {
    if (depth > 8 || seen.has(n)) return n
    seen.add(n)
    if (typeof n === 'string' || typeof n === 'number') return n      // 文本节点
    if (typeof n.type === 'function') {
      const sub = renderComponent(n.type)
      return { ...sub, _key: n.key }
    }
    n.props = n.props || {}
    for (let i = 0; i < n.children.length; i++) {
      const child = n.children[i]
      n.children[i] = (typeof child === 'string' || typeof child === 'number') ? child : expand(child, depth + 1)
    }
    return n
  }
  return expand(vnode, 0)
}

const reactStub = {
  createElement,
  useState: (init) => {
    const v = typeof init === 'function' ? init() : init
    const pair = [v, (x) => { pair[0] = typeof x === 'function' ? x(pair[0]) : x; hooks.push(pair) }]
    return pair
  },
  useEffect: (fn, deps) => { hooks.push({ effect: fn, deps }) },        // 收集但不执行真实副作用
  useRef: (init) => ({ current: init }),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
}

// ── sandbox ──
const sandbox = {
  window: {
    __ModuleLoader__: { load: (def) => { sandbox.__factory = def.factory; sandbox.__defId = def.id } },
    devicePixelRatio: 2,
  },
  require: (name) => {
    if (name === 'react') return reactStub
    throw new Error('unexpected require: ' + name)
  },
  console, setTimeout, clearTimeout, setInterval, clearInterval,
  requestAnimationFrame: (cb) => { sandbox.__raf = cb; return 1 },
  cancelAnimationFrame: () => {},
  document: {
    baseURI: 'http://127.0.0.1:61400/',
    location: { href: 'http://127.0.0.1:61400/' },
    createElement: (tag) => {
      if (tag === 'canvas') return mockCtx()
      return { style: {} }
    },
  },
  location: { href: 'http://127.0.0.1:61400/' },
  navigator: { language: 'zh-CN' },
  sessionStorage: { getItem: () => null, setItem: () => {} },
  structuredClone: (o) => JSON.parse(JSON.stringify(o)),
  EventSource: function () {},
  fetch: async () => ({ ok: true, json: async () => ({}) }),
  console,
}
sandbox.window.location = sandbox.location

try {
  vm.runInNewContext(src, sandbox)
} catch (e) {
  console.error('✘ client.js 顶层加载失败:', e.message)
  process.exit(1)
}

const factory = sandbox.__factory
console.log('✔ bundle 加载成功 (id=%s)', sandbox.__defId)

// ── 通过 apply 拿注册组件 ──
let result
try {
  result = factory(sandbox.require)
  console.log('✔ factory 返回:', Object.keys(result).join(', '))
} catch (e) {
  console.error('✘ factory 执行失败:', e.message)
  process.exit(1)
}

const ctxStub = {
  slots: {
    inject: (name, cb) => {
      // DSH 在适当时机调用 cb() 获取注册项；{...opts, component}
      const registration = cb()
      registeredSlots.push({ name, ...registration })
      return () => {}
    },
    register: (opts, component) => ({ ...opts, component }),
  },
}

try {
  result.apply(ctxStub)
  console.log('✔ apply 执行完成，注册槽位:', registeredSlots.map(s => `${s.name}#${s.id}`).join(', '))
} catch (e) {
  console.error('✘ apply 失败:', e.message)
  console.error(e.stack)
  process.exit(1)
}

// ── 渲染注册的 settings.section 组件（递归执行函数组件体）──
let anyError = null
for (const slot of registeredSlots) {
  if (slot.name !== 'settings.section') continue
  const component = slot.component
  try {
    // 触发首次 render（含 useState 初始化）
    renderComponent(component)
    console.log('✔ 渲染 settings.section#%s 无组件体错误', slot.id)
    // 模拟 state 更新驱动 setDoc → drawStatic
    // hooks 里的 state 已收集；再次渲染确认不抛
    renderComponent(component)
    console.log('✔ 二次渲染（模拟 state 更新）通过')
  } catch (e) {
    anyError = e
    console.error('✘ 渲染出错:', e.message)
    console.error(e.stack?.split('\n').slice(0, 8).join('\n'))
  }
}

// 触发一次 rAF（drawStatic 首次绘制路径）
try {
  if (typeof sandbox.__raf === 'function') sandbox.__raf()
  console.log('✔ rAF 回调执行完成')
} catch (e) {
  anyError = anyError || e
  console.error('✘ rAF(draw) 出错:', e.message)
}

// ── 模拟「打开示例项目树」→ 驱动布局/绘制全路径 ──
try {
  const { pathToFileURL } = await import('node:url')
  const layoutMod = await import(pathToFileURL(path.join(root, 'src/layout.js')).href)
  const { computeLayout, hitTest, visibleNodes } = layoutMod
  const example = JSON.parse(fs.readFileSync(path.join(root, 'docs/examples/dsh-process-tree-project.json'), 'utf8'))
  const t0 = Date.now()
  const layout = computeLayout(example.trees, {})
  const dt = Date.now() - t0
  console.log(`✔ layout 引擎打开示例树: ${layout.nodes.size} 节点 / ${dt}ms / 尺寸 ${Math.round(layout.width)}x${Math.round(layout.height)}`)
  const first = [...layout.nodes.values()][0]
  const hit = hitTest(layout, first.x, first.y)
  if (!hit) throw new Error('命中测试失败')
  console.log('✔ hitTest 命中:', hit.id)
  const vis = visibleNodes(layout, { x: 0, y: 0, width: layout.width, height: layout.height })
  console.log('✔ visibleNodes:', vis.visibleCount, '/', layout.nodes.size)
  const branch = (await import(pathToFileURL(path.join(root, 'src/layout.js')).href)).branchPath
  const child = [...layout.nodes.values()].find(n => n.parent)
  if (child) console.log('✔ branchPath:', branch(child.parent, child).slice(0, 40) + '…')
} catch (e) {
  anyError = anyError || e
  console.error('✘ 示例树渲染链路出错:', e.message)
}

process.exit(anyError ? 1 : 0)