/**
 * dsh-process-tree — plugin entry (Host half)。
 *
 * M1：装配数据层 + API 路由，挂到 webServer；
 * - `inject` 极简（[]）：webServer 走嵌套 ctx.inject 降级（缺服务只只读+日志，不殉爆）
 * - 数据层（src/schema / parse-json / tree-store / persist）+ 路由（src/routes）已接入
 * - trust fence（src/trust）先于路由；connection 服务延迟绑定
 * - 「打开文件」：files/pick 走 DSH 平台 directoryPicker seam（native 目录框），
 *   files/list 列目录内 .json；两者都只在有 webServer + directoryPicker 时可用
 */
import fs from 'node:fs'
import path from 'node:path'
import { createApiRoutes } from './src/routes.js'

export const name = 'process-tree'

/** 插件数据目录名（相对 DSH_HOME），autosave 等陪跑文件放这里。 */
export const DATA_DIR_NAME = 'process-tree'

export const inject = []

export function apply(ctx, config) {
  const logger = ctx.logger ?? console
  const home = process.env.DSH_HOME ?? process.env.USERPROFILE ?? process.env.HOME ?? '.'
  const dataDir = path.resolve(home, DATA_DIR_NAME)

  try {
    fs.mkdirSync(dataDir, { recursive: true })
  } catch (err) {
    logger.warn?.(`process-tree: cannot create data dir ${dataDir}: ${err.message}`)
  }
  logger.info?.(`process-tree: Host half applied (data dir ${dataDir})`)

  // webServer 走嵌套 fiber：缺失只降级（面板只读 + toast），不拖垮会话
  ctx.inject(['webServer'], (scoped) => {
    const server = scoped.webServer
    // connection 服务延迟绑定：组合可能在插件加载后才发布它
    // rejectionFor 内部直接处理 admit / requestRejection 两代签名
    const api = createApiRoutes({
      dataDir,
      getConnection: () => ctx.get('connection'),
      getDirectoryPicker: () => ctx.get('directoryPicker'),
    })

    scoped.effect(
      () => server.register({ kind: 'prefix', path: '/api/process-tree', handler: api }),
      'process-tree: api routes',
    )
    logger.info?.('process-tree: api mounted at /api/process-tree')
  })

  return () => { /* cleanup: 依赖 scoped.effect 自动处置 */ }
}