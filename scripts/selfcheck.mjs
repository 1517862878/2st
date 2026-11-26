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

// 4. package.json 完整性
check('package.json 存在且可解析', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (!pkg.name || !pkg.exports?.['./client']) throw new Error('缺少 name 或 exports[./client]')
  console.log(green(`   version ${pkg.version}`))
})

if (failed > 0) {
  console.error(red(`\n✘ selfcheck FAILED: ${failed} 项未通过`))
  process.exit(1)
}
console.log(green('\n✔ selfcheck PASSED — 插件为最新可用状态'))