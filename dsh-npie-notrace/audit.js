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
 *   ok: boolean
 * }}
 *   ok 为 true 表示没有「本该禁用却仍启用」的 row。
 *   缺失（missing）不影响 ok：上游删功能是正常演进，只提示不报警。
 */
export function auditRows(loader, ids = GUARDED_ROWS, optionalRows = PROFILE_OPTIONAL_ROWS) {
  const rows = ids.map(id => inspectRow(loader, id, optionalRows))
  const missing = rows.filter(r => r.status === STATUS.MISSING && !r.optional).map(r => r.id)
  const missingOptional = rows.filter(r => r.status === STATUS.MISSING && r.optional).map(r => r.id)
  const enabled = rows.filter(r => r.status === STATUS.ENABLED).map(r => r.id)
  return { rows, missing, enabled, missingOptional, ok: enabled.length === 0 }
}

/**
 * 把自检结果翻译成人能读的告警，交给调用方决定走 logger 的哪一级。
 *
 * 分级依据：漏禁用（enabled）= 隐私风险，最高；缺失（missing）= 未知，
 * 需人工确认但不算故障；可选 row 缺失 = 正常。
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

  if (result.missing.length > 0) {
    out.push({
      level: 'warn',
      message:
        `dsh-npie-notrace: cordis.patch.yml 中的 row 在当前 DSH 里不存在${suffix}：` +
        `${result.missing.join(', ')}。` +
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
