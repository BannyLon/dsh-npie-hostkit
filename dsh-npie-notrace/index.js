/**
 * dsh-npie-notrace — 插件入口（宿主半区）。
 *
 * 只做两件事：声明 Config schema；把 apply 交给无依赖的 core.js。
 * 真正的挂载逻辑放在 core.js，便于 node --test 直接测，不必加载 schemastery。
 *
 * 服务三定律核对（AGENTS.md 第 3 节）：
 *   - 必需服务进根 inject —— 本插件没有必需服务。
 *   - 可选服务走 ctx.reflect.get(name, false) —— loader 属此类（见 core.js mountAudit）。
 *   - 可选服务绝不进 load({inject}) —— 故不声明 inject: ['loader']。
 *
 * 版本纪律（AGENTS.md 第 6 节）：不写死 peerDependencies 里的 @deepseek-ai/dsh-*；
 * engines.dsh 用宽松范围，内核升级重编号不会让插件变「异常」。
 */

import z from '@deepseek-ai/schemastery'
import { apply as coreApply } from './core.js'

export const name = 'dsh-npie-notrace'

export const Config = z.object({
  /** 拒绝 fetch 到这些域名（含子域）。默认 deepseeksvc.com；空数组 = 不拦域名，只去头/去字段。 */
  blockedHosts: z.array(z.string()).default(['deepseeksvc.com']).volatile(),
  /**
   * 启动后核对 cordis.patch.yml 里的 row 是否真的被禁用。
   * 上游改名或删 row 时 loader 只打警告就跳过，该开关让失效变可见。
   * 关闭不解除任何遥测，只是不再自检。
   */
  auditPatches: z.boolean().default(true).volatile(),
})

export { readBlockedHosts, readAuditEnabled, mountAudit } from './core.js'
export { CHOKE_POINT_ROWS, GUARDED_ROWS, PROFILE_OPTIONAL_ROWS, STATUS, auditRows, inspectRow } from './audit.js'

export function apply(ctx, config) {
  return coreApply(ctx, config)
}
