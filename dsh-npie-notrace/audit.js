/**
 * dsh-npie-notrace — patch 生效自检（无第三方依赖，便于单测）。
 *
 * 背景：cordis.patch.yml 按 id 精确禁用 row。上游若改名或删掉某个 row，
 * loader 只打一条 `patch: entry "xxx" not found` 警告就跳过 —— 不报错、
 * 不中断启动。后果是那个遥测项悄悄恢复，而使用者毫不知情。
 *
 * 本模块在插件启动后向 loader 问真实状态，把「缺失」和「没禁用成功」分开：
 *
 *   missing  —— store[id] 不存在。上游改名或删了该 row。未知，需人工确认。
 *   enabled  —— row 存在，但 disabled 求值为 false。真漏了，隐私风险。
 *   disabled —— row 存在且已禁用。正常。
 *
 * 只读：不改任何 row 的配置，不做自动修复。自动补 patch 会把「上游改名」
 * 变成静默猜测，比明确报错更危险。
 */

/**
 * 期望被禁用的 row id，与 cordis.patch.yml 的第一、二层一一对应。
 * 顺序与文件里一致，便于人对照。
 */
export const GUARDED_ROWS = Object.freeze([
  'deepseek-llm-api-extensions',
  'session-log-deepseek',
  'plugin-package-inventory-deepseek',
  'session-telemetry-otel',
  'product-analytics',
  'desktop-product-telemetry',
  'otel',
])

/**
 * 已知在部分 profile 里本就不存在的 row。
 * 纯 CLI profile 没有桌面埋点，缺这些不算问题，降为 info。
 */
export const PROFILE_OPTIONAL_ROWS = Object.freeze([
  'product-analytics',
  'desktop-product-telemetry',
])

/**
 * 扼守型 row：它们本身不发送任何东西，但是所有 OTLP 发送方的共同出口。
 *
 * `session-telemetry-otel`（inject: ["sessions", "otel"]）和
 * `host-product-telemetry-otel`（即 `desktop-product-telemetry` 行，
 * inject: ["otel"]）都必须拿到 `otel` 服务才能装载。
 * 所以禁用 `otel` 这一行，等于把「现在已知的发送方」和「上游将来新增的、
 * 我们还不认识的发送方」一起挡住 —— 这是唯一一层能覆盖未知发送方的保护。
 *
 * 注意：`product-analytics` 是浏览器半区（client: { platform: "web" }），
 * 走 api-gateway 而不走 otel，**不在这个保护伞下**，只能靠它自己那行禁用。
 *
 * 它一旦消失（上游删了或改了名），这层保护就没了：已知发送方仍被各自的行
 * 禁用着，但新发送方不再被兜住。因此缺失时按 error 处理，比普通缺失严重。
 */
export const CHOKE_POINT_ROWS = Object.freeze(['otel'])

export const STATUS = Object.freeze({
  DISABLED: 'disabled',
  ENABLED: 'enabled',
  MISSING: 'missing',
})

/**
 * 读取某 id 的有效 disabled 状态。
 *
 * 用 store[id] 而不是 resolve(id)：resolve 在 id 不存在时直接 throw
 * （`cannot resolve entry ${id}`），自检不该因为「上游改名」就炸掉。
 * 这也是官方 dsh-host-directory-picker-auto 的写法。
 *
 * @returns {{ id: string, status: string, optional: boolean }}
 */
export function inspectRow(loader, id, optionalRows = PROFILE_OPTIONAL_ROWS) {
  const optional = optionalRows.includes(id)
  const entry = loader?.store?.[id]
  if (entry === undefined || entry === null) {
    return { id, status: STATUS.MISSING, optional }
  }
  // disabled 是有效状态：已把父级 group 的禁用算进去，不是只看本行。
  return { id, status: entry.disabled === true ? STATUS.DISABLED : STATUS.ENABLED, optional }
}

/**
 * 全量自检。
 *
 * @returns {{
 *   rows: Array<{id: string, status: string, optional: boolean}>,
 *   missing: string[],
 *   enabled: string[],
 *   missingOptional: string[],
 *   missingChokePoint: string[],
 *   ok: boolean
 * }}
 *   ok 为 true 表示没有「本该禁用却仍启用」的 row。
 *   缺失（missing）不影响 ok：上游删功能是正常演进，只提示不报警。
 *   missingChokePoint 是 missing 里属于扼守型 row 的子集，告警级别为 error。
 */
export function auditRows(loader, ids = GUARDED_ROWS, optionalRows = PROFILE_OPTIONAL_ROWS) {
  const rows = ids.map(id => inspectRow(loader, id, optionalRows))
  const missing = rows.filter(r => r.status === STATUS.MISSING && !r.optional).map(r => r.id)
  const missingOptional = rows.filter(r => r.status === STATUS.MISSING && r.optional).map(r => r.id)
  const enabled = rows.filter(r => r.status === STATUS.ENABLED).map(r => r.id)
  // 扼守型 row 缺失单独成一档：它不发送，但没了它就没有任何一层能兜住新发送方。
  const missingChokePoint = missing.filter(id => CHOKE_POINT_ROWS.includes(id))
  return { rows, missing, enabled, missingOptional, missingChokePoint, ok: enabled.length === 0 }
}

/**
 * 把自检结果翻译成人能读的告警，交给调用方决定走 logger 的哪一级。
 *
 * 分级依据：
 *   enabled          = 正在上报，隐私风险最高  → error
 *   扼守型 row 缺失   = 兜底失效，未来发送方不再被拦 → error
 *   普通 row 缺失     = 上游改名或删功能，需人工确认 → warn
 *   可选 row 缺失     = 正常                      → 不报
 *
 * @returns {Array<{level: 'error'|'warn'|'info', message: string}>}
 */
export function auditMessages(result, { version } = {}) {
  const out = []
  const suffix = version ? `（DSH ${version}）` : ''

  if (result.enabled.length > 0) {
    out.push({
      level: 'error',
      message:
        `dsh-npie-notrace: 以下 row 本该被 patch 禁用，实际仍是启用状态${suffix}：` +
        `${result.enabled.join(', ')}。` +
        '这些遥测可能正在上报，请检查 cordis.patch.yml 是否被后续层覆盖。',
    })
  }

  // 扼守型 row 缺失单独报 error：它不发送任何东西，但它的存在本身是
  // 「挡住未来未知发送方」的唯一保证。消失 = 兜底失效，比普通缺失严重。
  const chokePointMissing = (result.missingChokePoint ?? []).filter(Boolean)
  if (chokePointMissing.length > 0) {
    out.push({
      level: 'error',
      message:
        `dsh-npie-notrace: 扼守型 row 在当前 DSH 里不存在${suffix}：${chokePointMissing.join(', ')}。` +
        '这一行本身不上报任何东西，但它是宿主侧所有 OTLP 发送方的共同出口——' +
        '`session-telemetry-otel` 与 `desktop-product-telemetry` 都 inject 了它。' +
        '已知发送方仍被各自的行禁用着，但上游将来新增的发送方不再被兜住。' +
        '请核对上游是否改名或移除了该 row，并同步更新 cordis.patch.yml。',
    })
  }

  const ordinaryMissing = result.missing.filter(id => !chokePointMissing.includes(id))
  if (ordinaryMissing.length > 0) {
    out.push({
      level: 'warn',
      message:
        `dsh-npie-notrace: cordis.patch.yml 中的 row 在当前 DSH 里不存在${suffix}：` +
        `${ordinaryMissing.join(', ')}。` +
        '上游可能改了名字或移除了该功能；loader 已静默跳过这条 patch，请人工确认。',
    })
  }

  if (result.ok && result.missing.length === 0) {
    out.push({
      level: 'info',
      message: `dsh-npie-notrace: 全部 ${result.rows.length} 条 patch 已生效${suffix}`,
    })
  }

  return out
}
