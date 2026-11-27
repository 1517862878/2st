import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown } from '../markdown.js'

const SAMPLE = `# 项目A
## 分项1
### 进程1
- [x] 任务1
- [ ] 任务2 <!-- pt:id="keep-me" -->

## 分项2
- 任务3

### 进程2
- 任务4
`

test('markdown: 标题层级 → 树结构', () => {
  const { trees } = parseMarkdown(SAMPLE)
  assert.equal(trees.length, 1)
  const root = trees[0]
  assert.equal(root.type, 'project')
  assert.equal(root.label, '项目A')
  assert.equal(root.children.length, 2) // 分项1、分项2
  const sub1 = root.children[0]
  assert.equal(sub1.label, '分项1')
  assert.equal(sub1.type, 'subproject')
  assert.equal(sub1.children.length, 1)
  assert.equal(sub1.children[0].label, '进程1')
  assert.equal(sub1.children[0].type, 'process')
})

test('markdown: 列表项挂最近标题 + 状态解析 + id 注解', () => {
  const { trees } = parseMarkdown(SAMPLE)
  const proc1 = trees[0].children[0].children[0]
  assert.equal(proc1.children.length, 2)
  assert.equal(proc1.children[0].label, '任务1')
  assert.equal(proc1.children[0].status, 'done')
  assert.equal(proc1.children[1].label, '任务2')
  assert.equal(proc1.children[1].status, 'todo')
  assert.equal(proc1.children[1].id, 'keep-me')
  // 分项2 下的任务3 挂在分项2（最近标题）；### 进程2 也挂分项2
  const sub2 = trees[0].children[1]
  assert.equal(sub2.label, '分项2')
  assert.equal(sub2.children.length, 2)
  assert.equal(sub2.children[0].label, '任务3')
  const proc2 = sub2.children[1]
  assert.equal(proc2.label, '进程2')
  assert.equal(proc2.children[0].label, '任务4')
})

test('markdown: 层级跳变产生 warning', () => {
  const { warnings } = parseMarkdown('# A\n### C\n')
  assert.ok(warnings.some((w) => w.includes('层级跳变')))
})

test('markdown: 无标题时自动建根（列表/文本挂根）', () => {
  const { trees, warnings } = parseMarkdown(`- 甲
- 乙
普通文本`)
  assert.equal(trees.length, 1)
  assert.equal(trees[0].type, 'project')
  assert.equal(trees[0].children.length, 3)
  assert.ok(warnings.length > 0)
})

test('markdown: 代码围栏跳过', () => {
  const { trees } = parseMarkdown('# A\n- 真任务\n\n```\n- 假任务\n```\n')
  const root = trees[0]
  assert.equal(root.children.length, 1)
  assert.equal(root.children[0].label, '真任务')
})

test('markdown: 重复列表项合并', () => {
  const { trees, warnings } = parseMarkdown('# A\n- 任务X\n- 任务X\n')
  assert.equal(trees[0].children.length, 1)
  assert.ok(warnings.some((w) => w.includes('重复列表项')))
})

test('markdown: 空文档自动建根 + warning', () => {
  const { trees, warnings } = parseMarkdown('   \n')
  assert.equal(trees.length, 1)
  assert.equal(trees[0].type, 'project')
  assert.equal(trees[0].label, '导入的项目')
  assert.ok(warnings.some((w) => w.includes('空')))
})

test('markdown: 多棵 # 根', () => {
  const { trees } = parseMarkdown('# 甲\n- a\n\n# 乙\n- b\n')
  assert.equal(trees.length, 2)
  assert.equal(trees[0].label, '甲')
  assert.equal(trees[1].label, '乙')
  assert.equal(trees[1].children[0].label, 'b')
})

test('markdown: 标记清理（粗体/行内码）', () => {
  const { trees } = parseMarkdown('# A\n- **粗体** 和 \`代码\`\n')
  assert.equal(trees[0].children[0].label, '粗体 和 代码')
})

test('markdown: [doing]/[blocked]/[warning] 状态', () => {
  const { trees } = parseMarkdown('# A\n- [doing] 进行中\n- [blocked] 受阻\n- [warning] 预警\n')
  const ch = trees[0].children
  assert.equal(ch[0].status, 'doing')
  assert.equal(ch[1].status, 'blocked')
  assert.equal(ch[2].status, 'warning')
})