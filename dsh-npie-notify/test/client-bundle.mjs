/**
 * 浏览器半区**产物**测试：真跑 `client.js`，不是读源码字符串。
 *
 * 这一层要证明的是「加载器把这份 bundle 装上之后，状态真的会变成一条系统通知」——
 * 只断言「源码里出现过 new Notification」答不了这个（本项目有实测教训：
 * 收窄分支永不执行，断言照样全绿）。
 *
 * 四条顺带要守住的契约：
 * - `inject` 必须声明 `remote`（否则 `ctx.remote.$on` 在真机上就是 undefined）；
 * - 产物头部 `source-sha1` 必须与当前源码一致（不重建就跑测试 ⇒ 在给上一版发合格证）；
 * - **配置来自宿主那条路由，不是 `apply` 的第二参**（第二参在真机上恒为 undefined）。
 *   这一条以前写错了：测试给 `apply(ctx, {mode:'always'})` 传配置、断言全绿，
 *   而真机上 `mode` 一直是默认的 `background` —— 断言在给一条走不到的路发合格证；
 * - **「在等你操作」必须也能弹**：DSH 弹问题卡片时回合不会结束，只靠 running 变 false
 *   的话，人不在电脑前就永远不知道它在等。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCES = ['notify-core.js', 'wire.js', 'adapter.js']

/** 宿主那条 config 路由默认返回什么。 */
const DEFAULT_CONFIG = { mode: 'background', minDurationMs: 8000, includeSubagents: false, notifyOnInput: true }

/**
 * 在一个隔离的 vm 上下文里加载 client.js，返回加载器抓到的模块与可注入的桩。
 * @param options.visibility - `document.visibilityState` 的取值。
 * @param options.notification - `ok`（默认）/ `missing`（API 不存在）/ `throws`（构造就抛）。
 * @param options.config - 宿主 config 路由返回的对象。
 * @param options.configFails - 让 config 路由返回 500（模拟取不到配置）。
 * @param options.bundleText - 替换产物文本（反向对照用：把修法改回坏写法）。
 * @returns `{ exports, notifications, fetchCalls, context }`。
 */
function loadBundle(options = {}) {
  const notifications = []
  const fetchCalls = []
  const timers = []
  const kind = options.notification ?? 'ok'
  const served = options.config ?? DEFAULT_CONFIG
  let captured
  const context = {
    document: { visibilityState: options.visibility ?? 'hidden' },
    location: { origin: 'dsh-app://app' },
    fetch: (url, init) => {
      fetchCalls.push({ url, method: init?.method, body: init?.body })
      if (url === '/api/npie-notify/config') {
        if (options.configFails === true) return Promise.resolve({ ok: false, status: 500 })
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ...served }) })
      }
      return Promise.resolve({ ok: true, status: 204 })
    },
    // 定时器只记录下来，由测试决定什么时候触发（真机上它们自己会跑）。
    setTimeout: (fn) => {
      timers.push(fn)
      return timers.length
    },
    clearTimeout: () => {},
    Symbol,
    Object,
    Number,
    Math,
    console,
    JSON,
  }
  if (kind !== 'missing') {
    context.Notification = class {
      static permission = 'granted'

      constructor(title, init) {
        if (kind === 'throws') throw new TypeError('notification blocked')
        this.title = title
        this.body = init?.body
        this.requireInteraction = init?.requireInteraction
        this.onclick = undefined
        this.onshow = undefined
        this.onerror = undefined
        notifications.push(this)
      }

      close() {}
    }
  }
  context.window = {
    __ModuleLoader__: {
      load: (entry) => {
        captured = entry
      },
    },
    focus() {},
  }
  vm.createContext(context)
  vm.runInContext(options.bundleText ?? readFileSync(join(ROOT, 'client.js'), 'utf8'), context, { filename: 'client.js' })
  assert.ok(captured, 'client.js 必须通过 window.__ModuleLoader__.load 注册自己')
  assert.equal(captured.id, 'dsh-npie-notify')
  const exports = captured.factory(() => {
    throw new Error('client.js 不应在加载期 require 任何模块')
  })
  return { exports, notifications, fetchCalls, context, timers }
}

/**
 * `uiSession:sessionStatus` 的替身：一个 Map + 订阅者。
 *
 * 形状照抄 `@deepseek-ai/dsh-client-ui-session-status` 的 `uiSession:sessionStatus`：
 * `{ getSnapshot(): Map<sessionId, {running, pendingInteraction}>, subscribe(fn) }`。
 */
function makeUiSession() {
  const rows = new Map()
  const listeners = new Set()
  const status = {
    getSnapshot: () => new Map(rows),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const publish = () => listeners.forEach((listener) => listener('[test] session status'))
  return {
    service: { sessionStatus: status },
    /** 写一条会话状态并广播。`pending` 传形态字符串或 undefined。 */
    set(id, { running, pending } = {}) {
      rows.set(id, { running, pendingInteraction: pending === undefined ? undefined : { sessionId: id, kind: pending } })
      publish()
    },
    /** 连 `sessionStatus` 都没有的服务（用来测形状漂移时的兜底）。 */
    broken: { somethingElse: true },
  }
}

/** 最小客户端 ctx：`remote.$on` / `get` / `effect` / `inject`。 */
function makeClientCtx({ sessions, uiSession } = {}) {
  let statusHandler
  const ctx = {
    remote: {
      $on: (channel, handler) => {
        if (channel === 'api-session/status') statusHandler = handler
        return () => {}
      },
    },
    get: (name) => (name === 'sessions' ? sessions : undefined),
    effect: (fn) => {
      fn()
    },
    inject: (names, callback) => {
      // 与 Cordis 4.2.2-alpha.3 一致：关联服务键以 `:` 为准，旧点分写法仍静默归一化。
      const normalized = names.map((name) => name.replaceAll('.', ':'))
      if (!normalized.includes('uiSession') || uiSession === undefined) return
      // 按 Cordis 的真实语义收紧：子服务 `uiSession:sessionStatus` 是一个独立服务，
      // 只在 inject 里声明了全名的上下文才能读；旧桩直接把整个对象交出去，
      // 于是「只 inject uiSession」这个真机必挂的写法在测试里全绿（假阴性）。
      const hasStatus = normalized.includes('uiSession:sessionStatus')
      const scopedUiSession = new Proxy(uiSession, {
        get(target, prop) {
          if (prop === 'sessionStatus' && !hasStatus) {
            throw new Error('cannot get property "uiSession:sessionStatus" without inject')
          }
          return Reflect.get(target, prop)
        },
      })
      const scoped = { uiSession: scopedUiSession, effect: (fn) => fn() }
      if (hasStatus) scoped['uiSession:sessionStatus'] = uiSession.sessionStatus
      callback(scoped)
    },
  }
  return { ctx, emitStatus: (id, running) => statusHandler(id, running) }
}

/** 让 `void handleStatus(...)` 与配置拉取里被 await 的链路跑完。 */
async function flush() {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

/**
 * 装上插件并等配置到位 —— 真机上 `apply` 之后也要等一个网络往返才有配置。
 * @param bundle - `loadBundle` 的返回值。
 * @param options.sessions - 会话目录桩。
 * @param options.applyConfig - 故意塞给 `apply` 的第二参（真机上恒为 undefined）。
 * @param options.uiSession - `makeUiSession()` 的返回值，缺省表示这条服务不存在。
 * @returns `{ ctx, emitStatus }`。
 */
async function boot(bundle, options = {}) {
  const client = makeClientCtx({ sessions: options.sessions, uiSession: options.uiSession?.service })
  bundle.exports.apply(client.ctx, options.applyConfig)
  await flush()
  return client
}

/** 把打点请求解析成事件名列表。 */
function beacons(fetchCalls) {
  return fetchCalls
    .filter((call) => call.url === '/api/npie-notify/log')
    .map((call) => {
      try {
        return JSON.parse(call.body).event
      } catch {
        return '<unparsable>'
      }
    })
}

/** 取出某类打点的 detail。 */
function detailOf(fetchCalls, event) {
  const row = fetchCalls
    .filter((call) => call.url === '/api/npie-notify/log')
    .map((call) => JSON.parse(call.body))
    .find((item) => item.event === event)
  return row === undefined ? undefined : row.detail
}

test('产物头部 source-sha1 与当前源码一致（防拿旧产物发合格证）', () => {
  const expected = createHash('sha1')
    .update(SOURCES.map((name) => readFileSync(join(ROOT, name), 'utf8')).join('\n'))
    .digest('hex')
  const bundle = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(bundle, new RegExp(`source-sha1: ${expected}`), '源码改过但没重建 —— 先跑 node build.mjs')
})

test('模块导出 apply 与 inject=remote', () => {
  const { exports } = loadBundle()
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual([...exports.inject], ['remote'])
})

test('running → false 弹一条，标题取会话标题', async () => {
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  const sessions = { list: { getSnapshot: () => ({ byId: { s1: { title: '隐藏左侧栏更多菜单', origin: undefined } } }) } }
  const { emitStatus } = await boot(bundle, { sessions })

  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 0, 'false → false 不是回合结束')

  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 1)
  assert.equal(bundle.notifications[0].title, '隐藏左侧栏更多菜单')
  assert.match(bundle.notifications[0].body, /已完成 · 用时 /)
  assert.equal(bundle.notifications[0].requireInteraction, false, '回合结束通知不该常驻')
})

test('配置来自宿主路由，而不是 apply 的第二参', async () => {
  // 路由说 off，第二参说 always：真机上的第二参是 undefined，所以必须以路由为准。
  const bundle = loadBundle({ config: { mode: 'off', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle, { applyConfig: { mode: 'always', minDurationMs: 0 } })
  const configCalls = () => bundle.fetchCalls.filter((call) => call.url === '/api/npie-notify/config')

  assert.equal(configCalls().length, 1, '装上时必须去宿主取一次配置')
  assert.equal(configCalls()[0].method, undefined, 'GET 不带 method')

  emitStatus('s1', true)
  await flush()
  assert.equal(configCalls().length, 2, '回合开始时再刷一次，改完配置不用重载页面')

  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 0, 'apply 的第二参不该改变行为')
})

test('取不到配置时沿用默认档位（background + 8000ms）而不是崩掉', async () => {
  const bundle = loadBundle({ configFails: true })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  const names = beacons(bundle.fetchCalls)
  assert.ok(names.includes('config-error') === false, '500 不算异常，只是拿不到')
  assert.equal(names.includes('config'), false, '没取到就别假装取到了')
  assert.equal(bundle.notifications.length, 0, '默认 background + 窗口可见 ⇒ 不弹')
})

test('取不到会话元信息时退到通用标题', async () => {
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 1)
  assert.equal(bundle.notifications[0].title, '回合已完成')
})

test('background 档：窗口可见不弹，隐藏才弹', async () => {
  const visible = loadBundle({ visibility: 'visible', config: { mode: 'background', minDurationMs: 0 } })
  const a = await boot(visible)
  a.emitStatus('s1', true)
  a.emitStatus('s1', false)
  await flush()
  assert.equal(visible.notifications.length, 0, '你正看着它，不该被打断')

  const hidden = loadBundle({ visibility: 'hidden', config: { mode: 'background', minDurationMs: 0 } })
  const b = await boot(hidden)
  b.emitStatus('s1', true)
  b.emitStatus('s1', false)
  await flush()
  assert.equal(hidden.notifications.length, 1)
})

test('off 档一条都不弹', async () => {
  const bundle = loadBundle({ config: { mode: 'off', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 0)
})

test('子代理会话默认不弹，includeSubagents 才弹', async () => {
  const sessions = { list: { getSnapshot: () => ({ byId: { sub: { title: '子代理', origin: 'subagent' } } }) } }

  const quiet = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  const a = await boot(quiet, { sessions })
  a.emitStatus('sub', true)
  a.emitStatus('sub', false)
  await flush()
  assert.equal(quiet.notifications.length, 0, '一个任务里起三个子代理，弹三次是噪音')

  const loud = loadBundle({ config: { mode: 'always', minDurationMs: 0, includeSubagents: true } })
  const b = await boot(loud, { sessions })
  b.emitStatus('sub', true)
  b.emitStatus('sub', false)
  await flush()
  assert.equal(loud.notifications.length, 1)
})

test('点击通知会请求宿主的 focus 路由', async () => {
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 1)
  assert.equal(typeof bundle.notifications[0].onclick, 'function', '没有 onclick 就等于点了没反应')
  bundle.notifications[0].onclick()
  await flush()
  assert.deepEqual(
    bundle.fetchCalls
      .filter((call) => call.url === '/api/npie-notify/focus')
      .map((call) => ({ url: call.url, method: call.method })),
    [{ url: '/api/npie-notify/focus', method: 'POST' }],
  )
})

test('装上、取配置、订阅、判据与投递都会打诊断点', async () => {
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  assert.deepEqual(beacons(bundle.fetchCalls), ['apply', 'subscribed', 'config'])

  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  // 回合开始还会再刷一次配置，它的落盘顺序与 trace-status 是竞态 —— 计数单列，序列里剔掉。
  const names = beacons(bundle.fetchCalls)
  assert.equal(names.filter((name) => name === 'config').length, 2, '回合开始要再刷一次配置')
  assert.deepEqual(
    names.filter((name) => name !== 'config').slice(2),
    ['trace-status', 'trace-status', 'trace-decide', 'notify', 'trace-deliver'],
  )
})

test('apply 的诊断点会写明第二参拿不到配置', async () => {
  const bundle = loadBundle()
  await boot(bundle)
  const applied = detailOf(bundle.fetchCalls, 'apply')
  assert.equal(applied.hasApplyConfig, false, '真机上第二参恒为 undefined —— 配置只能走路由')
  assert.equal(applied.origin, 'dsh-app://app')
  assert.equal(applied.hasRemote, true)
})

test('被闸门挡下时日志里说得出是哪一道', async () => {
  const bundle = loadBundle({ visibility: 'visible', config: { mode: 'background', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()

  const decide = detailOf(bundle.fetchCalls, 'trace-decide')
  assert.ok(decide, '必须有一条判据记录')
  assert.equal(decide.ok, false)
  assert.equal(decide.reason, 'window-visible')
  assert.equal(beacons(bundle.fetchCalls).includes('notify'), false)
})

// ── 在等你操作 ────────────────────────────────────────────────────────────

test('pending 出现时弹一条「在等你回答」，且不受时长闸限制', async () => {
  const ui = makeUiSession()
  const sessions = { list: { getSnapshot: () => ({ byId: { s1: { title: '重构通知链路', origin: undefined } } }) } }
  // minDurationMs 给一个巨大的值：回合完成的判定会被它挡住，但「在等你」不该被挡。
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 600_000 } })
  await boot(bundle, { uiSession: ui, sessions })

  ui.set('s1', { running: true })
  await flush()
  assert.equal(bundle.notifications.length, 0, '刚开始跑，没什么可弹的')

  ui.set('s1', { running: true, pending: 'question' })
  await flush()
  assert.equal(bundle.notifications.length, 1, 'DSH 在等你回答 —— 必须弹')
  assert.equal(bundle.notifications[0].title, '重构通知链路')
  assert.equal(bundle.notifications[0].body, '在等你回答')
  assert.equal(bundle.notifications[0].requireInteraction, true, '等你操作通知请求常驻')
  assert.equal(detailOf(bundle.fetchCalls, 'notify').requireInteraction, true)

  const decide = detailOf(bundle.fetchCalls, 'trace-decide-input')
  assert.equal(decide.ok, true)
  assert.equal(decide.reason, 'urgent+mode=always')
})

test('装上时就已经挂着的卡片不弹（只记基线）', async () => {
  const ui = makeUiSession()
  ui.set('s1', { running: true, pending: 'question' })
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  await boot(bundle, { uiSession: ui })
  await flush()
  assert.equal(bundle.notifications.length, 0, '旧状态不该被当成新事件')

  // 但清空之后再出现，就是真事件了。
  ui.set('s1', { running: true })
  await flush()
  ui.set('s1', { running: true, pending: 'approval' })
  await flush()
  assert.equal(bundle.notifications.length, 1)
  assert.equal(bundle.notifications[0].body, '在等你批准操作')
})

test('同一次挂起只弹一次（重复快照不重复打扰）', async () => {
  const ui = makeUiSession()
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  await boot(bundle, { uiSession: ui })

  ui.set('s1', { running: true })
  ui.set('s1', { running: true, pending: 'question' })
  ui.set('s1', { running: true, pending: 'question' })
  ui.set('s1', { running: true, pending: 'question' })
  await flush()
  assert.equal(bundle.notifications.length, 1)
})

test('notifyOnInput=false 时只在回合结束弹', async () => {
  const ui = makeUiSession()
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0, notifyOnInput: false } })
  await boot(bundle, { uiSession: ui })

  ui.set('s1', { running: true })
  ui.set('s1', { running: true, pending: 'question' })
  await flush()
  assert.equal(bundle.notifications.length, 0, '关掉之后不该弹')

  ui.set('s1', { running: false })
  await flush()
  assert.equal(bundle.notifications.length, 1, '回合结束照旧弹')
})

test('子代理的「在等你」默认也不弹', async () => {
  const ui = makeUiSession()
  const sessions = { list: { getSnapshot: () => ({ byId: { sub: { title: '子代理', origin: 'subagent' } } }) } }
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  await boot(bundle, { uiSession: ui, sessions })

  ui.set('sub', { running: true })
  ui.set('sub', { running: true, pending: 'question' })
  await flush()
  assert.equal(bundle.notifications.length, 0)
  assert.equal(detailOf(bundle.fetchCalls, 'trace-decide-input').reason, 'subagent')
})

test('uiSession 形状漂移时留下证据，并保住 running 那条兜底通道', async () => {
  const ui = makeUiSession()
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  const client = makeClientCtx({ uiSession: ui.broken })
  bundle.exports.apply(client.ctx)
  await flush()

  const shape = detailOf(bundle.fetchCalls, 'ui-session-shape')
  assert.ok(shape, '形状不对必须留痕，而不是静默什么都不做')
  assert.deepEqual(shape.keys, ['somethingElse'])

  // 兜底通道还在：api-session/status 仍然能通知回合结束。
  client.emitStatus('s1', true)
  client.emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 1)
})

test('反向对照：inject 退回只声明 uiSession 就不弹（防线不是恒真式）', async () => {
  const source = readFileSync(join(ROOT, 'client.js'), 'utf8')
  const broken = source
    .replace("ctx.inject(['uiSession', 'uiSession:sessionStatus'], function (uiCtx) {", "ctx.inject(['uiSession'], function (uiCtx) {")
    .replace("var status = uiCtx['uiSession:sessionStatus']", "var status = uiCtx.uiSession && uiCtx.uiSession.sessionStatus")
  assert.notEqual(broken, source, '反向对照必须真的把修法改回坏写法')

  const ui = makeUiSession()
  const bundle = loadBundle({ config: { mode: 'always', minDurationMs: 0 }, bundleText: broken })
  const { emitStatus } = await boot(bundle, { uiSession: ui })
  ui.set('s1', { running: true })
  ui.set('s1', { running: true, pending: 'approval' })
  await flush()
  assert.equal(bundle.notifications.length, 0, '旧写法在真实 inject 语义下必须失败')
  assert.ok(beacons(bundle.fetchCalls).includes('ui-session-error'), '失败必须留痕')

  // 只坏这一条通道：api-session/status 的兜底仍能弹回合结束。
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  assert.equal(bundle.notifications.length, 1, '兜底通道不能被带塌')
})

test('等不到 uiSession 时把这件事记下来（否则与「没实现」分不清）', async () => {
  const absent = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  await boot(absent)
  assert.equal(beacons(absent.fetchCalls).includes('ui-session-missing'), false, '宽限期内不该急着下结论')
  absent.timers.forEach((fn) => fn())
  assert.ok(beacons(absent.fetchCalls).includes('ui-session-missing'), '超时必须留痕')

  // 等到了就不该报缺。
  const present = loadBundle({ config: { mode: 'always', minDurationMs: 0 } })
  await boot(present, { uiSession: makeUiSession() })
  present.timers.forEach((fn) => fn())
  assert.equal(beacons(present.fetchCalls).includes('ui-session-missing'), false)
  assert.ok(beacons(present.fetchCalls).includes('subscribed-ui-session'))
})

test('Notification 不存在时留下可读的原因，而不是静默什么都不做', async () => {
  const bundle = loadBundle({ notification: 'missing', config: { mode: 'always', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  const names = beacons(bundle.fetchCalls)
  assert.ok(names.includes('notify-unavailable'), '必须记下「API 不存在」这一种失败')
  assert.equal(names.includes('notify'), false)
})

test('构造 Notification 抛错时记下异常类型', async () => {
  const bundle = loadBundle({ notification: 'throws', config: { mode: 'always', minDurationMs: 0 } })
  const { emitStatus } = await boot(bundle)
  emitStatus('s1', true)
  emitStatus('s1', false)
  await flush()
  const thrown = detailOf(bundle.fetchCalls, 'notify-threw')
  assert.ok(thrown, '构造抛错必须留痕')
  assert.match(thrown, /TypeError: notification blocked/)
})
