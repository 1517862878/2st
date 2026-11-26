import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  FORMAT_VERSION, isDocumentShape, newDocument, validateNode, validateDocument,
  TYPE_MATRIX, TYPES, STATUSES, BRANCH_STYLES, makeId, ValidationError,
} from '../schema.js'
import { parseJson, serializeJson, detectFormat, errorLineOf, NEWLINE_CRLF, NEWLINE_LF } from '../parse-json.js'

// ── schema：文档结构 ──────────────────────────────────────────────
test('isDocumentShape / newDocument', () => {
  assert.ok(isDocumentShape(newDocument()))
  assert.ok(!isDocumentShape(null))
  assert.ok(!isDocumentShape([]))
  assert.ok(!isDocumentShape({ meta: {}, trees: 'x' }))
  const d = newDocument({ title: 'T' })
  assert.equal(d.formatVersion, FORMAT_VERSION)
  assert.equal(d.meta.title, 'T')
  assert.ok(Array.isArray(d.trees) && d.trees.length === 0)
})

// ── 层级矩阵 ─────────────────────────────────────────────────────
test('TYPE_MATRIX 结构与叶子语义', () => {
  assert.deepEqual(TYPE_MATRIX.task, [])
  assert.ok(TYPE_MATRIX.project.includes('subproject'))
  assert.ok(!TYPE_MATRIX.project.includes('project'))
  assert.ok(!TYPE_MATRIX.process.includes('project'))
  assert.ok(!TYPE_MATRIX.subproject.includes('project'))
})

test('validateDocument: 越级挂载报错', () => {
  const tree = { id: 'a', type: 'project', label: 'P', children: [{ id: 'b', type: 'project', label: 'B' }] }
  const doc = newDocument({ title: 'T' })
  doc.trees = [tree]
  const r = validateDocument(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => e.message.includes('不能挂在')))
})

test('validateDocument: 合法树通过 + 未知字段保留透传', () => {
  const tree = {
    id: 'a', type: 'project', label: 'P',
    children: [
      { id: 'b', type: 'subproject', label: 'S', futureField: { nested: 1 } },
      { id: 'c', type: 'process', label: 'Q', status: 'doing', progress: 42 },
    ],
  }
  const doc = newDocument()
  doc.trees = [tree]
  const r = validateDocument(doc)
  assert.equal(r.ok, true, JSON.stringify(r.errors))
  // 未知字段仍在（透传）
  assert.equal(doc.trees[0].children[0].futureField.nested, 1)
})

test('validateDocument: task 叶子不能有 children 里的任何子类型（子数组存在即按矩阵报错）', () => {
  const doc = newDocument()
  doc.trees = [{ id: 'a', type: 'task', label: 'leaf', children: [{ id: 'b', type: 'task', label: 'x' }] }]
  const r = validateDocument(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => e.message.includes('不能挂在')))
})

test('validateDocument: 重复 id 报错', () => {
  const doc = newDocument()
  doc.trees = [{ id: 'dup', type: 'project', label: 'A' }]
  doc.trees[0].children = [{ id: 'dup', type: 'task', label: 'B' }]
  const r = validateDocument(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => e.message.includes('重复 id')))
})

test('validateDocument: 循环引用报错', () => {
  const doc = newDocument()
  const a = { id: 'a', type: 'project', label: 'A' }
  const b = { id: 'b', type: 'process', label: 'B', children: [] }
  a.children = [b]
  b.children.push(a) // 环
  doc.trees = [a]
  const r = validateDocument(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => e.message.includes('循环引用')))
})

// ── validateNode 字段 ────────────────────────────────────────────
test('validateNode: label 超长/换行/坏 status/progress/枚举', () => {
  assert.ok(validateNode({ id: 'a', type: 'task', label: 'ok' }).length === 0)
  assert.ok(validateNode({ id: 'a', type: 'task', label: 'x'.repeat(201) }).some(m => m.includes('200')))
  assert.ok(validateNode({ id: 'a', type: 'task', label: 'a\nb' }).some(m => m.includes('换行')))
  assert.ok(validateNode({ id: 'a', type: 'task', label: 'x', status: 'nope' }).some(m => m.includes('status')))
  assert.ok(validateNode({ id: 'a', type: 'task', label: 'x', progress: 101 }).some(m => m.includes('progress')))
  assert.ok(validateNode({ id: 'a', type: 'task', label: 'x', progress: 1.5 }).some(m => m.includes('progress')))
  assert.ok(validateNode({ id: 'a', type: 'nope', label: 'x' }).some(m => m.includes('type')))
})

test('validateNode: 合法枚举通过', () => {
  for (const s of STATUSES) {
    assert.ok(validateNode({ id: 'a', type: 'task', label: 'x', status: s }).length === 0)
  }
  for (const b of BRANCH_STYLES) {
    assert.ok(validateNode({ id: 'a', type: 'task', label: 'x', branchStyle: b }).length === 0)
  }
})

test('makeId 唯一性', () => {
  const s = new Set(Array.from({ length: 100 }, makeId))
  assert.equal(s.size, 100)
})

test('ValidationError', () => {
  const e = new ValidationError([{ path: 'a', message: 'x' }])
  assert.ok(e instanceof Error)
  assert.equal(e.name, 'ValidationError')
})

// ── parse-json：格式探测 ─────────────────────────────────────────
test('detectFormat: LF + 2 空格', () => {
  const fmt = detectFormat('{\n  "a": 1\n}')
  assert.equal(fmt.newline, NEWLINE_LF)
  assert.equal(fmt.indent, '  ')
})

test('detectFormat: CRLF + tab', () => {
  const fmt = detectFormat('{\r\n\t"a": 1\r\n}')
  assert.equal(fmt.newline, NEWLINE_CRLF)
  assert.equal(fmt.indent, '\t')
})

test('detectFormat: CRLF + 4 空格', () => {
  const fmt = detectFormat('{\r\n    "a": 1,\r\n    "b": 2\r\n}')
  assert.equal(fmt.newline, NEWLINE_CRLF)
  assert.equal(fmt.indent, '    ')
})

// ── serializeJson：CRLF 还原（M1 验收：写回不产生整文件 diff）──
test('serializeJson 还原 CRLF', () => {
  const doc = { a: 1 }
  const out = serializeJson(doc, { newline: NEWLINE_CRLF, indent: '  ' })
  assert.ok(out.includes('\r\n'))
  assert.ok(!out.includes('\n') || out.includes('\r\n'))
})

test('parseJson: 坏 JSON 报行号', () => {
  const text = '{\n  "a": 1,\n  "b": }' // 第 3 行坏
  try {
    parseJson(text)
    assert.fail('should throw')
  } catch (err) {
    assert.ok(String(err.message).includes('第 3 行'), err.message)
    assert.equal(err.line, 3)
  }
})

test('parseJson: 空文件抛错', () => {
  assert.throws(() => parseJson('   '), /为空/)
  assert.throws(() => parseJson(''), /为空/)
})

test('parseJson: 往返（LF + 2 空格）', () => {
  const { doc, format } = parseJson('{\n  "formatVersion": 1,\n  "meta": {},\n  "trees": []\n}')
  assert.equal(doc.formatVersion, 1)
  assert.equal(format.newline, NEWLINE_LF)
  const again = serializeJson(doc, format)
  assert.equal(JSON.parse(again).meta.title, undefined)
})

test('errorLineOf', () => {
  const text = '{\n "x"\n}'
  const err = new Error('Unexpected token, position 5')
  assert.equal(errorLineOf(text, err), 2)
  assert.equal(errorLineOf(text, new Error('no pos')), null)
})