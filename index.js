/**
 * dsh-process-tree — plugin entry (Host half).
 *
 * M1 骨架阶段：只做装配，不写逻辑。
 * - `inject` 极简（[]）：webServer 走嵌套 ctx.inject 降级（缺服务只只读+日志，不殉爆）
 * - 数据层（src/schema / parse-json / tree-store / persist）与 API 路由（src/routes）
 *   按里程碑逐个接入；当前 apply 仅解析数据目录并打印装配信息。
 */
import fs from 'node:fs'
import path from 'node:path'

export const name = 'process-tree'

/** 插件数据目录名（相对 DSH_HOME），autosave 等陪跑文件放这里。 */
export const DATA_DIR_NAME = 'process-tree'

export const inject = []

/** 浏览器半身声明在 package.json dsh.client；这里只挂 Host。 */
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

  // M1 骨架：数据层与路由在后续里程碑接入（T2/T3）。
  // webServer 挂载走嵌套 fiber，防止无 web 组合整包 pending：
  // ctx.inject(['webServer'], scoped => { ... server.register({kind:'prefix', path:'/api/process-tree', handler}) })
}