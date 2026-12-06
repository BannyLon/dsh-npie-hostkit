/**
 * dsh-npie-notify — 状态机（环境无关，执行层由 ports 注入）。
 *
 * 抽出来只有一个理由：**让状态机能用假执行层真跑**。断言打在「哪几次状态变化会让
 * 通知被调用、内容是什么」，而不是「源码里有没有那句 if」—— 后者答不了
 * 「这段代码跑不跑得到」。
 *
 * 两个触发条件，语义完全不同：
 * 1. **回合结束**：`running` 从 true 变 false。`false → false` 不算（启动、切换、
 *    重连都会产生它）。
 * 2. **在等你操作**：`pendingInteraction` 从「没有」变「有」。这一条以前没有，
 *    后果很严重：DSH 弹出问题卡片/审批卡片之后**回合不会结束**（`running` 一直是
 *    true），于是你人不在电脑前就永远不知道它在等你 —— 而它确实在等。
 */

import { normalizeConfig, shouldNotify, buildMessage, buildInputMessage } from './notify-core.js'

/**
 * 造一个通知器。
 * @param options.config - 插件配置（每次现读，支持热更新）。
 * @param options.ports.isHidden - `() => boolean`，窗口此刻是否不在前台。
 * @param options.ports.notify - `(message) => boolean`，真正发通知。
 * @param options.ports.meta - `(sessionId) => { title?, isSubagent? }`，会话元信息。
 * @param options.ports.trace - `(event, detail) => void`，可选：把每条状态与判据记下来。
 * @param options.now - 时钟，测试可注入。
 * @returns `{ handleStatus, handlePending, reset, calls }`。
 */
export function createNotifier(options) {
  const { config, ports, now = () => Date.now() } = options
  /** sessionId → 本回合开始时刻。存在即「正在跑」。 */
  const started = new Map()
  /** sessionId → 当前挂着的交互形态（`undefined` = 没在等你）。 */
  const pendingKind = new Map()
  /** 观测用：测试读，生产不读。 */
  const calls = { shown: [], inputs: [], errors: [] }

  /**
   * 打点。没注入就什么也不做 —— 追踪是旁路，不能因为它缺失改变行为。
   * @param event - 事件名。
   * @param detail - 附带信息。
   */
  function trace(event, detail) {
    if (typeof ports.trace !== 'function') return
    try {
      ports.trace(event, detail)
    } catch (error) {
      calls.errors.push(error)
    }
  }

  /** 读一次会话元信息，失败退到空对象。 */
  function readMeta(sessionId) {
    try {
      return ports.meta(sessionId) ?? {}
    } catch (error) {
      calls.errors.push(error)
      return {}
    }
  }

  /** 现读一次可见性。取不到按「可见」处理（宁可少弹）。 */
  function readHidden() {
    try {
      return ports.isHidden()
    } catch (error) {
      calls.errors.push(error)
      return false
    }
  }

  /**
   * 一条 running 变化。`running === true` 记起点；`running === false` 且确实记过起点，
   * 才算一个回合结束。
   *
   * 这个函数是**幂等**的：同一条状态重复喂进来不会重复弹（`started` 里删掉之后就
   * 不会再命中）。所以适配层可以每个快照把所有会话都喂一遍。
   * @param sessionId - 会话 id。
   * @param running - 当前是否在跑。
   */
  async function handleStatus(sessionId, running) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    trace('status', { sessionId, running, tracked: started.has(sessionId) })
    if (running === true) {
      if (!started.has(sessionId)) started.set(sessionId, now())
      return
    }
    if (running !== false) return
    if (!started.has(sessionId)) return
    const startedAt = started.get(sessionId)
    started.delete(sessionId)
    await fire(sessionId, Math.max(0, now() - startedAt))
  }

  /**
   * 一条「在等你」的变化。只有「没有 → 有」这一次跳变会弹。
   *
   * 第一次见到某个会话时**只记基线、不弹** —— 否则插件加载那一刻，已经挂着的
   * 卡片会把旧状态当成新事件弹一遍。
   * @param sessionId - 会话 id。
   * @param kind - 交互形态；`undefined` / `null` / 空串表示「没在等你」。
   */
  async function handlePending(sessionId, kind) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    const known = pendingKind.has(sessionId)
    const previous = pendingKind.get(sessionId)
    const next = typeof kind === 'string' && kind !== '' ? kind : undefined
    pendingKind.set(sessionId, next)
    trace('pending', { sessionId, kind: next, previous, known })
    if (!known) return
    if (previous !== undefined || next === undefined) return
    await fireInput(sessionId, next)
  }

  /**
   * 回合结束。全程不抛：通知是旁路能力，不能让它的失败影响别的逻辑。
   * @param sessionId - 会话 id。
   * @param durationMs - 本回合耗时。
   */
  async function fire(sessionId, durationMs) {
    try {
      const cfg = normalizeConfig(config)
      const meta = readMeta(sessionId)
      const decision = shouldNotify({
        mode: cfg.mode,
        durationMs,
        minDurationMs: cfg.minDurationMs,
        isSubagent: meta.isSubagent === true,
        includeSubagents: cfg.includeSubagents,
        hidden: readHidden(),
      })
      trace('decide', { sessionId, durationMs, mode: cfg.mode, ...decision })
      if (!decision.ok) return
      const message = buildMessage({ title: meta.title, durationMs })
      const delivered = ports.notify(message)
      trace('deliver', { title: message.title, delivered: delivered !== false })
      calls.shown.push(message)
    } catch (error) {
      calls.errors.push(error)
    }
  }

  /**
   * 在等你操作。**跳过时长闸**（它没有「太短不值得打扰」这回事），其余闸门照旧。
   * @param sessionId - 会话 id。
   * @param kind - 交互形态。
   */
  async function fireInput(sessionId, kind) {
    try {
      const cfg = normalizeConfig(config)
      if (cfg.notifyOnInput !== true) return
      const meta = readMeta(sessionId)
      const decision = shouldNotify({
        mode: cfg.mode,
        durationMs: 0,
        minDurationMs: cfg.minDurationMs,
        isSubagent: meta.isSubagent === true,
        includeSubagents: cfg.includeSubagents,
        hidden: readHidden(),
        urgent: true,
      })
      trace('decide-input', { sessionId, kind, mode: cfg.mode, ...decision })
      if (!decision.ok) return
      const message = buildInputMessage({ title: meta.title, kind })
      const delivered = ports.notify(message)
      trace('deliver-input', { title: message.title, delivered: delivered !== false })
      calls.inputs.push(message)
    } catch (error) {
      calls.errors.push(error)
    }
  }

  return {
    handleStatus,
    handlePending,
    reset() {
      started.clear()
      pendingKind.clear()
    },
    calls,
  }
}
