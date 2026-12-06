/**
 * dsh-npie-notify — 纯逻辑层（不碰 DOM / 不碰 Electron / 不碰宿主 API）。
 *
 * 这一层是唯一决定「该不该弹、弹什么」的地方。它在宿主与浏览器两边**同一份源码**：
 * `build.mjs` 会把它原样内联进 `client.js`，所以两边不可能漂移。
 * 所有断言都打在这里 —— 它们能脱离 DSH 真跑。
 */

/** 允许的通知档位。`background` = 仅当窗口不在前台时。 */
export const MODES = ['off', 'background', 'always']

/** 默认配置。 */
export const DEFAULTS = Object.freeze({
  mode: 'background',
  minDurationMs: 8000,
  includeSubagents: false,
  notifyOnInput: true,
})

/** 「在等你」的几种形态 → 文案。未知形态退到通用说法。 */
export const INPUT_LABELS = Object.freeze({
  question: '在等你回答',
  'plan-review': '在等你确认计划',
  approval: '在等你批准操作',
})

/** 未知形态的通用文案。 */
export const INPUT_FALLBACK = '在等你操作'

/**
 * 把外部配置归一成纯值。
 *
 * `.volatile()` 字段在 `apply` 里是 `{ get(), [Symbol.for('cosmokit.volatile.write')] }`
 * 而不是值 —— 裸读拿到对象、对象恒真，`=== false` 永不成立。这里统一解包，
 * 免得调用点各自记一遍。
 * @param raw - 宿主传进来的 config，或 undefined。
 * @returns 补齐默认值后的纯配置。
 */
export function normalizeConfig(raw) {
  const src = raw ?? {}
  const read = (key) => {
    const value = src[key]
    if (typeof value === 'object' && value !== null && typeof value.get === 'function') {
      try {
        return value.get()
      } catch {
        return undefined
      }
    }
    return value
  }
  const mode = read('mode')
  const minDuration = Number(read('minDurationMs'))
  return {
    mode: MODES.includes(mode) ? mode : DEFAULTS.mode,
    minDurationMs: Number.isFinite(minDuration) && minDuration >= 0 ? minDuration : DEFAULTS.minDurationMs,
    includeSubagents: read('includeSubagents') === true,
    // 只有显式写 false 才关掉 —— 默认值是「要弹」。
    notifyOnInput: read('notifyOnInput') !== false,
  }
}

/**
 * 人读的时长。
 * @param ms - 毫秒，负数与非有限值按 0 处理。
 * @returns 例如 `42 秒` / `3 分 12 秒` / `1 小时 5 分`。
 */
export function formatDuration(ms) {
  const total = Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return seconds === 0 ? `${minutes} 分` : `${minutes} 分 ${seconds} 秒`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`
}

/**
 * 是否该弹这条通知。
 *
 * 判据刻意保持「全部输入显式传入」—— 调用方不需要自己再判一遍，也就不会出现
 * 「两处判据各写一遍、结果对不上」。
 *
 * 返回 `{ ok, reason }` 而不是裸布尔：**被哪一道闸挡下必须能说出来**。
 * 第一版返回布尔，结果「没弹」时只能猜是没加载、还是被哪道闸拦了。
 * @param input.mode - 归一后的档位。
 * @param input.durationMs - 本回合实际耗时。
 * @param input.minDurationMs - 低于这个时长不打扰（短问答不值得弹）。
 * @param input.isSubagent - 该会话是否是子代理会话。
 * @param input.includeSubagents - 是否也通知子代理。
 * @param input.hidden - 窗口此刻是否不在前台（`document.visibilityState === 'hidden'`）。
 * @param input.urgent - 「在等你操作」这类：**跳过时长闸**（它没有「太短不值得打扰」这回事）。
 * @returns `{ ok, reason }`：是否该弹，以及判据的名字。
 */
export function shouldNotify(input) {
  const { mode, durationMs, minDurationMs, isSubagent, includeSubagents, hidden, urgent } = input
  if (mode === 'off') return { ok: false, reason: 'mode=off' }
  if (isSubagent === true && includeSubagents !== true) return { ok: false, reason: 'subagent' }
  if (urgent !== true && (!Number.isFinite(durationMs) || durationMs < minDurationMs)) {
    return { ok: false, reason: `too-short ${String(durationMs)}<${String(minDurationMs)}` }
  }
  if (mode === 'always') return { ok: true, reason: urgent === true ? 'urgent+mode=always' : 'mode=always' }
  // background：只有「窗口确实不在前台」才弹。
  // 取不到可见性时按可见处理（宁可少弹，也不要你正看着它的时候被打断）。
  if (hidden !== true) return { ok: false, reason: 'window-visible' }
  return { ok: true, reason: urgent === true ? 'urgent+mode=background+hidden' : 'mode=background+hidden' }
}

/**
 * 拼出「回合完成」通知的三段文案。
 * @param input.title - 会话标题，没有就退到通用文案。
 * @param input.durationMs - 本回合耗时。
 * @returns `{ title, body }`。
 */
export function buildMessage(input) {
  const raw = typeof input?.title === 'string' ? input.title.trim() : ''
  return {
    title: raw === '' ? '回合已完成' : raw,
    body: `已完成 · 用时 ${formatDuration(input?.durationMs)}`,
  }
}

/**
 * 拼出「在等你」通知的文案。
 *
 * 这一类通知带 `requireInteraction`：Chromium 的扩展选项，请求系统把它一直留到用户
 * 点击/关闭，而不是几秒后自动收起。它不影响回合结束那条通知（那条没有这个字段）。
 * @param input.title - 会话标题，没有就退到通用文案。
 * @param input.kind - 交互形态（`question` / `plan-review` / `approval` / 其它）。
 * @returns `{ title, body, requireInteraction }`。
 */
export function buildInputMessage(input) {
  const raw = typeof input?.title === 'string' ? input.title.trim() : ''
  const kind = typeof input?.kind === 'string' ? input.kind : ''
  return {
    title: raw === '' ? 'DSH 在等你' : raw,
    body: INPUT_LABELS[kind] ?? INPUT_FALLBACK,
    requireInteraction: true,
  }
}
