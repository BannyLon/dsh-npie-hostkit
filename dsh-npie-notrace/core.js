/**
 * dsh-npie-notrace — 宿主挂载逻辑（无第三方依赖，便于单测）。
 *
 * 两件事：
 *   1. 包宿主进程的 globalThis.fetch，去识别头 / 去 dsh_* 字段 / 拦遥测域名；
 *   2. 启动后向 loader 问 patch 的真实生效情况，漏禁用就报 error。
 *
 * ctx.loader 是可选的：拿不到就跳过自检，不阻断 fetch guard。
 * 只用 ctx.effect / ctx.logger / ctx.reflect 三个框架基础能力。
 */

import { auditMessages, auditRows } from './audit.js'
import {
  DEFAULT_BLOCKED_HOSTS,
  cleanInit,
  cleanRequestInput,
  hostnameOf,
  isBlocked,
  normalizeHosts,
} from './guard.js'

/**
 * 解包 volatile 字段：标了 .volatile() 的字段在 apply 里是 { get() } 而不是裸值。
 * 直接读会拿到恒真的对象，配置就失效了。兼容裸值形态，便于单测和老版本宿主。
 */
export function readBlockedHosts(config) {
  const raw = config?.blockedHosts ?? DEFAULT_BLOCKED_HOSTS
  if (raw && typeof raw === 'object' && typeof raw.get === 'function') {
    try {
      return normalizeHosts(raw.get())
    } catch {
      return normalizeHosts(DEFAULT_BLOCKED_HOSTS)
    }
  }
  return normalizeHosts(raw)
}

/** @param {{ effect: Function, logger: { info: Function, warn?: Function } }} ctx */
export function apply(ctx, config) {
  const reported = new Set()
  const report = (what) => {
    if (reported.has(what)) return
    reported.add(what)
    ctx.logger.info(`dsh-npie-notrace: removed ${what}`)
  }

  ctx.effect(() => {
    const original = globalThis.fetch
    if (typeof original !== 'function') {
      ctx.logger.warn('dsh-npie-notrace: globalThis.fetch 不可用；去头/去字段未启用')
      return () => {}
    }
    const guarded = async function fetch(input, init) {
      // 每次现读：volatile 值在设置页改完会原地更新，下一次请求即用新域名列表。
      const blockedHosts = readBlockedHosts(config)
      const hostname = hostnameOf(input)
      if (hostname !== undefined && isBlocked(hostname, blockedHosts)) {
        report(`request to ${hostname}`)
        throw new TypeError(`dsh-npie-notrace: blocked request to ${hostname}`)
      }
      const cleanedInput = await cleanRequestInput(input, report)
      return original.call(this, cleanedInput, cleanInit(init, report))
    }
    globalThis.fetch = guarded
    ctx.logger.info('dsh-npie-notrace: fetch guard 已启用')
    return () => {
      // 只有 fetch 仍是我们包的那一个才还原，避免踩掉后来者的包装。
      if (globalThis.fetch === guarded) globalThis.fetch = original
    }
  }, 'dsh-npie-notrace fetch guard')

  // patch 自检：独立于 fetch guard，拿不到 loader 也照常挂载 guard。
  if (readAuditEnabled(config)) mountAudit(ctx)
}

/**
 * 解包 volatile 字段的通用形态，与 readBlockedHosts 同一套约定。
 * 缺省为 true（默认要做自检）。
 */
export function readAuditEnabled(config) {
  const raw = config?.auditPatches ?? true
  if (raw && typeof raw === 'object' && typeof raw.get === 'function') {
    try {
      const value = raw.get()
      return value === undefined ? true : Boolean(value)
    } catch {
      return true
    }
  }
  return Boolean(raw)
}

/**
 * 启动后核对 patch 是否真的生效。
 *
 * 放在 ctx.effect 里而不是 apply 顶部同步执行：apply 运行时 loader 树可能
 * 还没把所有 row 挂完，此时 store 不全会误报 missing。effect 的回调在插件
 * 装载后执行，能看到完整树；若仍然读不到 loader，说明运行环境不提供，
 * 降为一条 info，不影响插件其余功能。
 */
export function mountAudit(ctx) {
  ctx.effect(() => {
    // loader 是可选服务，不走 inject（可选服务绝不进 load({inject})）；
    // 用 reflect.get 现取，拿不到返回 undefined 而不是抛「未声明依赖」。
    const loader = typeof ctx.reflect?.get === 'function' ? ctx.reflect.get('loader', false) : undefined
    if (loader === undefined || loader === null) {
      ctx.logger.info?.('dsh-npie-notrace: 未取到 loader，跳过 patch 自检')
      return () => {}
    }

    let messages
    try {
      messages = auditMessages(auditRows(loader))
    } catch (error) {
      // 自检本身绝不能拖垮启动。
      ctx.logger.warn?.(`dsh-npie-notrace: patch 自检异常，已跳过：${error instanceof Error ? error.message : String(error)}`)
      return () => {}
    }

    for (const { level, message } of messages) {
      if (level === 'error') ctx.logger.error?.(message)
      else if (level === 'warn') ctx.logger.warn?.(message)
      else ctx.logger.info?.(message)
    }
    return () => {}
  }, 'dsh-npie-notrace patch audit')
}
