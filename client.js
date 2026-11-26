/**
 * dsh-process-tree — browser half (M1 最小槽位验证版)。
 *
 * 目标：证明 `settings.section` 槽位可用（现役插件 dsh-our-free-model 同款机制），
 * 并预留双 canvas 渲染接口（M1 直接上双 canvas：静态层 + 动画层）。
 *
 * 槽位注册机制（官方模板 + 现役插件双重验证）：
 *   window.__ModuleLoader__.load({ id: '<包名>', factory })
 *   factory 返回 { inject: ['slots'], apply(ctx) }
 *   apply 内 ctx.slots.inject('settings.section', () => ctx.slots.register({...}, Panel))
 *
 * 依赖：只使用 DSH Web UI 已提供的 react；不 require 任何 @deepseek-ai 客户端包。
 */
window.__ModuleLoader__.load({
  id: 'dsh-process-tree',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    /**
     * 双 canvas 结构（M1 直接采用）：
     *   静态层  = 枝干/节点/文字，dirty 才重绘（出图位图缓存，M2 补全）
     *   动画层  = 折叠弹簧/脉动/选中扫描线，rAF 逐帧
     * 骨架阶段先用单组件占位，接口已留。
     */
    function ProcessTreePanel() {
      const staticRef = useRef(null)
      const animRef = useRef(null)
      const [status, setStatus] = useState('未连接 Host')
      const [nodeCount, setNodeCount] = useState(0)

      useEffect(() => {
        // M1 骨架：探测 Host 半身是否存活（未来 T3 接入 /api/process-tree/health）
        let alive = false
        try {
          const base = document.baseURI || window.location.href
          const url = new URL('api/process-tree/health', base)
          fetch(url.toString(), { method: 'GET' }).then((res) => {
            alive = res.ok
            setStatus(alive ? 'Host 已连接' : 'Host 未响应（降级只读）')
          }).catch(() => setStatus('Host 未响应（降级只读）'))
        } catch (err) {
          setStatus('无法构造 API 地址')
        }
        return () => { /* cleanup 骨架无资源 */ }
      }, [])

      return h('div', {
        style: {
          padding: '16px',
          fontFamily: 'var(--dsw-alias-font-family, system-ui)',
          color: 'var(--dsw-alias-text-secondary, #888)',
        },
      },
        h('h2', { style: { marginTop: 0, fontSize: 18 } }, '进程树浏览器（M1 骨架占位）'),
        h('div', { style: { display: 'flex', gap: 16, marginBottom: 12 } },
          h('div', {}, '状态：', status),
          h('div', {}, '节点数：', String(nodeCount)),
        ),
        // 双 canvas：静态层 + 动画层（M1 渲染引擎接入后填充）
        h('div', { style: { position: 'relative', width: '100%', height: 480, border: '1px dashed var(--dsw-alias-border-subtle, #333)', borderRadius: 8, overflow: 'hidden' } },
          h('canvas', { ref: staticRef, 'data-layer': 'static', style: { position: 'absolute', inset: 0, width: '100%', height: '100%' } }),
          h('canvas', { ref: animRef, 'data-layer': 'anim', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' } }),
        ),
        h('div', { style: { marginTop: 12, fontSize: 13 } },
          'M1 里程碑：打开本地 JSON 渲染成科技风枝干树、完整编辑、持久化。当前为槽位验证骨架。',
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const dispose = ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'process-tree',
          order: 100, // 设置页各分区排序，靠后不影响现有分区
        }, ProcessTreePanel))
        return () => { if (typeof dispose === 'function') dispose() }
      },
    }
  },
})