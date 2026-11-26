# 项目书（ProjectBook）· dsh-process-tree

把结构文件（JSON）里的「项目 → 分项 → 进程」渲染成**科技风枝干树**的 DeepSeek Harness 插件。支持完整编辑（增删改/拖拽/折叠/撤销）与持久化（原子写 + autosave + 冲突检测），运行在 DSH 设置页面板。

> 状态：**v2.0 已发布**（M1 全量 + 大众化增强：添加/删除/帮助指南、空文档建根引导、首次自动弹出操作指南）。

## 安在 DSH 上

**开发者本机（link 方式，与 `dsh-our-free-model` 同款）**
```bash
git clone https://github.com/1517862878/2st.git "E:\DeepSeek 插件\dsh-process-tree"
```
在 `C:\Users\maodan\.dsh\profiles\desktop\package.json`：
```jsonc
// dependencies
"dsh-process-tree": "link:E:/DeepSeek 插件/dsh-process-tree",
// dsh.profile.bundles
"dsh-process-tree",
```
重启 DSH → 设置页出现「**项目书**」面板。

**普通用户**：到 [GitHub Releases](https://github.com/1517862878/2st/releases) 下载最新源码包（如 `dsh-process-tree-2.0.0.tar.gz`），解压后在 DSH 设置 → **插件** → **添加插件** 选择解压目录；或按下方「保持最新状态」用 git clone 方式。

## 使用

- **开始**：点「新建」建空白项目书；或点「打开…」→ 系统目录选择器选目录 → 点列表里的 `.json` 文件（也可在底部输入框粘贴完整路径回车）
- **添加**：点「添加」——空白文档自动创建「项目」根；有节点时给**选中的节点**加子节点（无选中加为首个根的子节点）
- **编辑**：
  - 双击节点改名（走 Host 命令栈，可撤销）
  - 单击选中 →「删除」按钮软删（进回收站，可撤销）
  - **拖拽**：按住节点拖动，落点实时判定并高亮——**绿色框**=挂为子节点、**蓝色线**=排序到其前/后；松手执行移动（类型矩阵与防环由 Host 权威校验，非法落点不执行）
  - 折叠按钮收起/展开
- **帮助**：「帮助」按钮或首次进入自动弹出**快速上手指南**（分步图文 + JSON 格式示例）
- **撤销/重做**：工具栏按钮，**Host 命令栈是权威**（增/删/改名/移动全部可撤销，上限 100 步）
- **保存**：显式点「保存」才写回**原文件**（原子写 + `.bak`；换行/缩进原样还原）

## 数据文件格式（JSON 主格式）

```jsonc
{
  "formatVersion": 1,               // minor=兼容新增; major=破坏
  "meta": { "title": "上线发布会" },
  "trees": [{
    "id": "root",                   // 导入时生成、此后永不变
    "type": "project",              // project | subproject | process | task
    "label": "上线发布会",
    "status": "doing",              // todo|doing|done|blocked|warning|none
    "progress": 40,                 // 0-100 整数
    "children": [
      { "id": "…", "type": "subproject", "label": "物料准备", "children": [] },
      { "id": "…", "type": "process", "label": "邀请函文案", "children": [
        { "id": "…", "type": "task", "label": "写初稿" }
      ] }
    ]
  }]
}
```

**规则**：
- **每个分项都是分叉点**：`children` 里的每个子节点都从父节点引出一条独立枝干
- **type 层级矩阵（拖拽落点先校验）**：`project→{subproject,process,task}`；`subproject→{subproject,process,task}`；`process→{process,task}`；`task→{}`（叶子）
- 未知字段/字段值：加载时**保留透传**，不丢数据
- 换行/缩进：加载时探测 `CRLF/LF` 与缩进风格，保存时**原样还原**（回写不产生整文件 diff）

## 编辑与持久化

| 能力 | 实现 |
|---|---|
| 增删改/拖拽/折叠 | 节点级 patch 事务 + 命令模式撤销栈（上限 100 步） |
| 删除 | 软删除进回收站（独立于撤销栈），显式清空才物理删除 |
| 保存 | **显式保存**才写主文件（原子写：tmp→fsync→rename→.bak）；5s autosave 只写陪跑 `.autosave.json` |
| 冲突检测 | 多会话=乐观锁 revision（409+最新值）；外部编辑器=mtime+sha256（409）；崩溃=.autosave 恢复 |
| 视图状态 | collapsed/枝干样式/布局只进 session+autosave（`.view.json`），**不污染主文件** |

## Host API（`/api/process-tree/*`）

```
GET  /health                         存活探针
POST /files/open  {path}             → {docId, doc, revision, readOnly}
POST /files/new   {}                 → {docId, doc, revision}
POST /files/pick  {}                 弹系统目录选择框（DSH directoryPicker seam）→ {path|null, cancelled, available}
POST /files/list  {dir}              只读列目录内 *.json → {dir, entries[]}
PUT  /docs/:docId {tree?, expectedRevision}   显式保存（校验+冲突）
POST /docs/:docId/undo {}             撤销（Host 命令栈）→ {ok, doc, undoable, redoable}
POST /docs/:docId/redo {}             重做（Host 命令栈）→ {ok, doc, undoable, redoable}
POST /trees       {tree, index?}      新增顶层根树（空文档建根）→ {ok, result, doc, ...}
POST /nodes       {parentId, index, node}    新增（服务端生成 id）
PATCH /nodes/:id  {patch}            label/status/progress/branchStyle...
DELETE /nodes/:id {soft:true}        软删除
POST /nodes/:id/move {parentId, index}      重挂接/排序
```
错误契约统一 `{error:{code,message,details}}`；`400` 校验(含路径定位)、`404`、`409`(携最新 revision)、`503` webServer 降级只读。

**安全**：trust fence（同源 + 非 loopback 拒绝 + Origin/Referer 匹配，复刻 `dsh-our-free-model` 机制）对每个请求生效；路径后期加黑名单禁写 `.dsh` 与插件目录。

## 架构

```
DSH Web UI (settings.section)
   │  fetch /api/process-tree/*
   ▼
Host 半身 index.js ── src/routes.js（路由+fence）
   ├─ src/schema.js       formatVersion + type 矩阵 + 校验（未知字段透传）
   ├─ src/parse-json.js   JSON 解析 + CRLF/缩进探测还原
   ├─ src/tree-store.js   内存树 + 命令栈(undo/redo) + 回收站 + 事务
   └─ src/persist.js      原子写 + autosave + revision/mtime 冲突 + 写队列
```

## 保持最新状态

`link:` 方式安装意味着 **profile 里没有副本，运行时直接读 `E:\DeepSeek 插件\dsh-process-tree` 目录**——所以只要源码更新到位，插件就是新的：

| 改动 | 生效方式 |
|---|---|
| 源码/数据层（`src/*.js`、`index.js`） | 已生效（Host 半身每次会话实时加载最新文件；改完无需任何操作） |
| 浏览器半身（`client.js`） | **刷新 DSH Web 页面**（或重开会话）后生效 |
| `package.json` / `cordis.patch.yml` 结构变更 | 重启 DSH 生效（bundle 装配在启动时解析） |

**开发时保持最新的标准流程**：
```bash
git pull                        # 拉到最新源码（远端/本机）
node scripts/selfcheck.mjs      # 自检：语法 + 60 项单测 + 入口可导入，全绿即最新可用
# 浏览器半身改动 → 刷新页面；结构改动 → 重启 DSH
```

> 若从别的机器 `git pull` 到同一目录，直接生效；**改完代码记得 commit + push**（改完不推，别的机器拉不到）。

## 测试

```bash
node --test --test-isolation=none src/__tests__/layout.test.js src/__tests__/schema.test.js src/__tests__/routes-trust.test.js src/__tests__/store-persist.test.js   # 单元测试（当前 87 项全绿；勿用目录导入）
npm test                                           # 同上（package.json scripts）
node scripts/selfcheck.mjs                         # 一键自检：语法+测试+入口+发行资源
```

覆盖：schema 校验/层级矩阵/未知字段透传、CRLF 探测还原、命令栈撤销重做、回收站、事务、原子写、冲突检测、文档注册表、trust fence、API 路由（含 files/pick 目录选择、files/list 列 .json）。

## 里程碑

- [x] **M1 骨架+服务层**：槽位验证、数据层、Host API、trust fence
- [x] **M1 Canvas 渲染**：双 canvas 科技风枝干树 + 折叠 + 交互 + 工具栏 + 视图层隔离
- [x] **M1 收尾**：打开文件真实路径（系统目录选择器 → 列 .json → 打开 → 保存回写）+ 路径输入兜底
- [x] **M1 收尾**：拖拽 drop 交互（挂父/排序双语义高亮 + Host 权威校验）+ 撤销/重做对接 Host 命令栈（增/删/改名/移动全可撤）
- [x] **v1.0 发行**：版本 1.0.0、「项目书 / ProjectBook」命名、图标 + 详情图 + locale（zh/en）
- [x] **v2.0 大众化**：添加按钮（空文档建根/选中加子）、内置操作指南浮层（首次自动弹出 + 帮助按钮）、空文档引导、测试 84→87
- [ ] **M2**：5 万节点渲染优化（分层 canvas/增量布局/区间树 hit-test）
- [ ] **M3**：Markdown 单向导入/注解导出、目录扫描、SSE、路径黑名单安全

## License

MIT（见 [LICENSE](LICENSE)）。