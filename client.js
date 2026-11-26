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
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState, useCallback, useMemo } = React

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
    function measure(node, viewCollapsed) {
      if (!node?.children?.length || viewCollapsed[node.id]) return 1
      return node.children.reduce((s, c) => s + measure(c, viewCollapsed), 0)
    }

    function computeLayout(trees, view) {
      const nodes = new Map()
      let maxDepth = 0, totalWidth = 0
      function place(node, x0, x1, depth, parent) {
        const w = measure(node, view)
        const x = x0 + (x1 - x0) / 2
        const y = PAD + depth * (NODE_H + V_GAP)
        nodes.set(node.id, { x, y, w: NODE_W, h: NODE_H, depth, node, parent })
        maxDepth = Math.max(maxDepth, depth)
        if (node.children?.length && !view[node.id]) {
          const totalW = Math.max(w, 1)
          const step = (x1 - x0) / totalW
          let cx = x0
          for (const child of node.children) {
            const cw = measure(child, view)
            const chX0 = cx; cx += cw * step
            place(child, chX0, cx, depth + 1, node)
          }
        }
      }
      const roots = Array.isArray(trees) ? trees : []
      if (roots.length) {
        totalWidth = roots.reduce((s, t) => s + measure(t, view), 0)
        let cursor = 0
        for (const tree of roots) {
          const tw = measure(tree, view)
          const x0 = PAD + cursor * (NODE_W + H_GAP)
          cursor += tw + H_GAP / NODE_W
          place(tree, x0, x0 + tw * NODE_W, 0, null)
        }
      }
      const width = Math.max(PAD * 2, totalWidth * NODE_W + (roots.length - 1) * H_GAP + PAD * 2)
      const height = PAD * 2 + (maxDepth + 1) * NODE_H + maxDepth * V_GAP
      return { nodes, width, height }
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
      return { color, width, dash: DASH[node?.branchStyle] || null, t }
    }

    function lighten(hex, amount) {
      const m = hex.replace('#', '')
      const mix = (c) => Math.round(c + (255 - c) * amount)
      return `rgb(${mix(parseInt(m.slice(0, 2), 16))}, ${mix(parseInt(m.slice(2, 4), 16))}, ${mix(parseInt(m.slice(4, 6), 16))})`
    }

    function hitTest(layout, px, py, pad) {
      let hit = null
      for (const [id, n] of layout.nodes) {
        if (px >= n.x - n.w / 2 - pad && px <= n.x + n.w / 2 + pad &&
            py >= n.y - n.h / 2 - pad && py <= n.y + n.h / 2 + pad) {
          if (!hit || n.depth >= hit.node.depth) hit = { id, node: n }
        }
      }
      return hit
    }

    // ── 组件 ─────────────────────────────────────────────────────
    function ProcessTreePanel() {
      const staticRef = useRef(null)
      const animRef = useRef(null)
      const [conn, setConn] = useState('未连接')
      const [docId, setDocId] = useState(null)
      const [path, setPath] = useState('')
      const [readOnly, setReadOnly] = useState(false)
      const [doc, setDoc] = useState(null)
      const [view, setView] = useState({}) // collapsed 等
      const viewRef = useRef({})           // 与 view 同步，供布局重算
      const [theme, setTheme] = useState('tech')
      const [scale, setScale] = useState(1)
      const [nodeCount, setNodeCount] = useState(0)
      const [dirty, setDirty] = useState(false)
      const [undoable, setUndoable] = useState(false)
      const [redoable, setRedoable] = useState(false)
      const [toast, setToast] = useState(null)
      const [selected, setSelected] = useState(null) // 节点 id
      const [dragging, setDragging] = useState(null) // {id, dx, dy} 拖拽中的节点
      const dragDropRef = useRef(null)   // { targetId, mode: 'child'|'before'|'after' } 落点提示（ref 避免重渲染）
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
      const storeRef = useRef(null)   // 内存树（编辑状态）
      const regRef = useRef(null)     // { docId, revision }
      const layoutRef = useRef({ nodes: new Map(), width: 0, height: 0 })
      const viewportRef = useRef({ ox: 0, oy: 0 })
      const dirtyRef = useRef(false)

      // API 基址
      const apiBase = useMemo(() => {
        try { return new URL('api/process-tree/', document.baseURI || location.href).toString() }
        catch { return '/api/process-tree/' }
      }, [])

      const notify = (msg) => { setToast(msg); setTimeout(() => setToast(null), 3000) }

      // 画布绘制（静态层）
      const drawStatic = useCallback(() => {
        const canvas = staticRef.current
        if (!canvas || !doc) return
        const ctx = canvas.getContext('2d')
        const t = THEMES[theme] || THEMES.tech
        const { width, height, nodes } = layoutRef.current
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

        // 网格背景
        ctx.strokeStyle = 'rgba(80,140,220,0.06)'
        ctx.lineWidth = 1
        const step = 32
        for (let gx = 0; gx < width; gx += step) {
          ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, height); ctx.stroke()
        }
        for (let gy = 0; gy < height; gy += step) {
          ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(width, gy); ctx.stroke()
        }

        // 枝干（每个子节点一条独立曲线）
        for (const [id, n] of nodes) {
          if (!n.parent) continue
          const st = styleFor(n.node, theme)
          ctx.strokeStyle = st.color
          ctx.lineWidth = st.width
          ctx.setLineDash(st.dash)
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
        if (selected && nodes.has(selected)) {
          const sn = nodes.get(selected).node
          const st = styleFor(sn, theme)
          ctx.shadowColor = st.color
          ctx.shadowBlur = 18
          ctx.strokeStyle = st.color
          ctx.lineWidth = 2.4
          ctx.strokeRect(sn.x - sn.w / 2 - 4, sn.y - sn.h / 2 - 4, sn.w + 8, sn.h + 8)
          ctx.shadowBlur = 0
        }

        // 节点（圆角矩形 + 标签）
        for (const [id, n] of nodes) {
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

          // 标签
          ctx.fillStyle = st.t.label
          ctx.font = '12px system-ui, sans-serif'
          ctx.textBaseline = 'middle'
          const label = String(n.node.label || '')
          ctx.fillText(truncate(label, 20), x + 18, y + n.h / 2, n.w - 24)

          // 折叠按钮（有子节点时）
          if (n.node.children?.length && !view[n.node.id]) {
            ctx.fillStyle = st.t.dimLabel
            ctx.font = '10px system-ui'
            ctx.textAlign = 'right'
            ctx.fillText('−', x + n.w - 10, y + n.h / 2 + 1)
            ctx.textAlign = 'left'
          } else if (n.node.children?.length) {
            ctx.fillStyle = st.t.dimLabel
            ctx.font = '10px system-ui'
            ctx.textAlign = 'right'
            ctx.fillText('+', x + n.w - 10, y + n.h / 2 + 1)
            ctx.textAlign = 'left'
          }
        }

        // 拖拽落点高亮（挂父=绿框 / 排序=蓝线）与幽灵节点
        if (dragging?.id && dropHint) {
          const dn = nodes.get(dropHint.targetId)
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
        if (draggingGhost?.id && nodes.has(draggingGhost.id)) {
          const gn = nodes.get(draggingGhost.id)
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

      // 动画层（折叠/选中脉动）
      const drawAnim = useCallback(() => {
        const canvas = animRef.current
        if (!canvas || !doc) return
        const ctx = canvas.getContext('2d')
        const dpr = window.devicePixelRatio || 1
        const cw = canvas.clientWidth || 600
        const ch = canvas.clientHeight || 400
        canvas.width = Math.max(1, cw * dpr)
        canvas.height = Math.max(1, ch * dpr)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, cw, ch)
        const nodes = layoutRef.current.nodes
        if (!selected || !nodes.has(selected)) return
        const n = nodes.get(selected)
        const t = THEMES[theme] || THEMES.tech
        const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 300)
        ctx.save()
        const { ox, oy } = viewportRef.current
        ctx.translate(ox, oy); ctx.scale(scale, scale)
        // 扫描线
        ctx.strokeStyle = t.glow
        ctx.globalAlpha = 0.3 + 0.4 * pulse
        ctx.lineWidth = 1.5
        ctx.setLineDash([8, 6])
        ctx.strokeRect(n.x - n.w / 2 - 6, n.y - n.h / 2 - 6, n.w + 12, n.h + 12)
        ctx.setLineDash([])
        ctx.restore()
      }, [doc, theme, scale, selected])

      // 初次渲染 + 动画循环
      useEffect(() => {
        drawStatic()
        let raf
        const loop = () => { drawAnim(); raf = requestAnimationFrame(loop) }
        raf = requestAnimationFrame(loop)
        return () => cancelAnimationFrame(raf)
      }, [drawStatic, drawAnim])

      // 连接 Host + 打开示例（M1）
      useEffect(() => {
        fetch(apiBase + 'health')
          .then(r => r.ok ? setConn('Host 已连接') : setConn('Host 未响应'))
          .catch(() => setConn('Host 未响应'))
      }, [apiBase])

      // 首次进入自动弹出操作指南（v2.0 面向大众；sessionStorage 记已看）
      useEffect(() => {
        try {
          const key = 'pt-help-seen-v2'
          if (!sessionStorage.getItem(key)) {
            sessionStorage.setItem(key, '1')
            setHelpOpen(true)
          }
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
            setPath(filePath)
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
            setDocId(data.docId); setPath(''); setReadOnly(false)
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
            computeLayoutFor(data.doc, view)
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
        if (dragging?.id) {
          // 拖拽中：更新幽灵位置 + 实时落点（draggingGhost/dropHint 变化会触发 drawStatic 重绘）
          setDraggingGhost({ id: dragging.id, x: px, y: py })
          const drop = computeDrop(px, py, dragging.id)
          dragDropRef.current = drop
          setDropHint(drop ? { ...drop } : null)
        }
      }, [scale, dragging, computeDrop])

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

      // 渲染
      return h('div', { style: { padding: '8px', fontFamily: 'var(--dsw-alias-font-family, system-ui)', color: 'var(--dsw-alias-text-secondary, #888)' } },
        // 工具栏
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 } },
          h('button', { onClick: startOpenFlow, style: btn }, '打开…'),
          h('button', { onClick: newFile, style: btn }, '新建'),
          h('button', { onClick: addNodeClick, style: { ...btn, background: '#1c5f9e', borderColor: '#2e7cc0' }, disabled: readOnly }, '添加'),
          h('button', { onClick: saveFile, style: { ...btn, background: readOnly ? '#444' : '#1c5f9e' }, disabled: readOnly }, '保存'),
          h('button', { onClick: undo, style: btn, disabled: !undoable }, '撤销'),
          h('button', { onClick: redo, style: btn, disabled: !redoable }, '重做'),
          h('button', { onClick: () => setScale(s => Math.max(0.5, s - 0.1)), style: btn }, '−'),
          h('span', { style: { fontSize: 12 } }, `${Math.round(scale * 100)}%`),
          h('button', { onClick: () => setScale(s => Math.min(2, s + 0.1)), style: btn }, '+'),
          h('select', { value: theme, onChange: e => setTheme(e.target.value), style: btn },
            h('option', { value: 'tech' }, '科技风'),
            h('option', { value: 'neon' }, '霓虹')),
          h('button', { onClick: () => setHelpOpen(true), style: { ...btn, background: '#233', borderColor: '#355' } }, '帮助'),
          h('span', { style: { fontSize: 12, marginLeft: 'auto' } },
            `状态: ${conn} ｜ 节点: ${nodeCount}${dirty ? ' ｜ ●未保存' : ''}`),
        ),
        // 画布（双 canvas）
        h('div', { style: { position: 'relative', width: '100%', height: 520, border: '1px solid var(--dsw-alias-border-subtle, #26466b)', borderRadius: 10, overflow: 'hidden' } },
          h('canvas', { ref: staticRef, 'data-layer': 'static', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair' },
            onMouseDown: onCanvasMouseDown, onMouseMove: onCanvasMouseMove, onMouseUp: onCanvasMouseUp,
            onMouseLeave: () => { setHoverId(null); if (dragging?.id) { setDraggingGhost(null); dragDropRef.current = null; setDropHint(null) } },
            onDoubleClick: onCanvasDoubleClick }),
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
              h('span', { style: { fontSize: 15, fontWeight: 700, flex: 1 } }, '项目书 · 快速上手'),
              h('button', { onClick: () => setHelpOpen(false), style: { ...btn, padding: '2px 8px' } }, '×')),
            h('div', { style: { flex: 1, overflowY: 'auto', padding: '14px 18px', fontSize: 13, lineHeight: 1.7 } },
              h('p', { style: { margin: '0 0 10px', color: '#7aa2ff' } }, '把「项目 → 分项 → 进程」画成发光枝干树，像看思维导图一样管理你的项目计划。'),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, '① 开始'), ' — 点「新建」建空白项目书；或点「打开…」选一个已有的 .json 结构文件'),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, '② 添加'), ' — 选中节点后点「添加」给它加子节点；空白文档点「添加」自动创建「项目」根'),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, '③ 改名'), ' — 双击任意节点直接输入新名称，回车完成'),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, '④ 拖拽'), ' — 按住节点拖到另一个节点：中间=挂为子节点（绿色框），上/下=排在它前/后（蓝色线）'),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, '⑤ 删除'), ' — 选中后点红色「删除」按钮（可撤销）'),
              h('div', { style: { margin: '2px 0' } }, h('b', { style: { color: '#33e0b0' } }, '⑥ 撤销/保存'), ' — 工具栏「撤销/重做」随时后悔；「保存」写回原文件（换行缩进原样保留）'),
              h('p', { style: { margin: '10px 0 4px', color: '#7a93b8' } }, '状态颜色：', h('span', { style: { color: '#ffffff' } }, '●进行中'), ' ', h('span', { style: { color: '#ff5d5d' } }, '●受阻'), ' ', h('span', { style: { color: '#ffd166' } }, '●预警'), ' — 节点上的彩色圆点。'),
              h('p', { style: { margin: '8px 0 4px', color: '#7a93b8' } }, '数据格式（JSON）：'),
              h('pre', { style: { background: '#0a1424', border: '1px solid #1c3554', borderRadius: 8, padding: '10px 12px', fontSize: 12, overflowX: 'auto', margin: '4px 0 0', color: '#9fc3e8' } },
                JSON.stringify({ formatVersion: 1, meta: { title: '上线发布会' }, trees: [{ id: 'root', type: 'project', label: '上线发布会', children: [{ id: 'a', type: 'subproject', label: '物料准备' }] }] }, null, 2)),
            ),
            h('div', { style: { padding: '10px 16px', borderTop: '1px solid #2c4a6e', fontSize: 12, color: '#7a93b8' } },
              '提示：所有编辑先落在内存，点「保存」才写盘；意外关闭可从 .autosave.json 恢复。'),
          ),
        ),
        // 删除按钮行
        h('div', { style: { marginTop: 6, fontSize: 12, color: 'var(--dsw-alias-text-tertiary, #556)' } },
          selected && !editing
            ? h('button', { onClick: () => deleteNode(selected), style: { ...btn, background: '#6e2a2a', borderColor: '#a33' } }, `删除「${findNode(doc, selected)?.label || ''}」`)
            : null),
        // 空文档引导（画布下方提示）
        doc && doc.trees?.length === 0 && !editing && h('div', { style: { marginTop: 8, padding: '12px 16px', textAlign: 'center', color: '#7a93b8', fontSize: 13, border: '1px dashed #2c4a6e', borderRadius: 8 } },
          h('div', {}, '空项目书 — 点「添加」创建第一个项目，或点「打开…」选择已有文件'),
          h('button', { onClick: addNodeClick, style: { ...btn, marginTop: 8, background: '#1c5f9e' } }, '＋ 创建项目根'),
        ),
        // toast
        toast && h('div', { style: { position: 'fixed', bottom: 24, right: 24, background: '#16283f', color: '#dcebff', padding: '8px 14px', borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.4)', fontSize: 13, zIndex: 9999 } }, toast),
        // 底部状态行 + 路径输入兜底
        h('div', { style: { marginTop: 8, fontSize: 12, color: 'var(--dsw-alias-text-tertiary, #556)', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', {}, '双击节点改名 ｜ 单击选中 ｜ 折叠按钮收起 ｜ 保存回写主文件'),
          h('input', {
            value: pathDraft, placeholder: '直接输入 JSON 文件完整路径后回车打开', style: { ...input, flex: '1 1 200px', minWidth: 200, fontSize: 12, marginLeft: 'auto' },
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

    return {
      inject: ['slots'],
      apply(ctx) {
        const dispose = ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'process-tree', order: 100,
          label: () => '项目书',
        }, ProcessTreePanel))
        return () => { if (typeof dispose === 'function') dispose() }
      },
    }
  },
})