import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  checkPath, isBlockedName, normalizeFile, BLOCKED_NAME_EXACT,
} from '../paths.js'

const PLUGIN_DIR = path.resolve('E:\\DeepSeek 插件\\dsh-process-tree')

test('paths: 正常文件放行', () => {
  const r = checkPath('D:/work/project.json', { blockedRoots: [PLUGIN_DIR] })
  assert.equal(r.ok, true)
  assert.equal(r.resolved, path.resolve('D:/work/project.json'))
})

test('paths: 空/非字符串拒绝', () => {
  for (const bad of ['', '   ', null, undefined, 42]) {
    const r = checkPath(bad, {})
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'invalid-path')
  }
})

test('paths: .dsh 段拒绝（读+写都拒）', () => {
  const p = 'C:/Users/maodan/.dsh/profiles/desktop/foo.json'
  assert.equal(checkPath(p, { forbid: 'read' }).reason, 'blocked-segment')
  assert.equal(checkPath(p, { forbid: 'write' }).reason, 'blocked-segment')
})

test('paths: 回收站段拒绝', () => {
  const p = 'C:/$Recycle.Bin/S-1-5-21/foo.json'
  assert.equal(checkPath(p, {}).reason, 'blocked-segment')
})

test('paths: Windows 系统根拒绝', () => {
  assert.equal(checkPath('C:\\Windows\\System32\\x.json', {}).reason, 'blocked-root')
  assert.equal(checkPath('c:\\program files\\app\\x.json', {}).reason, 'blocked-root')
})

test('paths: 插件自身目录拒绝', () => {
  assert.equal(checkPath(path.join(PLUGIN_DIR, 'x.json'), { blockedRoots: [PLUGIN_DIR] }).reason, 'blocked-root')
  assert.equal(checkPath(PLUGIN_DIR, { blockedRoots: [PLUGIN_DIR] }).reason, 'blocked-root')
  // 其它目录不受影响
  assert.equal(checkPath('E:/other/x.json', { blockedRoots: [PLUGIN_DIR] }).ok, true)
})

test('paths: 文件名黑名单（autosave/view/bak/tmp）', () => {
  assert.equal(BLOCKED_NAME_EXACT.includes('.autosave.json'), true)
  assert.equal(BLOCKED_NAME_EXACT.includes('.view.json'), true)
  assert.equal(isBlockedName('D:/x/.autosave.json'), true)
  assert.equal(isBlockedName('D:/x/.view.json'), true)
  assert.equal(isBlockedName('D:/x/data.json.bak'), true)
  assert.equal(isBlockedName('D:/x/.data.json.tmp'), true)
  assert.equal(isBlockedName('D:/x/项目.json'), false)
  assert.equal(checkPath('D:/x/.autosave.json', {}).reason, 'blocked-name')
})

test('paths: 工作根沙箱（写强制在根内；读放开）', () => {
  const root = 'D:/work'
  const inOk = checkPath('D:/work/sub/a.json', { allowedRoot: root })
  assert.equal(inOk.ok, true)
  const outWrite = checkPath('D:/elsewhere/b.json', { allowedRoot: root, forbid: 'write' })
  assert.equal(outWrite.ok, false)
  assert.equal(outWrite.reason, 'outside-sandbox')
  // 读不受沙箱限制
  const outRead = checkPath('D:/elsewhere/b.json', { allowedRoot: root, forbid: 'read' })
  assert.equal(outRead.ok, true)
})

test('paths: 大小写不敏感（Windows 盘符/路径）', () => {
  const r = checkPath('d:/WORK/SUB/A.JSON', { allowedRoot: 'D:/work' })
  assert.equal(r.ok, true)
})

test('paths: normalizeFile 固化相对路径', () => {
  const r = normalizeFile('sub/../a.json')
  assert.equal(r, path.resolve('a.json'))
  assert.equal(normalizeFile(''), null)
  assert.equal(normalizeFile('   '), null)
})