#!/usr/bin/env node
/**
 * dsh-process-tree — 自检脚本。
 *
 * 用法：node scripts/selfcheck.mjs
 * 逐项检查：语法、单元测试、入口可导入、版本号，全部通过退出 0，否则退出 1。
 * 用于「每次使用插件前确认是最新可用状态」（配合 link: 安装，源码即运行时）。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const node = process.execPath
const red = (s) => `\x1b[31m${s}\x1b[0m`
const green = (s) => `\x1b[32m${s}\x1b[0m`
let failed = 0

function run(label, cmd, args) {
  try {
    execFileSync(cmd, args, { cwd: root, stdio: 'pipe', encoding: 'utf8' })
    console.log(green(`✔ ${label}`))
  } catch (e) {
    failed++
    console.error(red(`✘ ${label}`))
    console.error(e.stdout || e.stderr || e.message)
  }
}

function check(label, fn) {
  try {
    fn()
    console.log(green(`✔ ${label}`))
  } catch (e) {
    failed++
    console.error(red(`✘ ${label}: ${e.message}`))
  }
}

console.log(`dsh-process-tree selfcheck (${node})`)

// 1. 语法
run('语法: index.js', node, ['--check', path.join(root, 'index.js')])
for (const f of fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js'))) {
  run(`语法: src/${f}`, node, ['--check', path.join(root, 'src', f)])
}

// 2. 单元测试（文件列表，避免目录导入问题）
const tests = fs.readdirSync(path.join(root, 'src', '__tests__'))
  .filter((f) => f.endsWith('.test.js'))
  .map((f) => path.join(root, 'src', '__tests__', f))
run('单元测试', node, ['--test', '--test-isolation=none', ...tests])

// 3. 入口可导入
check('导入 index.js', async () => {
  const mod = await import(pathToFileURL(path.join(root, 'index.js')).href)
  if (mod.name !== 'process-tree') throw new Error(`name 应为 process-tree，实际 ${mod.name}`)
  if (!Array.isArray(mod.inject)) throw new Error('inject 应为数组')
})

// 3b. client.js 可加载（vm 隔离模拟浏览器，校验内联渲染引擎不抛错）
check('client.js 可加载（vm 冒烟）', () => {
  const src = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
  const sandbox = {
    window: { __ModuleLoader__: { load: (def) => { sandbox.__factory = def.factory } } },
    require: (name) => {
      if (name === 'react') return { createElement: () => {}, useState: () => [null, () => {}], useEffect: () => {}, useRef: () => ({}), useCallback: (f) => f, useMemo: (f) => f() }
      throw new Error('unexpected require: ' + name)
    },
    console, setTimeout, clearTimeout, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    document: { baseURI: 'http://127.0.0.1:1/app' }, location: { href: 'http://127.0.0.1:1/app' },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
  }
  vm.runInNewContext(src, sandbox)
  const factory = sandbox.__factory
  const result = factory(sandbox.require)
  if (typeof result.apply !== 'function') throw new Error('client factory 未返回 apply')
  if (!Array.isArray(result.inject) || !result.inject.includes('slots')) throw new Error('client inject 缺 slots')
})

// 4. package.json 完整性
check('package.json 存在且可解析', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (!pkg.name || !pkg.exports?.['./client']) throw new Error('缺少 name 或 exports[./client]')
  console.log(green(`   version ${pkg.version}`))
})

// 5. 发行资源（v1.0 起）：图标 / locale / 详情图 / DETAIL 文档
check('发行资源完整', () => {
  const files = [
    'icon.svg',
    'locale/zh.json',
    'locale/en.json',
    'docs/preview.svg',
    'docs/DETAIL.zh.md',
    'docs/DETAIL.en.md',
  ]
  for (const f of files) {
    const p = path.join(root, f)
    if (!fs.existsSync(p)) throw new Error(`缺少发行资源: ${f}`)
    const stat = fs.statSync(p)
    if (stat.size <= 0) throw new Error(`发行资源为空: ${f}`)
  }
  // icon.svg 必须是自包含 SVG（无 <script>/<foreignObject>/<text>，viewBox 存在）
  const icon = fs.readFileSync(path.join(root, 'icon.svg'), 'utf8')
  for (const forbid of ['<script', 'foreignObject', 'onload=', '<text', '<image']) {
    if (icon.includes(forbid)) throw new Error(`icon.svg 含不允许元素: ${forbid}`)
  }
  if (!/viewBox="0 0 36 36"/.test(icon)) throw new Error('icon.svg 必须 viewBox="0 0 36 36"')
  // preview.svg 关键尺寸 + 无禁止元素
  const preview = fs.readFileSync(path.join(root, 'docs/preview.svg'), 'utf8')
  if (!/viewBox="0 0 640 300"/.test(preview)) throw new Error('preview.svg 必须 viewBox="0 0 640 300"')
  for (const forbid of ['<script', 'foreignObject', '<text', '<image']) {
    if (preview.includes(forbid)) throw new Error(`preview.svg 含不允许元素: ${forbid}`)
  }
  // locale meta 必需字段
  for (const lc of ['zh', 'en']) {
    const meta = JSON.parse(fs.readFileSync(path.join(root, 'locale', lc + '.json'), 'utf8')).meta
    if (!meta.title || !meta.description) throw new Error(`locale/${lc}.json 缺少 meta.title/description`)
    if (!meta.detail || !fs.existsSync(path.join(root, meta.detail))) throw new Error(`locale/${lc}.json 的 meta.detail 指向不存在文件`)
  }
  console.log(green('   icon/locale/docs 齐备（zh+en，SVG 自包含）'))
})

if (failed > 0) {
  console.error(red(`\n✘ selfcheck FAILED: ${failed} 项未通过`))
  process.exit(1)
}
console.log(green('\n✔ selfcheck PASSED — 插件为最新可用状态'))