/**
 * dsh-process-tree — browser half (M1 渲染版)。
 *
 * 注册到 `settings.section`（现役插件验证过的机制），渲染科技风枝干树：
 * - 双 canvas：静态层（枝干/节点/文字）+ 动画层（折叠/脉动/选中框），dirty 标志
 * - 工具栏：打开/新建/保存/撤销/重做/缩放/布局/主题
 * - 交互：hover / 拖拽(挂父或排序兄弟) / 双击编辑 / 折叠
 * - 数据：`document.baseURI` 相对拼 fetch('/api/process-tree/*')，Host 半身读写
 * - 依赖：只用 DSH Web UI 已提供的 react；不 require 任何 @deepseek-ai 客户端包
 *
 * 渲染引擎（computeLayout/branchPath/styleFor/hitTest）与 Node 侧 src/layout.js 同构，
 * 这里内联实现供画布即时使用。
 */
window.__ModuleLoader__.load({
  id: 'dsh-process-tree',
  factory(require) {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState, useCallback, useMemo } = React

    // ── 内置示例项目树（本项目开发树）──
    // 面板打开无文档时自动载入，刷新页面即可看到画面（不依赖 Host 端点/重启）。
    const DEMO_TREES = [{"id":"root-projectbook-dev","type":"project","label":"项目书 dsh-process-tree · 开发项目树","status":"done","children":[{"id":"mod-data","type":"subproject","label":"数据层（src/data）","status":"done","children":[{"id":"d1-schema","type":"process","label":"schema 文档模型","status":"done","children":[{"id":"d1a","type":"task","label":"formatVersion 版本分派","status":"done"},{"id":"d1b","type":"task","label":"type 父→子层级矩阵","status":"done"},{"id":"d1c","type":"task","label":"未知字段透传","status":"done"}]},{"id":"d2-parse","type":"process","label":"JSON 解析与格式保真","status":"done","children":[{"id":"d2a","type":"task","label":"CRLF/LF 探测","status":"done"},{"id":"d2b","type":"task","label":"缩进风格探测还原","status":"done"},{"id":"d2c","type":"task","label":"写回不产生整文件 diff","status":"done"}]},{"id":"d3-store","type":"process","label":"tree-store 内存树","status":"done","children":[{"id":"d3a","type":"task","label":"命令栈 undo/redo（上限 100）","status":"done"},{"id":"d3b","type":"task","label":"回收站（独立于撤销栈）","status":"done"},{"id":"d3c","type":"task","label":"事务标志（autosave 暂停）","status":"done"},{"id":"d3d","type":"task","label":"防环 / 层级矩阵校验","status":"done"}]},{"id":"d4-persist","type":"process","label":"persist 持久化","status":"done","children":[{"id":"d4a","type":"task","label":"原子写 tmp→fsync→rename→.bak","status":"done"},{"id":"d4b","type":"task","label":"autosave 陪跑文件","status":"done"},{"id":"d4c","type":"task","label":"revision + mtime/sha256 双冲突检测","status":"done"},{"id":"d4d","type":"task","label":"写队列 + 文档注册表防双开","status":"done"}]}]},{"id":"mod-service","type":"subproject","label":"服务层（Host 半身）","status":"done","children":[{"id":"s1-trust","type":"process","label":"trust 信任围栏","status":"done","children":[{"id":"s1a","type":"task","label":"connection 准入（admit/requestRejection）","status":"done"},{"id":"s1b","type":"task","label":"结构回退（loopback + Origin/Referer 匹配）","status":"done"}]},{"id":"s2-routes","type":"process","label":"routes API 路由","status":"done","children":[{"id":"s2a","type":"task","label":"文档 CRUD / open / save / undo / redo","status":"done"},{"id":"s2b","type":"task","label":"文件打开流程（pick/list/open）","status":"done"},{"id":"s2c","type":"task","label":"统一错误契约 {error:{code,message,details}}","status":"done"},{"id":"s2d","type":"task","label":"SSE /events + external-check 轮询","status":"done"}]},{"id":"s3-paths","type":"process","label":"路径安全（M3-P0）","status":"done","children":[{"id":"s3a","type":"task","label":"段/根/文件名黑名单","status":"done"},{"id":"s3b","type":"task","label":"工作根沙箱（写强制、读放开）","status":"done"}]}]},{"id":"mod-render","type":"subproject","label":"渲染层（layout 引擎）","status":"done","children":[{"id":"r1-layout","type":"process","label":"布局引擎","status":"done","children":[{"id":"r1a","type":"task","label":"线性化 O(N)（memo 宽度 + 单趟前序）","status":"done"},{"id":"r1b","type":"task","label":"三次贝塞尔枝干 + 双主题","status":"done"},{"id":"r1c","type":"task","label":"折叠裁剪","status":"done"}]},{"id":"r2-hit","type":"process","label":"命中与裁剪","status":"done","children":[{"id":"r2a","type":"task","label":"深度桶二分命中（7µs @5万节点）","status":"done"},{"id":"r2b","type":"task","label":"visibleNodes 视口裁剪 + xSorted 二分","status":"done"}]},{"id":"r3-bench","type":"process","label":"基准验收（bench-m2.mjs）","status":"done","children":[{"id":"r3a","type":"task","label":"布局 90ms（<200ms）","status":"done"},{"id":"r3b","type":"task","label":"内存 99MB（<500MB）","status":"done"}]}]},{"id":"mod-client","type":"subproject","label":"浏览器面板（client 半身）","status":"done","children":[{"id":"c1-canvas","type":"process","label":"渲染与绘制","status":"done","children":[{"id":"c1a","type":"task","label":"双 canvas（静态 + 动画层）","status":"done"},{"id":"c1b","type":"task","label":"label 离屏纹理缓存","status":"done"},{"id":"c1c","type":"task","label":"anim 空帧跳过","status":"done"}]},{"id":"c2-interact","type":"process","label":"交互","status":"done","children":[{"id":"c2a","type":"task","label":"单击选中 / 双击改名","status":"done"},{"id":"c2b","type":"task","label":"拖拽挂父/排序 + 幽灵 + Host 权威校验","status":"done"},{"id":"c2c","type":"task","label":"折叠 / 滚轮平移 / Ctrl+滚轮缩放","status":"done"}]},{"id":"c3-features","type":"process","label":"M3 面板功能","status":"done","children":[{"id":"c3a","type":"task","label":"导入 MD / 扫描目录浮层","status":"done"},{"id":"c3b","type":"task","label":"SSE EventSource + 轮询兜底","status":"done"},{"id":"c3c","type":"task","label":"多语言 zh/en（I18N 字典）","status":"done"}]},{"id":"c4-ux","type":"process","label":"指引与引导","status":"doing","children":[{"id":"c4a","type":"task","label":"首次进入自动弹操作指南","status":"done"},{"id":"c4b","type":"task","label":"真机验证拖拽手感与滚动流畅度","status":"todo"}]}]},{"id":"mod-release","type":"subproject","label":"发布与市场","status":"done","children":[{"id":"v1-versions","type":"process","label":"版本历史","status":"done","children":[{"id":"v1a","type":"task","label":"v1.0 命名 + 发行元数据","status":"done"},{"id":"v1b","type":"task","label":"v2.0 大众化增强","status":"done"},{"id":"v1c","type":"task","label":"v2.5 M2 性能 + M3 发布级","status":"done"}]},{"id":"v2-releases","type":"process","label":"GitHub Releases","status":"done","children":[{"id":"v2a","type":"task","label":"v2.0.0 Release（源码包 tarball）","status":"done"},{"id":"v2b","type":"task","label":"v2.5.0 Release（72KB 源码包）","status":"done"}]},{"id":"v3-market","type":"process","label":"插件市场索引","status":"done","children":[{"id":"v3a","type":"task","label":"market.json 格式 1 + 官方校验","status":"done"},{"id":"v3b","type":"task","label":"索引 URL 上线（HTTP 200）","status":"done"},{"id":"v3c","type":"task","label":"Discover 安装演练","status":"todo"}]}]}]}]

    // ── 渲染常量（与 src/layout.js 对齐）──────────────────────────
    const NODE_W = 150, NODE_H = 32, V_GAP = 64, H_GAP = 14, PAD = 48
    const THEMES = {
      tech: {
        branch: { project: '#4da3ff', subproject: '#33e0b0', process: '#b07bff', task: '#67e8f9' },
        nodeStroke: '#2c4a6e', label: '#dcebff', dimLabel: '#7a93b8',
        glow: '#4da3ff', textPrimary: '#dcebff', bg: '#0b1220',
      },
      neon: {
        branch: { project: '#ff9e4d', subproject: '#ff4d6d', process: '#ffd166', task: '#c77dff' },
        nodeStroke: '#7a4568', label: '#ffe8f0', dimLabel: '#b08ba0',
        glow: '#ff4d6d', textPrimary: '#ffe8f0', bg: '#1c0c1a',
      },
    }
    const STATUS_COLOR = { doing: '#ffffff', blocked: '#ff5d5d', warning: '#ffd166' }
    const DASH = { a: [], b: [6, 4], c: [2, 5], d: [12, 6] }

    // ── 纯函数渲染引擎（同构 src/layout.js）──────────────────────
    function measure(node, viewCollapsed, memoW) {
      if (!node || typeof node !== 'object') return 1
      if (memoW.has(node.id)) return memoW.get(node.id)
      const children = Array.isArray(node.children) ? node.children : []
      let w
      if (!children.length || viewCollapsed[node.id]) w = 1
      else {
        w = 0
        for (const c of children) w += measure(c, viewCollapsed, memoW)
      }
      memoW.set(node.id, w)
      return w
    }

    // 单趟 O(N) 布局：宽度 memo 化 + 前序定位 + 深度桶/二分索引
    function computeLayout(trees, view) {
      const nodes = new Map()
      const byDepth = new Map()
      const memoW = new Map()
      const collapsed = view || {}
      let maxDepth = 0, totalWidth = 0
      // parent 存父节点【布局条目】（带坐标），非原始树节点——branchPath/绘制依赖 parent.x/y/h
      function place(node, x0, x1, depth, parentEntry) {
        const w = Math.max(measure(node, collapsed, memoW), 1)
        const x = x0 + (x1 - x0) / 2
        const y = PAD + depth * (NODE_H + V_GAP)
        const entry = { x, y, w: NODE_W, h: NODE_H, depth, node, parent: parentEntry }
        nodes.set(node.id, entry)
        let bucket = byDepth.get(depth)
        if (!bucket) byDepth.set(depth, (bucket = []))
        bucket.push(node.id)
        if (depth > maxDepth) maxDepth = depth
        const children = Array.isArray(node.children) ? node.children : []
        if (children.length && !collapsed[node.id]) {
          const step = (x1 - x0) / w
          let cx = x0
          for (const child of children) {
            const cw = Math.max(measure(child, collapsed, memoW), 1)
            const chX0 = cx; cx += cw * step
            place(child, chX0, cx, depth + 1, entry)
          }
        }
      }
      const roots = Array.isArray(trees) ? trees : []
      if (roots.length) {
        totalWidth = roots.reduce((s, t) => s + measure(t, collapsed, memoW), 0)
        let cursor = 0
        for (const tree of roots) {
          const tw = measure(tree, collapsed, memoW)
          const x0 = PAD + cursor * (NODE_W + H_GAP)
          cursor += tw + H_GAP / NODE_W
          place(tree, x0, x0 + tw * NODE_W, 0, null)
        }
      }
      const width = Math.max(PAD * 2, totalWidth * NODE_W + (roots.length - 1) * H_GAP + PAD * 2)
      const height = PAD * 2 + (maxDepth + 1) * NODE_H + maxDepth * V_GAP

      const xSorted = [...nodes.entries()]
        .map(([id, n]) => [id, n.x + n.w / 2])
        .sort((a, b) => a[1] - b[1])
        .map(([id]) => id)

      const byDepthSorted = new Map()
      for (const [d, ids] of byDepth) {
        byDepthSorted.set(d, ids.slice().sort((a, b) => nodes.get(a).x - nodes.get(b).x))
      }
      return { nodes, byDepth, byDepthSorted, xSorted, width, height }
    }

    // 视口裁剪：只枚举世界坐标视口内（含外扩）的节点；二分起点 O(logN + k)
    function visibleNodes(layout, viewport, pad) {
      const out = new Map()
      const vx0 = viewport.x - pad, vy0 = viewport.y - pad
      const vx1 = viewport.x + viewport.width + pad, vy1 = viewport.y + viewport.height + pad
      const ids = layout.xSorted
      const nodes = layout.nodes
      const half = NODE_W / 2
      let lo = 0, hi = ids.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        const n = nodes.get(ids[mid])
        if (n.x + half < vx0) lo = mid + 1
        else hi = mid
      }
      let visibleCount = 0
      for (let i = lo; i < ids.length; i++) {
        const id = ids[i]
        const n = nodes.get(id)
        if (n.x - half > vx1) break
        if (n.y + n.h / 2 < vy0 || n.y - n.h / 2 > vy1) continue
        out.set(id, n)
        visibleCount++
      }
      return { nodes: out, visibleCount }
    }

    function styleFor(node, theme, status) {
      const t = THEMES[theme] || THEMES.tech
      const nodeType = node?.type || 'process'
      let color = t.branch[nodeType] || t.branch.process
      const sc = STATUS_COLOR[status ?? node?.status]
      if (sc) color = sc
      let width = nodeType === 'project' ? 3.5 : nodeType === 'subproject' ? 2.6 : nodeType === 'process' ? 2 : 1.5
      if (node?.status === 'done') { color = lighten(color, 0.45); width = Math.max(1, width - 0.5) }
      if (node?.status === 'blocked' || node?.status === 'warning') width += 0.6
      return { color, width, dash: DASH[node?.branchStyle] || [], t }
    }

    function lighten(hex, amount) {
      const m = hex.replace('#', '')
      const mix = (c) => Math.round(c + (255 - c) * amount)
      return `rgb(${mix(parseInt(m.slice(0, 2), 16))}, ${mix(parseInt(m.slice(2, 4), 16))}, ${mix(parseInt(m.slice(4, 6), 16))})`
    }

    // 深度桶 + 二分命中（同层 x 区间互不重叠、y 相同 → O(log 桶宽)）
    function hitTest(layout, px, py, pad) {
      const sorted = layout?.byDepthSorted
      if (sorted && sorted.size) {
        const depths = [...sorted.keys()].sort((a, b) => b - a)
        const nodes = layout.nodes
        for (const d of depths) {
          const bucket = sorted.get(d)
          let lo = 0, hi = bucket.length
          while (lo < hi) {
            const mid = (lo + hi) >> 1
            const n = nodes.get(bucket[mid])
            if (n.x + n.w / 2 < px - pad) lo = mid + 1
            else hi = mid
          }
          for (let i = lo; i < bucket.length; i++) {
            const n = nodes.get(bucket[i])
            if (n.x - n.w / 2 > px + pad) break
            if (py >= n.y - n.h / 2 - pad && py <= n.y + n.h / 2 + pad) {
              return { id: bucket[i], node: n }
            }
          }
        }
        return null
      }
      let hit = null
      for (const [id, n] of layout?.nodes ?? []) {
        if (px >= n.x - n.w / 2 - pad && px <= n.x + n.w / 2 + pad &&
            py >= n.y - n.h / 2 - pad && py <= n.y + n.h / 2 + pad) {
          if (!hit || n.depth >= hit.node.depth) hit = { id, node: n }
        }
      }
      return hit
    }

    // ── 组件 ─────────────────────────────────────────────────────
    // M3 多语言：面板内文案字典（zh/en）
    const I18N = {
      zh: {
        open: '打开…', new: '新建', demo: '示例', exit: '退出', add: '添加', save: '保存', undo: '撤销', redo: '重做',
        fullscreen: '⛶ 全屏', exitFullscreen: '压缩', fit: '📐 适配',
        help: '帮助', themeTech: '科技风', themeNeon: '霓虹', status: '状态',
        nodes: '节点', unsaved: '●未保存', pickerTitle: '选择工作目录',
        pickerBusy: '正在打开系统目录选择器…', pickerEmpty: '该目录下暂无文件',
        pickerHint: '选择目录后列出其中的文件；点击即打开（编辑后「保存」回写原文件）。',
        editDone: '完成', editPlaceholder: '输入新名称…',
        helpTitle: '项目书 · 快速上手', helpIntro: '把「项目 → 分项 → 进程」画成发光枝干树，像看思维导图一样管理你的项目计划。',
        help1: '① 开始', help1b: ' — 点「新建」建空白项目书；或点「打开…」选一个已有的结构文件（.json）',
        help2: '② 添加', help2b: ' — 选中节点后点「添加」给它加子节点；空白文档点「添加」自动创建「项目」根',
        help3: '③ 改名', help3b: ' — 双击任意节点直接输入新名称，回车完成',
        help4: '④ 拖拽', help4b: ' — 按住节点拖到另一个节点：中间=挂为子节点（绿色框），上/下=排在它前/后（蓝色线）',
        help5: '⑤ 删除', help5b: ' — 选中后点红色「删除」按钮（可撤销）',
        help6: '⑥ 撤销/保存', help6b: ' — 工具栏「撤销/重做」随时后悔；「保存」写回原文件（换行缩进原样保留）',
        helpColors: '状态颜色：', helpColors2: ' — 节点上的彩色圆点。',
        helpJson: '数据格式（JSON）：', helpTip: '提示：所有编辑先落在内存，点「保存」才写盘；意外关闭可从 .autosave.json 恢复。',
        delete: '删除', deleteLabel: (l) => `删除「${l}」`,
        emptyTitle: '空项目书 — 点「添加」创建第一个项目，或点「打开…」选择已有文件',
        emptyBtn: '＋ 创建项目根', helpBottom: '双击节点改名 ｜ 单击选中 ｜ 折叠按钮收起 ｜ 保存回写主文件',
        pathPlaceholder: '直接输入 JSON 文件完整路径后回车打开',
        connOk: 'Host 已连接', connFail: 'Host 未响应',
        importMd: '导入 MD', importScan: '扫描目录', langLabel: 'EN',
        impTitle: '导入', impFrom: '从 Markdown 导入（生成新 JSON 快照，原 .md 不回写）',
        impScanTitle: '扫描目录生成树', impScanHint: '选择目录后将列出其下结构，确认后生成项目树（仅快照，不写盘）',
        impConfirm: '确认导入', impCancel: '取消', impWarn: '导入提示',
        impReplaceConfirm: 'Markdown 导入将生成新快照文件并替换当前画布内容，确定继续？',
        impCancelled: '已取消导入',
      },
      en: {
        open: 'Open…', new: 'New', demo: 'Demo', exit: 'Exit', add: 'Add', save: 'Save', undo: 'Undo', redo: 'Redo',
        fullscreen: '⛶ Fullscreen', exitFullscreen: 'Collapse', fit: '📐 Fit',
        help: 'Help', themeTech: 'Tech', themeNeon: 'Neon', status: 'Status',
        nodes: 'nodes', unsaved: '●unsaved', pickerTitle: 'Choose directory',
        pickerBusy: 'Opening system directory picker…', pickerEmpty: 'No files here',
        pickerHint: 'Choose a directory; click a file to open (Save writes back to the original file).',
        editDone: 'Done', editPlaceholder: 'Type a new name…',
        helpTitle: 'ProjectBook · Quick start', helpIntro: 'Render “Project → Subproject → Process” as a glowing branch tree, like a mind map for your project plan.',
        help1: '① Start', help1b: ' — “New” creates a blank book; “Open…” picks an existing structure file (.json)',
        help2: '② Add', help2b: ' — select a node then “Add” gives it a child; on a blank doc “Add” creates a Project root',
        help3: '③ Rename', help3b: ' — double-click any node and type a new name, Enter to confirm',
        help4: '④ Drag', help4b: ' — hold a node and drop on another: center = child (green box), top/bottom = before/after (blue line)',
        help5: '⑤ Delete', help5b: ' — select then click the red “Delete” button (undoable)',
        help6: '⑥ Undo/Save', help6b: ' — Undo/Redo anytime; “Save” writes back to the original file (newlines/indent preserved)',
        helpColors: 'Status colors: ', helpColors2: ' — colored dots on nodes.',
        helpJson: 'Data format (JSON):', helpTip: 'All edits live in memory until “Save”; after a crash, recover from .autosave.json.',
        delete: 'Delete', deleteLabel: (l) => `Delete “${l}”`,
        emptyTitle: 'Empty book — “Add” creates the first project, or “Open…” picks an existing file',
        emptyBtn: '＋ Create project root', helpBottom: 'Double-click to rename ｜ Click to select ｜ Fold to collapse ｜ Save writes back',
        pathPlaceholder: 'Enter full path of a JSON file, then Enter',
        connOk: 'Host connected', connFail: 'Host unreachable',
        importMd: 'Import MD', importScan: 'Scan Dir', langLabel: '中文',
        impTitle: 'Import', impFrom: 'Import from Markdown (creates a new JSON snapshot; the .md is never written back)',
        impScanTitle: 'Scan directory to tree', impScanHint: 'Pick a directory; its structure is listed for confirmation, then a project tree is generated (snapshot only)',
        impConfirm: 'Confirm import', impCancel: 'Cancel', impWarn: 'Import notes',
        impReplaceConfirm: 'Importing Markdown creates a new snapshot file and replaces the current canvas. Continue?',
        impCancelled: 'Import cancelled',
      },
    }
    function ProcessTreePanel(props) {
      const staticRef = useRef(null)
      const animRef = useRef(null)
      const [conn, setConn] = useState('未连接')
      const [docId, setDocId] = useState(null)
      const [path, setPath] = useState('')
      const [readOnly, setReadOnly] = useState(false)
      // doc 初始即有内嵌示例树：打开面板立即可见 71 节点树（不依赖 fetch/Host 连接）
      const [doc, setDoc] = useState(() => ({ formatVersion: 1, meta: { title: '项目书插件自身 · 开发项目树' }, trees: DEMO_TREES }))
      const [view, setView] = useState({}) // collapsed 等
      const viewRef = useRef({})           // 与 view 同步，供布局重算
      const [theme, setTheme] = useState('tech')
      const [scale, setScale] = useState(1)
      const [nodeCount, setNodeCount] = useState(() => { let n = 0; const w = (a) => { for (const t of a || []) { n++; w(t.children) } }; w(DEMO_TREES); return n })
      const [dirty, setDirty] = useState(false)
      const [undoable, setUndoable] = useState(false)
      const [redoable, setRedoable] = useState(false)
      const [toast, setToast] = useState(null)
      const [selected, setSelected] = useState(null) // 节点 id
      const [dragging, setDragging] = useState(null) // {id, dx, dy} 拖拽中的节点
      const dragDropRef = useRef(null)   // { targetId, mode: 'child'|'before'|'after' } 落点提示（ref 避免重渲染）
      const panRef = useRef(null)         // { x0, y0, ox0, oy0 } 空白拖拽平移起点
      const [dropHint, setDropHint] = useState(null) // 同 dragDropRef，供 drawStatic 读取（state 触发重绘）
      const [draggingGhost, setDraggingGhost] = useState(null) // {id, x, y} 拖拽幽灵（画布坐标）
      const [editing, setEditing] = useState(null)   // 双击编辑中节点 id
      const editInputRef = useRef(null)          // 改名输入框 ref（「完成」按钮读取）
      const [hoverId, setHoverId] = useState(null)
      const [pickerOpen, setPickerOpen] = useState(false) // 文件选择浮层
      const [pickerDir, setPickerDir] = useState('')       // 当前列出的目录
      const [pickerFiles, setPickerFiles] = useState([])   // 目录内 .json 文件
      const [pickerBusy, setPickerBusy] = useState(false)
      const [pathDraft, setPathDraft] = useState('')       // 兜底路径输入
      const [helpOpen, setHelpOpen] = useState(false)     // 操作指南浮层
      const [lang, setLang] = useState(() => {
        try { return (navigator.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en' } catch { return 'zh' }
      })
      const t = I18N[lang] || I18N.zh
      const [importOpen, setImportOpen] = useState(false)
      const [importMode, setImportMode] = useState('md')
      const [importCandidates, setImportCandidates] = useState([])
      const [scanOpen, setScanOpen] = useState(false)
      const [scanPreview, setScanPreview] = useState(null)
      const [scanWarnings, setScanWarnings] = useState([])
      const docIdRef = useRef(null)                       // 与 docId 同步，供导入替换时清空
      const storeRef = useRef(null)   // 内存树（编辑状态）
      const regRef = useRef(null)     // { docId, revision }
      const layoutRef = useRef({ nodes: new Map(), width: 0, height: 0, byDepth: new Map(), byDepthSorted: new Map(), xSorted: [] })
      const viewportRef = useRef({ ox: 0, oy: 0 })
      const dirtyRef = useRef(false)
      const labelCacheRef = useRef(null)   // label 离屏纹理缓存（主题切换才清）
      const lastLabelKeyRef = useRef('')   // 缓存键（theme）
      const animDirtyRef = useRef(false)   // 动画层是否有待清空/已绘制内容
      const panRafRef = useRef(0)          // 滚轮平移合并重绘（60fps coalesce）

      // API 基址
      const apiBase = useMemo(() => {
        try { return new URL('api/process-tree/', document.baseURI || location.href).toString() }
        catch { return '/api/process-tree/' }
      }, [])

      const notify = useCallback((msg) => { setToast(msg); setTimeout(() => setToast(null), 3000) }, [])

      // 全屏放大：画布容器占满整个 DSH 设置面板视图（fixed 覆盖）
      const [fullscreen, setFullscreen] = useState(false)
      // 只切 state；重绘由下方 useEffect 监听 fullscreen 延迟触发（容器尺寸变化后）
      const toggleFullscreen = useCallback(() => {
        setFullscreen(f => !f)
      }, [])

      // 退出项目书面板：全屏态先退全屏；再优先调 DSH shell close；最后降级清空
      const exitPanel = useCallback(() => {
        // 全屏态：先退出全屏
        if (fullscreen) {
          setFullscreen(false)
          return
        }
        if (typeof props?.close === 'function') {
          try { props.close() } catch { /* ignore */ }
          return
        }
        // 模拟 Escape：DSH 设置面板支持 useModalLayer（Escape 关闭）
        try {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        } catch { /* ignore */ }
        // 降级：清空当前文档（面板仍在设置页，但内容清空）
        setDoc(null)
        setDocId(null)
        docIdRef.current = null
        setSelected(null)
        setEditing(null)
        storeRef.current = null
        regRef.current = null
        dirtyRef.current = false
        setDirty(false)
        setNodeCount(0)
        layoutRef.current = { nodes: new Map(), width: 0, height: 0, byDepth: new Map(), byDepthSorted: new Map(), xSorted: [] }
        setDragging(null); setDropHint(null); setDraggingGhost(null)
        notify('已退出当前文档。若仍在设置页，请点 DSH 设置右上角 × 或按 Esc 关闭。')
      }, [fullscreen, props, notify])

      // 画布绘制（静态层）——M2：视口裁剪 + label 离屏缓存
      const drawStatic = useCallback(() => {
        const canvas = staticRef.current
        if (!canvas || !doc) return
        const ctx = canvas.getContext('2d')
        const t = THEMES[theme] || THEMES.tech
        const layout = layoutRef.current
        const { width, height } = layout
        const dpr = window.devicePixelRatio || 1
        const cw = canvas.clientWidth || width
        const ch = canvas.clientHeight || height
        canvas.width = Math.max(1, cw * dpr)
        canvas.height = Math.max(1, ch * dpr)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, cw, ch)
        ctx.fillStyle = t.bg
        ctx.fillRect(0, 0, cw, ch)

        // 视口变换：缩放 + 平移
        const { ox, oy } = viewportRef.current
        ctx.save()
        ctx.translate(ox, oy)
        ctx.scale(scale, scale)

        // 只画视口内可见节点（世界坐标视口），外扩 2 节点余量
        const viewport = {
          x: -ox / scale, y: -oy / scale,
          width: cw / scale, height: ch / scale,
        }
        const vis = visibleNodes(layout, viewport, NODE_W) // 外扩一节点宽度防裁剪抖动
        const visNodes = vis.nodes

        // 网格背景（限定视口范围，不铺全画布）
        ctx.strokeStyle = 'rgba(80,140,220,0.06)'
        ctx.lineWidth = 1
        const gridStep = 32
        const gx0 = Math.max(0, Math.floor(viewport.x / gridStep) * gridStep)
        const gx1 = Math.min(width, viewport.x + viewport.width + gridStep)
        const gy0 = Math.max(0, Math.floor(viewport.y / gridStep) * gridStep)
        const gy1 = Math.min(height, viewport.y + viewport.height + gridStep)
        for (let gx = gx0; gx <= gx1; gx += gridStep) {
          ctx.beginPath(); ctx.moveTo(gx, gy0); ctx.lineTo(gx, gy1); ctx.stroke()
        }
        for (let gy = gy0; gy <= gy1; gy += gridStep) {
          ctx.beginPath(); ctx.moveTo(gx0, gy); ctx.lineTo(gx1, gy); ctx.stroke()
        }

        // label 离屏缓存（按 主题+节点内容 复用；滚动时避免每帧 fillText）
        if (!labelCacheRef.current) labelCacheRef.current = new Map()
        const labelCache = labelCacheRef.current
        if (lastLabelKeyRef.current !== theme) { labelCache.clear(); lastLabelKeyRef.current = theme }
        const getLabel = (id, text, color) => {
          const key = `${id}|${text}|${color}`
          let img = labelCache.get(key)
          if (!img) {
            const off = document.createElement('canvas')
            off.width = Math.max(1, Math.ceil(NODE_W - 12))
            off.height = Math.max(1, NODE_H)
            const octx = off.getContext('2d')
            octx.font = '12px system-ui, sans-serif'
            octx.fillStyle = color
            octx.textBaseline = 'middle'
            octx.fillText(truncate(text, 20), 0, off.height / 2, off.width)
            img = off
            labelCache.set(key, img)
            if (labelCache.size > 6000) labelCache.clear() // 防无限增长
          }
          return img
        }

        // 枝干（每个可见子节点一条独立曲线）
        for (const [id, n] of visNodes) {
          if (!n.parent) continue
          const st = styleFor(n.node, theme)
          ctx.strokeStyle = st.color
          ctx.lineWidth = st.width
          ctx.setLineDash(Array.isArray(st.dash) ? st.dash : [])
          ctx.beginPath()
          const x1 = n.parent.x, y1 = n.parent.y + n.parent.h
          const x2 = n.x, y2 = n.y
          const dy = Math.max(V_GAP * 0.55, 12)
          ctx.moveTo(x1, y1)
          ctx.bezierCurveTo(x1, y1 + dy, x2, y2 - dy, x2, y2)
          ctx.stroke()
          ctx.setLineDash([])
        }

        // 发光（选中/危险）
        if (selected && visNodes.has(selected)) {
          const sn = visNodes.get(selected).node
          const st = styleFor(sn, theme)
          ctx.shadowColor = st.color
          ctx.shadowBlur = 18
          ctx.strokeStyle = st.color
          ctx.lineWidth = 2.4
          ctx.strokeRect(sn.x - sn.w / 2 - 4, sn.y - sn.h / 2 - 4, sn.w + 8, sn.h + 8)
          ctx.shadowBlur = 0
        }

        // 节点（圆角矩形 + 标签）——只画可见
        for (const [id, n] of visNodes) {
          const st = styleFor(n.node, theme)
          const isHover = hoverId === id
          const isSel = selected === id
          const x = n.x - n.w / 2, y = n.y - n.h / 2
          ctx.fillStyle = isSel ? 'rgba(40,80,140,0.6)' : (isHover ? 'rgba(30,60,110,0.5)' : 'rgba(13,22,38,0.92)')
          ctx.strokeStyle = isSel || isHover ? st.color : st.t.nodeStroke
          ctx.lineWidth = isSel || isHover ? 2 : 1.2
          roundRect(ctx, x, y, n.w, n.h, 8)
          ctx.fill(); ctx.stroke()

          // 状态点
          if (n.node.status && n.node.status !== 'none') {
            const sc = STATUS_COLOR[n.node.status]
            ctx.fillStyle = sc || st.color
            ctx.beginPath(); ctx.arc(x + 8, y + n.h / 2, 4, 0, Math.PI * 2); ctx.fill()
          }

          // 标签（离屏纹理）
          const label = String(n.node.label || '')
          ctx.drawImage(getLabel(id, label, st.t.label), x + 18, y, NODE_W - 24, NODE_H)

          // 折叠按钮（有子节点时）
          if (n.node.children?.length) {
            ctx.fillStyle = st.t.dimLabel
            ctx.font = '10px system-ui'
            ctx.textAlign = 'right'
            ctx.fillText(view[n.node.id] ? '+' : '−', x + n.w - 10, y + n.h / 2 + 1)
            ctx.textAlign = 'left'
          }
        }

        // 拖拽落点高亮（挂父=绿框 / 排序=蓝线）与幽灵节点
        const layoutNodes = layout.nodes
        if (dragging?.id && dropHint) {
          const dn = layoutNodes.get(dropHint.targetId)
          if (dn) {
            const dx = dn.x - dn.w / 2, dy = dn.y - dn.h / 2
            if (dropHint.mode === 'child') {
              ctx.strokeStyle = '#33e0b0'
              ctx.lineWidth = 2.4
              ctx.setLineDash([6, 4])
              ctx.strokeRect(dx - 4, dy - 4, dn.w + 8, dn.h + 8)
              ctx.setLineDash([])
            } else {
              const lineY = dropHint.mode === 'before' ? dy - 4 : dy + dn.h + 4
              ctx.strokeStyle = '#4da3ff'
              ctx.lineWidth = 3
              ctx.beginPath()
              ctx.moveTo(dx - 4, lineY); ctx.lineTo(dx + dn.w + 4, lineY)
              ctx.stroke()
            }
          }
        }
        if (draggingGhost?.id && layoutNodes.has(draggingGhost.id)) {
          const gn = layoutNodes.get(draggingGhost.id)
          const gx = draggingGhost.x - gn.w / 2, gy = draggingGhost.y - gn.h / 2
          ctx.globalAlpha = 0.55
          ctx.fillStyle = 'rgba(40,80,140,0.5)'
          ctx.strokeStyle = '#4da3ff'
          ctx.lineWidth = 1.6
          roundRect(ctx, gx, gy, gn.w, gn.h, 8)
          ctx.fill(); ctx.stroke()
          ctx.globalAlpha = 1
        }
        ctx.restore()
      }, [doc, theme, scale, selected, hoverId, view, dragging, dropHint, draggingGhost])

      // 「适配」：缩放让整树宽度适应容器（drawStatic 之后定义，避免 TDZ）
      const fitView = useCallback(() => {
        const canvas = staticRef.current
        if (!canvas || !doc) return
        const layout = layoutRef.current
        const cw = canvas.clientWidth || 600
        const availW = Math.max(120, cw - 32)
        const s = Math.min(1, availW / Math.max(layout.width || 1, 1))
        setScale(s)
        setTimeout(() => {
          requestAnimationFrame(() => { drawStatic() })
        }, 30)
      }, [doc, drawStatic])

      // 动画层（折叠/选中脉动）——空帧跳过：无选中或选中在视口外时不重绘
      const drawAnim = useCallback(() => {
        const canvas = animRef.current
        if (!canvas || !doc) return
        const nodes = layoutRef.current.nodes
        if (!selected || !nodes.has(selected)) {
          // 没有动画内容：确保画布被清空一次即可（避免残留旧帧）
          if (animDirtyRef.current) {
            const ctx = canvas.getContext('2d')
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            animDirtyRef.current = false
          }
          return
        }
        const n = nodes.get(selected)
        const { ox, oy } = viewportRef.current
        const { scale: sc } = { scale }
        // 选中节点不在视口内（世界坐标）→ 不重绘
        const cw = canvas.clientWidth || 600
        const ch = canvas.clientHeight || 400
        const vx0 = -ox / sc, vy0 = -oy / sc
        if (n.x + n.w / 2 + 8 < vx0 || n.x - n.w / 2 - 8 > vx0 + cw / sc ||
            n.y + n.h / 2 + 8 < vy0 || n.y - n.h / 2 - 8 > vy0 + ch / sc) {
          return
        }
        const ctx = canvas.getContext('2d')
        const dpr = window.devicePixelRatio || 1
        canvas.width = Math.max(1, cw * dpr)
        canvas.height = Math.max(1, ch * dpr)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, cw, ch)
        const t = THEMES[theme] || THEMES.tech
        const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 300)
        ctx.save()
        ctx.translate(ox, oy); ctx.scale(sc, sc)
        // 扫描线
        ctx.strokeStyle = t.glow
        ctx.globalAlpha = 0.3 + 0.4 * pulse
        ctx.lineWidth = 1.5
        ctx.setLineDash([8, 6])
        ctx.strokeRect(n.x - n.w / 2 - 6, n.y - n.h / 2 - 6, n.w + 12, n.h + 12)
        ctx.setLineDash([])
        ctx.restore()
        animDirtyRef.current = true
      }, [doc, theme, scale, selected])

      // 初次渲染 + 动画循环
      useEffect(() => {
        // 初始文档（内嵌示例树）立即算布局，避免首帧空白
        const initDocRef = storeRef.current
        if (initDocRef === null && doc !== null) {
          storeRef.current = { doc, undoStack: [], redoStack: [], dirty: false }
          regRef.current = { docId: null, revision: 1 }
          viewRef.current = {}
          layoutRef.current = computeLayout(doc.trees || [], {})
        }
        drawStatic()
        // 打开自动「适配」：整树宽度塞进视口（延后等容器尺寸稳定）
        const fitTimer = setTimeout(() => { fitView() }, 60)
        let raf
        const loop = () => { drawAnim(); raf = requestAnimationFrame(loop) }
        raf = requestAnimationFrame(loop)
        return () => { cancelAnimationFrame(raf); clearTimeout(fitTimer) }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [drawStatic, drawAnim])

      // 连接 Host + 打开示例（M1）——加超时防挂起（真实环境 fetch 可能永不返回）
      useEffect(() => {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 4000)
        fetch(apiBase + 'health', { signal: ctrl.signal })
          .then(r => r.ok ? setConn('Host 已连接') : setConn('Host 未响应'))
          .catch(() => setConn('Host 未响应'))
          .finally(() => clearTimeout(timer))
      }, [apiBase])

      // 全屏切换：容器尺寸变化后重绘（等 DOM 更新 + 一帧）
      useEffect(() => {
        if (doc === null) return
        const t = setTimeout(() => {
          requestAnimationFrame(() => { drawStatic() })
        }, 40)
        return () => clearTimeout(t)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [fullscreen, doc])

      // 首次进入不再自动弹出操作指南（浮层曾遮挡设置面板关闭按钮，导致无法退出）；
      // 「帮助」按钮仍可随时打开。
      useEffect(() => {
        try {
          const key = 'pt-help-seen-v2'
          sessionStorage.setItem(key, '1')
        } catch { /* 隐私模式等异常环境静默跳过 */ }
      }, [])

      // 打开文件（用户通过文件选择器）
      const openFile = useCallback(async (filePath) => {
        try {
          const r = await fetch(apiBase + 'files/open', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: filePath }),
          })
          const data = await r.json()
          if (r.ok) {
            setDocId(data.docId)
            docIdRef.current = data.docId
            setReadOnly(data.readOnly)
            setDoc(data.doc)
            setView({})
            viewRef.current = {}
            setSelected(null)
            storeRef.current = { doc: data.doc, undoStack: [], redoStack: [], dirty: false }
            regRef.current = { docId: data.docId, revision: data.revision }
            dirtyRef.current = false
            setUndoable(false)
            setRedoable(false)
            setDirty(false)
            setNodeCount(countNodes(data.doc))
            computeLayoutFor(data.doc, {})
            notify(readOnly ? `已打开（只读，另一会话）: ${filePath}` : `已打开: ${filePath}`)
          } else {
            notify(`打开失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) {
          notify(`打开失败: ${err.message}`)
        }
      }, [apiBase])

      const computeLayoutFor = useCallback((docData, viewData) => {
        layoutRef.current = computeLayout(docData?.trees || [], viewData || {})
      }, [])

      const newFile = useCallback(async () => {
        try {
          const r = await fetch(apiBase + 'files/new', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const data = await r.json()
          if (r.ok) {
            setDocId(data.docId); docIdRef.current = data.docId; setPath(''); setReadOnly(false)
            setDoc(data.doc); setView({}); viewRef.current = {}
            setSelected(null)
            storeRef.current = { doc: data.doc, undoStack: [], redoStack: [], dirty: false }
            regRef.current = { docId: data.docId, revision: data.revision }
            dirtyRef.current = false
            setUndoable(false)
            setRedoable(false)
            setDirty(false)
            setNodeCount(0)
            computeLayoutFor(data.doc, {})
            notify('已新建空文档（未保存）')
          }
        } catch (err) { notify(`新建失败: ${err.message}`) }
      }, [apiBase])

      // 加载内置示例项目树（数据内嵌在 client；「示例」按钮手动重载）
      const loadDemo = useCallback(async () => {
        try {
          let doc
          try {
            // 优先走 Host 端点（拿到完整字段）；3s 超时兜底，绝不让 fetch 挂起
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), 3000)
            const r = await fetch(apiBase + 'files/demo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: ctrl.signal })
            clearTimeout(timer)
            const data = await r.json()
            if (r.ok && data.doc?.trees?.length) {
              doc = data.doc
            } else {
              doc = { formatVersion: 1, meta: { title: '项目书插件自身 · 开发项目树' }, trees: DEMO_TREES }
            }
          } catch {
            doc = { formatVersion: 1, meta: { title: '项目书插件自身 · 开发项目树' }, trees: DEMO_TREES }
          }
          const docId = 'demo-' + Date.now().toString(36)
          setDocId(docId); docIdRef.current = docId; setPath('')
          setReadOnly(false)
          setDoc(doc); setView({}); viewRef.current = {}
          setSelected(null)
          storeRef.current = { doc, undoStack: [], redoStack: [], dirty: false }
          regRef.current = { docId, revision: 1 }
          dirtyRef.current = false
          setUndoable(false)
          setRedoable(false)
          setDirty(false)
          setNodeCount(countNodes(doc))
          computeLayoutFor(doc, {})
          notify('已载入示例项目树（本项目开发树；保存前请先「打开…」关联文件）')
        } catch (err) { notify(`示例载入失败: ${err.message}`) }
      }, [apiBase, computeLayoutFor, notify])

      // doc 初始已有内嵌示例树，无需自动加载（保留 ref 防抖动）

      // 「打开」流程：1) files/pick 弹系统目录框 → 2) files/list 列 .json → 3) 浮层选文件 → 4) files/open
      const startOpenFlow = useCallback(async () => {
        setPickerBusy(true)
        setPickerOpen(true)
        setPickerFiles([])
        setPickerDir('')
        try {
          const r = await fetch(apiBase + 'files/pick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const data = await r.json()
          if (!r.ok) {
            setPickerOpen(false)
            return notify(`打开失败: ${data.error?.message || '未知错误'}`)
          }
          if (data.available === false) {
            // Host 没有 directory-picker seam（或 browse 后端）：提示用户手动输入路径
            setPickerOpen(false)
            return notify('Host 目录选择器不可用，请在下方输入文件完整路径后回车')
          }
          if (!data.path) {
            // 用户取消对话框
            setPickerOpen(false)
            return notify('已取消选择')
          }
          // 已有目录 → 列出该目录 .json
          setPickerDir(data.path)
          const listR = await fetch(apiBase + 'files/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir: data.path }) })
          const listData = await listR.json()
          if (!listR.ok) {
            setPickerOpen(false)
            return notify(`读取目录失败: ${listData.error?.message || '未知错误'}`)
          }
          setPickerFiles(listData.entries || [])
          if (!listData.entries?.length) notify('该目录下没有 .json 文件，可关闭浮层后手动输入路径')
        } catch (err) {
          setPickerOpen(false)
          notify(`打开失败: ${err.message}`)
        } finally {
          setPickerBusy(false)
        }
      }, [apiBase, notify])

      // 浮层里点一个 .json → 直接打开
      const openPickedFile = useCallback(async (filePath) => {
        setPickerOpen(false)
        await openFile(filePath)
      }, [openFile])

      // 兜底：手动输入路径直接打开（Enter 提交）
      const submitPathDraft = useCallback(async (e) => {
        if (e.key !== 'Enter') return
        const draft = pathDraft.trim()
        if (!draft) return
        setPathDraft('')
        await openFile(draft)
      }, [pathDraft, openFile])

      // ── M3 导入（Markdown 单向导入 / 目录扫描生成树）──

      // 弹出目录选择 → 得到目录后回调
      const pickDirAndDo = useCallback(async (onDir) => {
        setPickerBusy(true)
        try {
          const r = await fetch(apiBase + 'files/pick', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const data = await r.json()
          if (!r.ok) return notify(`选择目录失败: ${data.error?.message || '未知错误'}`)
          if (data.available === false) return notify(t.impFrom && 'Host 目录选择器不可用，请在下方输入完整路径')
          if (!data.path) return notify('已取消选择')
          await onDir(data.path)
        } catch (err) { notify(`选择目录失败: ${err.message}`) }
        finally { setPickerBusy(false) }
      }, [apiBase, notify])

      // 1) Markdown 导入：选目录 → 列 .md → 点文件 → 解析 → 转新文档
      const importMarkdownClick = useCallback(async () => {
        await pickDirAndDo(async (dir) => {
          const listR = await fetch(apiBase + 'files/list', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir, ext: 'md' }) })
          const listData = await listR.json()
          if (!listR.ok) return notify(`读取目录失败: ${listData.error?.message || '未知错误'}`)
          const mds = listData.entries || []
          if (!mds.length) return notify('该目录下没有 .md 文件')
          setImportCandidates(mds.map((m) => ({ ...m, ext: 'md' })))
          setImportMode('md')
          setImportOpen(true)
        })
      }, [pickDirAndDo, apiBase, notify])

      // 2) 目录扫描：选目录 → 扫描 → 预览树 → 确认建树
      const scanDirClick = useCallback(async () => {
        await pickDirAndDo(async (dir) => {
          const r = await fetch(apiBase + 'import/scan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dir, maxDepth: 4 }) })
          const data = await r.json()
          if (!r.ok) return notify(`扫描失败: ${data.error?.message || '未知错误'}`)
          setScanPreview(data.tree)
          setScanWarnings(data.warnings || [])
          setImportOpen(false)
          setScanOpen(true)
        })
      }, [pickDirAndDo, apiBase, notify])

      // 确认导入 Markdown：生成 `<原名>.import.json` 快照 → files/open 打开（与原 .md 完全分离，可保存）
      const confirmImportMd = useCallback(async (filePath) => {
        setImportOpen(false)
        try {
          if (doc && doc.trees?.length > 0 && !window.confirm(t.impReplaceConfirm)) {
            return notify(t.impCancelled)
          }
          const r = await fetch(apiBase + 'import/markdown-save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: filePath }) })
          const data = await r.json()
          if (!r.ok) return notify(`导入失败: ${data.error?.message || '未知错误'}`)
          await openFile(data.savedPath)
          notify(`已导入（快照: ${data.savedPath}）`)
          if (data.warnings?.length) notify(`${t.impWarn}: ${data.warnings[0]}`)
        } catch (err) { notify(`导入失败: ${err.message}`) }
      }, [apiBase, doc, openFile, notify])

      // 确认目录扫描：把预览树插入当前文档
      const confirmScan = useCallback(async () => {
        const s = storeRef.current
        if (!s || readOnly) { setScanOpen(false); return notify('只读或未打开') }
        if (!scanPreview) { setScanOpen(false); return }
        const doc2 = structuredClone(s.doc)
        doc2.trees.push(scanPreview)
        storeRef.current.doc = doc2
        dirtyRef.current = true
        setDoc({ ...doc2 })
        computeLayoutFor(doc2, view)
        setDirty(true)
        setNodeCount(countNodes(doc2))
        setScanOpen(false)
        notify('已插入扫描目录树（未保存）')
      }, [storeRef, readOnly, scanPreview, computeLayoutFor, view, notify])

      // 3) SSE 实时推送：外部文件变更 → 提示 + 轮询兜底
      useEffect(() => {
        if (!docId) return
        let es
        const poll = setInterval(async () => {
          try {
            const r = await fetch(`${apiBase}docs/${docId}/external-check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
            const d = await r.json()
            if (d.changed) notify(`外部已修改: ${d.path || ''}（保存将冲突）`)
          } catch { /* 忽略轮询错误 */ }
        }, 15000)
        try {
          if (typeof EventSource !== 'undefined') {
            es = new EventSource(`${apiBase}events`)
            es.addEventListener('message', (ev) => {
              try {
                const msg = JSON.parse(ev.data)
                if (msg.type === 'external-change') notify(`外部已修改文件（保存将冲突）: ${msg.path || ''}`)
              } catch { /* 忽略 */ }
            })
          }
        } catch { /* SSE 不可用则仅轮询 */ }
        return () => { if (es) es.close(); clearInterval(poll) }
      }, [apiBase, docId, notify])

      const saveFile = useCallback(async () => {
        if (!storeRef.current || !docId) return notify('没有可保存的文档')
        try {
          const r = await fetch(`${apiBase}docs/${docId}`, {
            method: 'PUT', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tree: storeRef.current.doc, expectedRevision: regRef.current?.revision }),
          })
          const data = await r.json()
          if (r.ok) {
            setDocId(docId)
            docIdRef.current = docId
            regRef.current = { docId, revision: data.revision }
            storeRef.current.dirty = false
            dirtyRef.current = false
            setDirty(false) // 保存完成，撤销栈仍在（undoable/redoable 不清零）
            notify(`已保存 (revision ${data.revision})`)
          } else {
            notify(`保存失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) { notify(`保存失败: ${err.message}`) }
      }, [apiBase, docId])

      const addNode = useCallback(async (parentId) => {
        const s = storeRef.current
        if (!s || readOnly) return notify('只读或未打开')
        try {
          const r = await fetch(apiBase + 'nodes', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ parentId: parentId || s.doc.trees[0]?.id, node: { type: 'task', label: '新节点' } }),
          })
          const data = await r.json()
          if (r.ok) {
            // Host 命令栈是权威：用返回的最新 doc 刷新，不再本地维护命令栈
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            computeLayoutFor(data.doc, view)
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
            notify('已添加节点（未保存）')
          } else notify(`添加失败: ${data.error?.message || ''}`)
        } catch (err) { notify(`添加失败: ${err.message}`) }
      }, [apiBase, readOnly, view])

      // 添加根树（空文档建第一个 project 根）
      const addRoot = useCallback(async () => {
        const s = storeRef.current
        if (!s || readOnly) return notify('只读或未打开')
        try {
          const r = await fetch(apiBase + 'trees', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tree: { type: 'project', label: '新项目' } }),
          })
          const data = await r.json()
          if (r.ok) {
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            computeLayoutFor(data.doc, view)
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
            notify('已添加项目根（未保存）')
          } else notify(`添加失败: ${data.error?.message || ''}`)
        } catch (err) { notify(`添加失败: ${err.message}`) }
      }, [apiBase, readOnly, view])

      // 「添加」按钮：有根 → 给选中的节点加子（无选中给首个根）；无根 → 新建根
      const addNodeClick = useCallback(() => {
        const s = storeRef.current
        const hasTree = s?.doc?.trees?.length > 0
        if (!s) return notify('请先新建或打开文档')
        if (!hasTree) return addRoot()
        // 选中节点存在 → 加为其子节点；否则挂首个根
        const target = selected && findNode(s.doc, selected) ? selected : s.doc.trees[0]?.id
        if (target) addNode(target)
        else addRoot()
      }, [selected, addNode, addRoot])

      // 双击改名：走 Host PATCH（进命令栈，可撤销）
      const renameNode = useCallback(async (id, label) => {
        const s = storeRef.current
        if (!s || readOnly) return notify('只读或未打开')
        try {
          const r = await fetch(`${apiBase}nodes/${id}`, {
            method: 'PATCH', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ patch: { label } }),
          })
          const data = await r.json()
          if (r.ok) {
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            // 内容变更：label 不影响几何，无需重算布局（几何只依赖树结构+折叠）
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
          } else {
            notify(`改名失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) { notify(`改名失败: ${err.message}`) }
      }, [apiBase, readOnly, view])

      // 删除节点（软删进回收站，可撤销）
      const deleteNode = useCallback(async (id) => {
        const s = storeRef.current
        if (!s || readOnly) return notify('只读或未打开')
        try {
          const r = await fetch(`${apiBase}nodes/${id}`, {
            method: 'DELETE', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ soft: true }),
          })
          const data = await r.json()
          if (r.ok) {
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            computeLayoutFor(data.doc, view)
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
            notify('已删除（软删，可撤销）')
          } else {
            notify(`删除失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) { notify(`删除失败: ${err.message}`) }
      }, [apiBase, readOnly, view])

      const toggleCollapse = useCallback((id) => {
        const next = { ...viewRef.current }
        if (next[id]) delete next[id]
        else next[id] = true
        viewRef.current = next
        setView(next)
        if (storeRef.current) computeLayoutFor(storeRef.current.doc, next)
      }, [computeLayoutFor])

      const countNodes = (d) => {
        let n = 0
        const walk = (a) => { a?.forEach(node => { n++; walk(node.children) }) }
        walk(d?.trees); return n
      }

      const undo = async () => {
        const s = storeRef.current
        if (!s || !docId) return notify('没有可撤销的文档')
        try {
          const r = await fetch(`${apiBase}docs/${docId}/undo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const data = await r.json()
          if (r.ok) {
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            computeLayoutFor(data.doc, view)
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
            if (data.ok === false) notify('没有可撤销的操作')
          } else {
            notify(`撤销失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) { notify(`撤销失败: ${err.message}`) }
      }
      const redo = async () => {
        const s = storeRef.current
        if (!s || !docId) return notify('没有可重做的文档')
        try {
          const r = await fetch(`${apiBase}docs/${docId}/redo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const data = await r.json()
          if (r.ok) {
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            computeLayoutFor(data.doc, view)
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
            if (data.ok === false) notify('没有可重做的操作')
          } else {
            notify(`重做失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) { notify(`重做失败: ${err.message}`) }
      }

      // 画布交互：点击选中 / 双击编辑 / 拖拽（挂父或排序，落点实时判定 + 高亮）
      const onCanvasMouseDown = useCallback((e) => {
        const canvas = staticRef.current
        const rect = canvas.getBoundingClientRect()
        const px = (e.clientX - rect.left - viewportRef.current.ox) / scale
        const py = (e.clientY - rect.top - viewportRef.current.oy) / scale
        const hit = hitTest(layoutRef.current, px, py, 8)
        if (hit) {
          setSelected(hit.id)
          // 拖拽起始：记录节点 id 与鼠标相对画布的偏移（ghost 跟随）
          const n = layoutRef.current.nodes.get(hit.id)
          setDragging({ id: hit.id, dx: px - n.x, dy: py - n.y })
          setDraggingGhost({ id: hit.id, x: px, y: py })
          dragDropRef.current = null
          setDropHint(null)
        } else {
          setSelected(null)
          // 空白按下 → 开始画布平移（拖拽滑动）
          panRef.current = { x0: e.clientX - rect.left, y0: e.clientY - rect.top, ox0: viewportRef.current.ox, oy0: viewportRef.current.oy }
        }
      }, [scale])

      // 判定拖拽落点：命中节点 T（≠ 拖动节点）→ mode=child/before/after；无效则 null
      const computeDrop = useCallback((px, py, dragId) => {
        const layout = layoutRef.current
        const hit = hitTest(layout, px, py, 8)
        if (!hit || hit.id === dragId) return null
        const n = layout.nodes.get(hit.id)
        // 中心 40% 高度 → 挂父；否则按 y 上下分 before/after
        const centerBand = n.h * 0.4
        if (py >= n.y - centerBand / 2 && py <= n.y + centerBand / 2) return { targetId: hit.id, mode: 'child' }
        return { targetId: hit.id, mode: py < n.y ? 'before' : 'after' }
      }, [])

      const onCanvasMouseMove = useCallback((e) => {
        const canvas = staticRef.current
        const rect = canvas.getBoundingClientRect()
        const px = (e.clientX - rect.left - viewportRef.current.ox) / scale
        const py = (e.clientY - rect.top - viewportRef.current.oy) / scale
        const hit = hitTest(layoutRef.current, px, py, 8)
        setHoverId(hit?.id ?? null)
        // 空白拖拽平移画布
        if (panRef.current) {
          const dx = (e.clientX - rect.left) - panRef.current.x0
          const dy = (e.clientY - rect.top) - panRef.current.y0
          viewportRef.current.ox = panRef.current.ox0 + dx
          viewportRef.current.oy = panRef.current.oy0 + dy
          if (panRafRef.current) cancelAnimationFrame(panRafRef.current)
          panRafRef.current = requestAnimationFrame(() => { drawStatic() })
          return
        }
        if (dragging?.id) {
          // 拖拽中：更新幽灵位置 + 实时落点（draggingGhost/dropHint 变化会触发 drawStatic 重绘）
          setDraggingGhost({ id: dragging.id, x: px, y: py })
          const drop = computeDrop(px, py, dragging.id)
          dragDropRef.current = drop
          setDropHint(drop ? { ...drop } : null)
        }
      }, [scale, dragging, computeDrop, drawStatic])

      // 判断落点是否合法（层级矩阵 / 防环）：客户端预检 + Host 权威
      const dropAllowed = useCallback((drop) => {
        const s = storeRef.current
        if (!s || !drop) return false
        const dragNode = findNode(s.doc, dragging?.id)
        const targetNode = findNode(s.doc, drop.targetId)
        if (!dragNode || !targetNode) return false
        if (drop.mode === 'child') {
          const allowed = TYPE_MATRIX_CLIENT[targetNode.type] || []
          if (!allowed.includes(dragNode.type)) return false
          // 防环：target 不能是 drag 的后代
          let p = targetNode
          while (p) { if (p.id === dragNode.id) return false; p = findNode(s.doc, parentIdOf(s.doc, p.id)) }
        }
        return true
      }, [dragging])

      const onCanvasMouseUp = useCallback(async (e) => {
        // 结束空白平移
        if (panRef.current) { panRef.current = null; return }
        const dragId = dragging?.id
        if (!dragId) return
        const drop = dragDropRef.current
        setDragging(null)
        setDraggingGhost(null)
        dragDropRef.current = null
        setDropHint(null)
        if (!drop || !dropAllowed(drop)) return

        const s = storeRef.current
        if (!s || readOnly) return notify('只读文档不能移动')
        // 计算父节点与 index
        let parentId, index
        const dragNode = findNode(s.doc, dragId)
        const targetNode = findNode(s.doc, drop.targetId)
        if (drop.mode === 'child') {
          parentId = drop.targetId
          index = targetNode.children?.length || 0
        } else {
          const targetParent = parentIdOf(s.doc, drop.targetId)
          parentId = targetParent
          const siblings = findNode(s.doc, parentId)?.children || s.doc.trees
          const tIdx = siblings.findIndex(c => c.id === drop.targetId)
          let i = drop.mode === 'before' ? tIdx : tIdx + 1
          // 移除拖动节点自身（若在同一父内）再定最终 index
          const selfIdx = siblings.findIndex(c => c.id === dragId)
          if (selfIdx === -1) index = i
          else index = i > selfIdx ? i - 1 : i
          if (parentId === parentIdOf(s.doc, dragId) && index === selfIdx) return // 原地
        }
        try {
          const r = await fetch(`${apiBase}nodes/${dragId}/move`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ parentId, index }),
          })
          const data = await r.json()
          if (r.ok) {
            // Host 已执行 move（含防环/层级矩阵权威校验）；用返回的最新 doc 刷新
            storeRef.current.doc = data.doc
            dirtyRef.current = true
            setDoc({ ...data.doc })
            computeLayoutFor(data.doc, view)
            setUndoable(data.undoable)
            setRedoable(data.redoable)
            setDirty(true)
            notify(`已移动「${dragNode.label || ''}」`)
          } else {
            notify(`移动失败: ${data.error?.message || '未知错误'}`)
          }
        } catch (err) { notify(`移动失败: ${err.message}`) }
      }, [dragging, dropAllowed, readOnly, apiBase, view, computeLayoutFor])

      const onCanvasDoubleClick = useCallback((e) => {
        const canvas = staticRef.current
        const rect = canvas.getBoundingClientRect()
        const px = (e.clientX - rect.left - viewportRef.current.ox) / scale
        const py = (e.clientY - rect.top - viewportRef.current.oy) / scale
        const hit = hitTest(layoutRef.current, px, py, 8)
        if (hit) setEditing(hit.id)
      }, [scale])

      // 滚轮：默认缩放（以鼠标位置为锚）；Shift/横向/Alt 滚轮 = 平移
      const onCanvasWheel = useCallback((e) => {
        e.preventDefault()
        const isPan = e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)
        if (!isPan) {
          // 缩放：以鼠标位置为锚
          const rect = e.currentTarget.getBoundingClientRect()
          const mx = e.clientX - rect.left, my = e.clientY - rect.top
          const worldX = (mx - viewportRef.current.ox) / scale
          const worldY = (my - viewportRef.current.oy) / scale
          const factor = e.deltaY > 0 ? 0.9 : 1.1
          const next = Math.min(4, Math.max(0.1, scale * factor))
          const k = next / scale
          viewportRef.current.ox = mx - worldX * next
          viewportRef.current.oy = my - worldY * next
          setScale(next)
          return
        }
        // 平移：Shift/横向滚轮 = X 方向，普通 = Y 方向
        const dx = e.shiftKey ? e.deltaY : (e.deltaX || 0)
        const dy = e.shiftKey ? 0 : e.deltaY
        viewportRef.current.ox -= dx
        viewportRef.current.oy -= dy
        if (panRafRef.current) cancelAnimationFrame(panRafRef.current)
        panRafRef.current = requestAnimationFrame(() => { drawStatic() })
      }, [scale, drawStatic])

      // 渲染
      return h('div', { style: { padding: '8px', fontFamily: 'var(--dsw-alias-font-family, system-ui)', color: 'var(--dsw-alias-text-secondary, #888)' } },
        // 顶部栏：标题 + 版本徽标 + 醒目的退出按钮
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8, padding: '6px 10px', background: 'rgba(20,40,70,0.5)', border: '1px solid var(--dsw-alias-border-subtle, #2c4a6e)', borderRadius: 8 } },
          h('span', { style: { fontWeight: 700, fontSize: 14, color: '#dcebff' } }, '项目书（ProjectBook）'),
          h('span', { style: { fontSize: 11, padding: '1px 6px', background: '#1c5f9e', color: '#dcebff', borderRadius: 4 } }, 'v2.5.9'),
          h('button', { onClick: exitPanel, style: { ...btn, background: '#8b1a1a', borderColor: '#c0392b', fontWeight: 700, padding: '5px 16px' } }, '✕ ' + t.exit),
        ),
        // 工具栏
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 } },
          h('button', { onClick: startOpenFlow, style: btn }, t.open),
          h('button', { onClick: newFile, style: btn }, t.new),
          h('button', { onClick: loadDemo, style: { ...btn, background: '#233', borderColor: '#355' } }, t.demo),
          h('button', { onClick: addNodeClick, style: { ...btn, background: '#1c5f9e', borderColor: '#2e7cc0' }, disabled: readOnly }, t.add),
          h('button', { onClick: saveFile, style: { ...btn, background: readOnly ? '#444' : '#1c5f9e' }, disabled: readOnly }, t.save),
          h('button', { onClick: undo, style: btn, disabled: !undoable }, t.undo),
          h('button', { onClick: redo, style: btn, disabled: !redoable }, t.redo),
          h('button', { onClick: () => setScale(s => Math.max(0.5, s - 0.1)), style: btn }, '−'),
          h('span', { style: { fontSize: 12 } }, `${Math.round(scale * 100)}%`),
          h('button', { onClick: () => setScale(s => Math.min(2, s + 0.1)), style: btn }, '+'),
          h('button', { onClick: fitView, style: { ...btn, background: '#233', borderColor: '#355' } }, t.fit),
          h('select', { value: theme, onChange: e => setTheme(e.target.value), style: btn },
            h('option', { value: 'tech' }, t.themeTech),
            h('option', { value: 'neon' }, t.themeNeon)),
          h('button', { onClick: importMarkdownClick, style: { ...btn, background: '#1c5f9e', borderColor: '#2e7cc0' } }, t.importMd),
          h('button', { onClick: scanDirClick, style: { ...btn, background: '#233', borderColor: '#355' } }, t.importScan),
          h('button', { onClick: () => setHelpOpen(true), style: { ...btn, background: '#233', borderColor: '#355' } }, t.help),
          h('button', { onClick: () => setLang(l => (l === 'zh' ? 'en' : 'zh')), style: { ...btn, padding: '4px 6px' } }, t.langLabel),
          h('button', { onClick: toggleFullscreen, style: { ...btn, background: fullscreen ? '#6e2a2a' : '#233', borderColor: '#355' } }, fullscreen ? t.exitFullscreen : t.fullscreen),
          h('span', { style: { fontSize: 12, marginLeft: 'auto' } },
            `${t.status}: ${conn} ｜ ${t.nodes}: ${nodeCount}${dirty ? ` ｜ ${t.unsaved}` : ''}`),
        ),
        // 画布（双 canvas）——全屏时 fixed 覆盖整个视图
        h('div', { style: fullscreen
          ? { position: 'fixed', inset: 0, zIndex: 9990, background: '#0b1220', border: 'none', borderRadius: 0, overflow: 'hidden' }
          : { position: 'relative', width: '100%', height: 520, border: '1px solid var(--dsw-alias-border-subtle, #26466b)', borderRadius: 10, overflow: 'hidden' } },
          // 全屏态下的常驻工具条（缩放/退出全屏）
          fullscreen && h('div', { style: { position: 'absolute', top: 10, right: 10, zIndex: 9991, display: 'flex', gap: 6, alignItems: 'center', background: 'rgba(11,18,32,0.7)', padding: '6px 10px', borderRadius: 8, border: '1px solid #2c4a6e' } },
            h('button', { onClick: () => setScale(s => Math.max(0.5, s - 0.1)), style: btn }, '−'),
            h('span', { style: { fontSize: 12, color: '#dcebff', minWidth: 44, textAlign: 'center' } }, `${Math.round(scale * 100)}%`),
            h('button', { onClick: () => setScale(s => Math.min(4, s + 0.1)), style: btn }, '+'),
            h('button', { onClick: toggleFullscreen, style: { ...btn, background: '#6e2a2a', borderColor: '#a33' } }, t.exitFullscreen),
          ),
          h('canvas', { ref: staticRef, 'data-layer': 'static', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair' },
            onMouseDown: onCanvasMouseDown, onMouseMove: onCanvasMouseMove, onMouseUp: onCanvasMouseUp,
            onMouseLeave: () => { setHoverId(null); panRef.current = null; if (dragging?.id) { setDraggingGhost(null); dragDropRef.current = null; setDropHint(null) } },
            onDoubleClick: onCanvasDoubleClick, onWheel: onCanvasWheel }),
          h('canvas', { ref: animRef, 'data-layer': 'anim', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' } }),
        ),
        // 文件选择浮层（打开流程）
        pickerOpen && h('div', { style: { position: 'fixed', inset: 0, background: 'rgba(4,8,16,0.55)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center' },
          onClick: (e) => { if (e.target === e.currentTarget) setPickerOpen(false) } },
          h('div', { style: { width: 520, maxWidth: '90vw', maxHeight: '70vh', display: 'flex', flexDirection: 'column', background: '#0f1d33', border: '1px solid #2c4a6e', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,0.5)', color: '#dcebff', overflow: 'hidden' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #2c4a6e' } },
              h('span', { style: { fontSize: 13, fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, pickerDir || '选择工作目录'),
              pickerBusy && h('span', { style: { fontSize: 12, color: '#7aa2ff' } }, '…'),
              h('button', { onClick: () => setPickerOpen(false), style: { ...btn, padding: '2px 8px' } }, '×')),
            h('div', { style: { flex: 1, overflowY: 'auto', padding: 8, minHeight: 120 } },
              pickerBusy
                ? h('div', { style: { padding: 20, textAlign: 'center', color: '#7a93b8', fontSize: 13 } }, '正在打开系统目录选择器…')
                : pickerFiles.length === 0
                  ? h('div', { style: { padding: 20, textAlign: 'center', color: '#7a93b8', fontSize: 13 } }, '该目录下暂无 .json 文件')
                  : pickerFiles.map((f) => h('div', {
                      key: f.path,
                      style: { padding: '8px 10px', margin: '2px 0', borderRadius: 6, cursor: 'pointer', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 },
                      onMouseEnter: (e) => { e.currentTarget.style.background = 'rgba(40,80,140,0.35)' },
                      onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent' },
                      onClick: () => openPickedFile(f.path),
                    },
                      h('span', { style: { color: '#67e8f9' } }, '📄'),
                      h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f.name),
                      h('span', { style: { fontSize: 11, color: '#7a93b8', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f.path)))),
            h('div', { style: { padding: '10px 14px', borderTop: '1px solid #2c4a6e', fontSize: 12, color: '#7a93b8' } },
              '选择目录后列出其中的 .json 文件；点击即打开（编辑后「保存」回写原文件）。'))),
        // ── M3 导入浮层：Markdown 候选列表 ──
        importOpen && h('div', { style: { position: 'fixed', inset: 0, background: 'rgba(4,8,16,0.55)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center' },
          onClick: (e) => { if (e.target === e.currentTarget) setImportOpen(false) } },
          h('div', { style: { width: 520, maxWidth: '90vw', maxHeight: '70vh', display: 'flex', flexDirection: 'column', background: '#0f1d33', border: '1px solid #2c4a6e', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,0.5)', color: '#dcebff', overflow: 'hidden' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #2c4a6e' } },
              h('span', { style: { fontSize: 13, fontWeight: 600, flex: 1 } }, importMode === 'md' ? t.impTitle + ' (Markdown)' : t.impScanTitle),
              h('button', { onClick: () => setImportOpen(false), style: { ...btn, padding: '2px 8px' } }, '×')),
            h('div', { style: { flex: 1, overflowY: 'auto', padding: 8, minHeight: 120 } },
              importCandidates.length === 0
                ? h('div', { style: { padding: 20, textAlign: 'center', color: '#7a93b8', fontSize: 13 } }, t.pickerEmpty)
                : importCandidates.map((f) => h('div', {
                    key: f.path,
                    style: { padding: '8px 10px', margin: '2px 0', borderRadius: 6, cursor: 'pointer', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 },
                    onMouseEnter: (e) => { e.currentTarget.style.background = 'rgba(40,80,140,0.35)' },
                    onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent' },
                    onClick: () => confirmImportMd(f.path),
                  },
                    h('span', { style: { color: '#67e8f9' } }, '📄'),
                    h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f.name),
                    h('span', { style: { fontSize: 11, color: '#7a93b8', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, f.path))),
            h('div', { style: { padding: '10px 14px', borderTop: '1px solid #2c4a6e', fontSize: 12, color: '#7a93b8' } }, t.impFrom)))),
        // ── M3 目录扫描预览浮层 ──
        scanOpen && h('div', { style: { position: 'fixed', inset: 0, background: 'rgba(4,8,16,0.55)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center' },
          onClick: (e) => { if (e.target === e.currentTarget) setScanOpen(false) } },
          h('div', { style: { width: 560, maxWidth: '92vw', maxHeight: '75vh', display: 'flex', flexDirection: 'column', background: '#0f1d33', border: '1px solid #2c4a6e', borderRadius: 12, boxShadow: '0 12px 40px rgba(0,0,0,0.5)', color: '#dcebff', overflow: 'hidden' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderBottom: '1px solid #2c4a6e' } },
              h('span', { style: { fontSize: 13, fontWeight: 600, flex: 1 } }, t.impScanTitle),
              h('button', { onClick: () => setScanOpen(false), style: { ...btn, padding: '2px 8px' } }, '×')),
            h('div', { style: { flex: 1, overflowY: 'auto', padding: 10, fontSize: 12, fontFamily: 'monospace', color: '#9fc3e8', whiteSpace: 'pre', lineHeight: 1.5 } },
              renderScanTree(scanPreview, 0)),
            scanWarnings.length > 0 && h('div', { style: { padding: '8px 14px', borderTop: '1px solid #2c4a6e', fontSize: 12, color: '#ffd166' } },
              scanWarnings.slice(0, 5).map((w) => h('div', {}, w))),
            h('div', { style: { padding: '10px 14px', borderTop: '1px solid #2c4a6e', display: 'flex', gap: 8, justifyContent: 'flex-end', fontSize: 12, color: '#7a93b8' } },
              h('button', { onClick: confirmScan, style: { ...btn, background: '#1c5f9e', borderColor: '#2e7cc0' } }, t.impConfirm),
              h('button', { onClick: () => setScanOpen(false), style: btn }, t.impCancel)))),
        // 双击编辑浮层（改名走 Host PATCH，进命令栈可撤销）
        editing && h('div', { style: { marginTop: 6 } },
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h('input', {
              ref: editInputRef,
              defaultValue: doc && findNode(doc, editing)?.label || '',
              style: { ...input, flex: 1 },
              onKeyDown: (e) => {
                if (e.key === 'Enter') {
                  const label = e.target.value.trim()
                  if (label) renameNode(editing, label)
                  setEditing(null)
                }
                if (e.key === 'Escape') setEditing(null)
              },
            }),
            h('button', {
              onClick: () => {
                const value = editInputRef.current?.value
                if (value && value.trim()) renameNode(editing, value.trim())
                setEditing(null)
              }, style: btn,
            }, '完成'),
          ),
        ),
        // 操作指南浮层（面向大众，帮助按钮/自动引导）
        helpOpen && h('div', { style: { position: 'fixed', inset: 0, background: 'rgba(4,8,16,0.6)', zIndex: 9998, display: 'flex', alignItems: 'center', justifyContent: 'center' },
          onClick: (e) => { if (e.target === e.currentTarget) setHelpOpen(false) } },
          h('div', { style: { width: 640, maxWidth: '92vw', maxHeight: '82vh', display: 'flex', flexDirection: 'column', background: '#0f1d33', border: '1px solid #2c4a6e', borderRadius: 12, boxShadow: '0 16px 48px rgba(0,0,0,0.6)', color: '#dcebff', overflow: 'hidden' } },
            h('div', { style: { display: 'flex', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid #2c4a6e' } },
              h('span', { style: { fontSize: 15, fontWeight: 700, flex: 1 } }, t.helpTitle),
              h('button', { onClick: () => setHelpOpen(false), style: { ...btn, padding: '2px 8px' } }, '×')),
            h('div', { style: { flex: 1, overflowY: 'auto', padding: '14px 18px', fontSize: 13, lineHeight: 1.7 } },
              h('p', { style: { margin: '0 0 10px', color: '#7aa2ff' } }, t.helpIntro),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, t.help1), t.help1b),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, t.help2), t.help2b),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, t.help3), t.help3b),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, t.help4), t.help4b),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, t.help5), t.help5b),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, t.help6), t.help6b),
              h('p', { style: { margin: '10px 0 4px', color: '#7a93b8' } }, t.helpColors, h('span', { style: { color: '#ffffff' } }, '●doing'), ' ', h('span', { style: { color: '#ff5d5d' } }, '●blocked'), ' ', h('span', { style: { color: '#ffd166' } }, '●warning'), t.helpColors2),
              h('p', { style: { margin: '8px 0 4px', color: '#7a93b8' } }, t.helpJson),
              h('pre', { style: { background: '#0a1424', border: '1px solid #1c3554', borderRadius: 8, padding: '10px 12px', fontSize: 12, overflowX: 'auto', margin: '4px 0 0', color: '#9fc3e8' } },
                JSON.stringify({ formatVersion: 1, meta: { title: '上线发布会' }, trees: [{ id: 'root', type: 'project', label: '上线发布会', children: [{ id: 'a', type: 'subproject', label: '物料准备' }] }] }, null, 2)),
            ),
            h('div', { style: { padding: '10px 16px', borderTop: '1px solid #2c4a6e', fontSize: 12, color: '#7a93b8' } },
              t.helpTip),
          ),
        ),
        // 删除按钮行
        h('div', { style: { marginTop: 6, fontSize: 12, color: 'var(--dsw-alias-text-tertiary, #556)' } },
          selected && !editing
            ? h('button', { onClick: () => deleteNode(selected), style: { ...btn, background: '#6e2a2a', borderColor: '#a33' } }, t.deleteLabel(findNode(doc, selected)?.label || ''))
            : null),
        // 空文档引导（画布下方提示）
        doc && doc.trees?.length === 0 && !editing && h('div', { style: { marginTop: 8, padding: '12px 16px', textAlign: 'center', color: '#7a93b8', fontSize: 13, border: '1px dashed #2c4a6e', borderRadius: 8 } },
          h('div', {}, t.emptyTitle),
          h('button', { onClick: addNodeClick, style: { ...btn, marginTop: 8, background: '#1c5f9e' } }, t.emptyBtn),
        ),
        // toast
        toast && h('div', { style: { position: 'fixed', bottom: 24, right: 24, background: '#16283f', color: '#dcebff', padding: '8px 14px', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.4)', fontSize: 13, zIndex: 9999 } }, toast),
        // 底部状态行 + 路径输入兜底
        h('div', { style: { marginTop: 8, fontSize: 12, color: 'var(--dsw-alias-text-tertiary, #556)', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', {}, t.helpBottom),
          h('input', {
            value: pathDraft, placeholder: t.pathPlaceholder, style: { ...input, flex: '1 1 200px', minWidth: 200, fontSize: 12, marginLeft: 'auto' },
            onChange: (e) => setPathDraft(e.target.value), onKeyDown: submitPathDraft,
          }),
          path && h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 260, fontSize: 12 } }, path),
        ),
      )
    }

    // ── 工具 helpers ────────────────────────────────────────────
    function findNode(doc, id) {
      if (!doc) return null
      let found = null
      const walk = (nodes) => {
        for (const n of nodes || []) {
          if (n.id === id) { found = n; return }
          walk(n.children)
        }
      }
      walk(doc.trees)
      return found
    }

    // 与 src/schema.js TYPE_MATRIX 对齐（客户端预检；Host 仍权威校验）
    const TYPE_MATRIX_CLIENT = {
      project: ['subproject', 'process', 'task'],
      subproject: ['subproject', 'process', 'task'],
      process: ['process', 'task'],
      task: [],
    }

    // 找节点的父节点（自上而下遍历；顶层 tree 返回 null）
    function parentIdOf(doc, id) {
      if (!doc) return null
      let parentId = null
      const walk = (nodes, pid) => {
        for (const n of nodes || []) {
          if (n.id === id) { parentId = pid; return true }
          if (walk(n.children, n.id)) return true
        }
        return false
      }
      walk(doc.trees, null)
      return parentId
    }

    function truncate(s, max) { return s.length > max ? s.slice(0, max - 1) + '…' : s }

    // 目录扫描预览：渲染成缩进文本树
    function renderScanTree(node, depth) {
      if (!node) return ''
      const pad = '  '.repeat(depth)
      let out = `${pad}${node.type === 'project' ? '📁' : node.type === 'subproject' ? '📂' : '📄'} ${node.label || ''}\n`
      for (const c of node.children || []) out += renderScanTree(c, depth + 1)
      return out
    }

    function roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath()
      ctx.moveTo(x + r, y)
      ctx.arcTo(x + w, y, x + w, y + h, r)
      ctx.arcTo(x + w, y + h, x, y + h, r)
      ctx.arcTo(x, y + h, x, y, r)
      ctx.arcTo(x, y, x + w, y, r)
      ctx.closePath()
    }

    const btn = { padding: '4px 10px', fontSize: 12, cursor: 'pointer', background: '#1a3a5c', color: '#dcebff', border: '1px solid #2c4a6e', borderRadius: 6, whiteSpace: 'nowrap' }
    const input = { padding: '4px 8px', fontSize: 13, background: '#0f1d33', color: '#dcebff', border: '1px solid #2c4a6e', borderRadius: 6 }

    exports.inject = ['slots']
    exports.apply = (ctx) => {
      const dispose = ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'process-tree', order: 100,
        label: () => '项目书',
      }, ProcessTreePanel))
      return () => { if (typeof dispose === 'function') dispose() }
    }
    exports.name = 'dsh-process-tree'
    return module.exports
  },
})