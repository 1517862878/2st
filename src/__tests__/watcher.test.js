import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FileWatcher } from '../watcher.js'

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

test('watcher: 文件写入触发 onChange（防抖合并）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-watch-'))
  const file = path.join(dir, 'a.json')
  fs.writeFileSync(file, '{}', 'utf8')
  const events = []
  const w = new FileWatcher({ onChange: (e) => events.push(e), debounceMs: 30 })
  w.watch(file)
  // 连续写两次触发一次
  fs.writeFileSync(file, '{"a":1}', 'utf8')
  await sleep(10)
  fs.writeFileSync(file, '{"a":2}', 'utf8')
  await sleep(150)
  assert.equal(events.length, 1)
  assert.equal(events[0].path, file)
  w.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('watcher: watch 幂等（重复 watch 只注册一次）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-watch2-'))
  const file = path.join(dir, 'x.json')
  fs.writeFileSync(file, '{}', 'utf8')
  const w = new FileWatcher({ debounceMs: 20 })
  assert.equal(w.watch(file), true)
  assert.equal(w.watch(file), false)
  assert.equal(w._watchers.size, 1)
  w.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('watcher: unwatch 后不再触发', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-watch3-'))
  const file = path.join(dir, 'y.json')
  fs.writeFileSync(file, '{}', 'utf8')
  let called = 0
  const w = new FileWatcher({ onChange: () => called++, debounceMs: 20 })
  w.watch(file)
  w.unwatch(file)
  fs.writeFileSync(file, '{"b":1}', 'utf8')
  await sleep(120)
  assert.equal(called, 0)
  w.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('watcher: 不存在的路径 watch 返回 false（不抛）', () => {
  const w = new FileWatcher({})
  assert.equal(w.watch('Z:/definitely/not/exists.json'), false)
  w.close()
})

test('watcher: close 后不再触发且可重复调用', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-watch4-'))
  const file = path.join(dir, 'z.json')
  fs.writeFileSync(file, '{}', 'utf8')
  let called = 0
  const w = new FileWatcher({ onChange: () => called++, debounceMs: 20 })
  w.watch(file)
  w.close()
  w.close() // 幂等
  fs.writeFileSync(file, '{"c":1}', 'utf8')
  await sleep(120)
  assert.equal(called, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})