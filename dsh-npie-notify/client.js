/**
 * dsh-npie-notify — 浏览器半区（由 build.mjs 生成，不要手改）。
 * source-sha1: 4819493ee490d1c4a1475daed275aba6c6561f54
 *
 * 改逻辑请改 notify-core.js / wire.js / adapter.js，然后 node build.mjs。
 */
window.__ModuleLoader__.load({
  id: "dsh-npie-notify",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

  // ── notify-core.js ──
  /**
   * dsh-npie-notify — 纯逻辑层（不碰 DOM / 不碰 Electron / 不碰宿主 API）。
   *
   * 这一层是唯一决定「该不该弹、弹什么」的地方。它在宿主与浏览器两边**同一份源码**：
   * `build.mjs` 会把它原样内联进 `client.js`，所以两边不可能漂移。
   * 所有断言都打在这里 —— 它们能脱离 DSH 真跑。
   */

  /** 允许的通知档位。`background` = 仅当窗口不在前台时。 */
  const MODES = ['off', 'background', 'always']

  /** 默认配置。 */
  const DEFAULTS = Object.freeze({
    mode: 'background',
    minDurationMs: 8000,
    includeSubagents: false,
    notifyOnInput: true,
  })

  /** 「在等你」的几种形态 → 文案。未知形态退到通用说法。 */
  const INPUT_LABELS = Object.freeze({
    question: '在等你回答',
    'plan-review': '在等你确认计划',
    approval: '在等你批准操作',
  })

  /** 未知形态的通用文案。 */
  const INPUT_FALLBACK = '在等你操作'

  /**
   * 把外部配置归一成纯值。
   *
   * `.volatile()` 字段在 `apply` 里是 `{ get(), [Symbol.for('cosmokit.volatile.write')] }`
   * 而不是值 —— 裸读拿到对象、对象恒真，`=== false` 永不成立。这里统一解包，
   * 免得调用点各自记一遍。
   * @param raw - 宿主传进来的 config，或 undefined。
   * @returns 补齐默认值后的纯配置。
   */
  function normalizeConfig(raw) {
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
  function formatDuration(ms) {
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
  function shouldNotify(input) {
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
  function buildMessage(input) {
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
  function buildInputMessage(input) {
    const raw = typeof input?.title === 'string' ? input.title.trim() : ''
    const kind = typeof input?.kind === 'string' ? input.kind : ''
    return {
      title: raw === '' ? 'DSH 在等你' : raw,
      body: INPUT_LABELS[kind] ?? INPUT_FALLBACK,
      requireInteraction: true,
    }
  }

  // ── wire.js ──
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
  function createNotifier(options) {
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

  // ── adapter.js ──
  /**
   * 浏览器适配层：DOM 可见性、系统通知、会话元信息、配置拉取、点击回到窗口。
   *
   * 这个文件由 `build.mjs` 原样内联进 `client.js`，**不经过模板字符串**。
   * 早先它是 `build.mjs` 里的一个模板串，注释里出现反引号就会提前闭合 ——
   * 产物变成一段语法合法的减法链（构建能过、用例全绿、App 起不来）。放进独立文件
   * 就没有这层转义问题了。
   *
   * 约束：不能有 `import` / `export`（要能直接落在 factory 的同一个作用域里），
   * 也不能用 ESM 才有的语法。
   */

  /** 窗口此刻是否不在前台。隐藏 / 最小化 / 被完全遮挡都算。 */
  function isHidden() {
    try {
      return document.visibilityState === 'hidden'
    } catch (_) {
      return false
    }
  }

  /** 当前页面 origin。桌面端是 `dsh-app://app`（不是 127.0.0.1）。 */
  function pageOrigin() {
    try {
      return location.origin
    } catch (_) {
      return ''
    }
  }

  /** 等 `uiSession` 服务出现的宽限期：超时就把「没等到」记进日志。 */
  var UI_SESSION_WAIT_MS = 5000

  /**
   * 读会话元信息：标题用于通知正文，origin 用于过滤子代理。
   * 取不到就退到通用文案 —— 降级要温和，不能因为元信息缺失就不弹。
   */
  function readMeta(ctx, sessionId) {
    try {
      const sessions = ctx.get('sessions')
      if (sessions === undefined || sessions === null) return {}
      const list = sessions.list
      const snapshot = typeof list?.getSnapshot === 'function'
        ? list.getSnapshot()
        : (list !== null && typeof list === 'object' ? list : undefined)
      const entry = snapshot?.byId?.[sessionId]
      if (entry === undefined || entry === null) return {}
      return { title: entry.title, isSubagent: entry.origin === 'subagent' }
    } catch (_) {
      return {}
    }
  }

  /** 诊断打点：把「装上了 / 弹了 / 被谁挡了」记到宿主的一个小日志里，出问题时不用猜。 */
  function beacon(event, detail) {
    try {
      fetch('/api/npie-notify/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: event, detail: detail }),
      }).catch(function () {})
    } catch (_) {}
  }

  /** 把异常压成一行可读文本（日志里只要一行）。 */
  function describeError(error) {
    try {
      if (error === null || error === undefined) return 'unknown'
      if (typeof error === 'string') return error
      var name = typeof error.name === 'string' ? error.name : ''
      var message = typeof error.message === 'string' ? error.message : String(error)
      return (name === '' ? '' : name + ': ') + message
    } catch (_) {
      return 'unprintable'
    }
  }

  /**
   * 生效中的配置。
   *
   * **不能**用 `apply` 的第二参：客户端加载器建入口时只传 `{ name: id }`，
   * 启动清单里也没有 config 字段 —— 所以第二参在真机上恒为 undefined，
   * 一路退到默认值（background + 8000ms），cordis.patch.yml 里写的 `mode` 不生效。
   * 真值从宿主那条同源路由取，取到后原地改写这个对象（`normalizeConfig` 每次现读）。
   */
  var runtimeConfig = { mode: 'background', minDurationMs: 8000, includeSubagents: false, notifyOnInput: true }

  /** 从宿主拉一次配置。失败就沿用旧值 —— 取不到配置不该让通知整个停摆。 */
  function refreshConfig() {
    try {
      fetch('/api/npie-notify/config')
        .then(function (response) {
          return response.ok ? response.json() : undefined
        })
        .then(function (cfg) {
          if (cfg === null || cfg === undefined) return
          runtimeConfig.mode = cfg.mode
          runtimeConfig.minDurationMs = cfg.minDurationMs
          runtimeConfig.includeSubagents = cfg.includeSubagents
          runtimeConfig.notifyOnInput = cfg.notifyOnInput !== false
          beacon('config', runtimeConfig)
        })
        .catch(function (error) {
          beacon('config-error', describeError(error))
        })
    } catch (error) {
      beacon('config-error', describeError(error))
    }
  }

  /**
   * 真正发一条系统通知。点击时把 DSH 窗口叫回来。
   *
   * 这里每一步都打点：Notification 是**安全上下文限定**的 API，桌面端渲染层跑在
   * dsh-app://app（主进程按 standard + secure 注册），所以它应该存在；
   * 但「存在」「有权限」「构造没抛」「真的显示了」是四件不同的事，
   * 只有分别记下来才能分辨「没加载」和「加载了但被系统吞了」。
   */
  function notify(message) {
    if (typeof Notification === 'undefined') {
      beacon('notify-unavailable', { origin: pageOrigin() })
      return false
    }
      beacon('notify', {
        title: message.title,
        permission: String(Notification.permission),
        origin: pageOrigin(),
        requireInteraction: message.requireInteraction === true,
      })
      var notification
      try {
        // `requireInteraction` 是 Chromium 的非标准选项：请求系统把「在等你」的
        // 通知留到用户点击/关闭。macOS 是否照做由系统决定，日志里记下实际传入值，
        // 好区分「插件没传」与「传了但系统忽略」。
        notification = new Notification(message.title, {
          body: message.body,
          requireInteraction: message.requireInteraction === true,
        })
    } catch (error) {
      beacon('notify-threw', describeError(error))
      return false
    }
    notification.onshow = function () {
      beacon('notify-shown', { title: message.title })
    }
    notification.onerror = function (event) {
      beacon('notify-error', describeError(event && event.error ? event.error : event))
    }
    notification.onclick = function () {
      try {
        window.focus()
      } catch (_) {}
      // 窗口被 hide 过时，渲染层没有「显示窗口」的桥；走宿主的一条同源路由，
      // 由它执行 open dsh://open（应用已注册该协议 ⇒ activate ⇒ show + focus）。
      try {
        fetch('/api/npie-notify/focus', { method: 'POST' }).catch(function () {})
      } catch (_) {}
      try {
        notification.close()
      } catch (_) {}
    }
    return true
  }

  /**
   * 插件入口（浏览器半区）。
   * @param ctx - 客户端 Cordis 上下文。
   * @param config - 本行配置（恒为 undefined，见 runtimeConfig 的注释）。
   */
  function apply(ctx, config) {
    // 这行是「客户端半区真的装上了」的唯一凭据：日志里没有它，就说明插件没加载，
    // 而不是「加载了但没弹」。
    beacon('apply', {
      visibility: isHidden() ? 'hidden' : 'visible',
      origin: pageOrigin(),
      hasNotification: typeof Notification !== 'undefined',
      permission: typeof Notification !== 'undefined' ? String(Notification.permission) : 'n/a',
      hasRemote: !!(ctx && ctx.remote),
      // 用来复核「第二参拿不到配置」这个结论：期望它一直是 false。
      hasApplyConfig: config !== undefined && config !== null,
    })
    refreshConfig()
    var notifier = createNotifier({
      config: runtimeConfig,
      ports: {
        isHidden: isHidden,
        notify: notify,
        meta: function (sessionId) {
          return readMeta(ctx, sessionId)
        },
        trace: function (event, detail) {
          beacon('trace-' + event, detail)
        },
      },
    })

    // ── 兜底通道（先装）──────────────────────────────────────────────────────
    // 顺序有讲究：这条是**已经被真机验证过**的那条，先装它，后面新加的通道就算
    // 抛错也带不走它。`handleStatus` 是幂等的，两条通道同时喂不会重复弹。
    var off = ctx.remote.$on('api-session/status', function (sessionId, running) {
      // 回合开始前把配置刷一次：这样「改完配置」在下一个回合就生效，不用重载页面。
      if (running === true) refreshConfig()
      void notifier.handleStatus(sessionId, running)
    })
    beacon('subscribed', { off: typeof off })
    if (typeof off === 'function') {
      ctx.effect(function () {
        return off
      }, 'dsh-npie-notify: 会话状态订阅')
    }

    // ── 主通道：uiSession:sessionStatus ──────────────────────────────────────
    // 这一个源同时给出 `running` 与 `pendingInteraction`，而且它内部已经做过去重
    // （`sameSessionStatus`）。**必须**用它：`api-session/status` 只覆盖 running，
    // 而 DSH 弹出问题/审批卡片时回合并不会结束（running 一直是 true），
    // 于是「它在等你」这件事在 api-session/status 上完全没有信号。
    var uiSessionSeen = false
    try {
      // `sessionStatus` 是独立的 Cordis 服务，服务键从 dsh 0.4.0 起为
      // `uiSession:sessionStatus`（属性访问仍是 `ctx.uiSession.sessionStatus`）。
      // 读它必须在 inject 里声明**全名**：只声明 `uiSession` 时，createTraceable 会抛
      // `cannot get property "uiSession:sessionStatus" without inject`，旧版正是在这里
      // 静默早退，pending 通道一次都没订阅过（回合结束那条兜底通道不受影响）。
      ctx.inject(['uiSession', 'uiSession:sessionStatus'], function (uiCtx) {
        uiSessionSeen = true
        try {
          var status = uiCtx['uiSession:sessionStatus']
          if (!status || typeof status.subscribe !== 'function' || typeof status.getSnapshot !== 'function') {
            beacon('ui-session-shape', {
              keys: uiCtx.uiSession ? Object.keys(uiCtx.uiSession).slice(0, 24) : null,
            })
            return
          }
          var pump = function () {
            var snapshot = status.getSnapshot()
            if (!snapshot || typeof snapshot.forEach !== 'function') return
            snapshot.forEach(function (row, id) {
              if (!row) return
              var pending = row.pendingInteraction
              void notifier.handleStatus(id, row.running)
              void notifier.handlePending(id, pending ? pending.kind : undefined)
            })
          }
          pump()
          var offStatus = status.subscribe(pump)
          beacon('subscribed-ui-session', { off: typeof offStatus })
          if (typeof offStatus === 'function') {
            uiCtx.effect(function () {
              return offStatus
            }, 'dsh-npie-notify: 会话状态（含等你操作）')
          }
        } catch (error) {
          beacon('ui-session-error', describeError(error))
        }
      })
    } catch (error) {
      // ctx.inject 本身不可用（上下文形状变了）也不能让上面那条通道失效。
      beacon('ui-session-error', describeError(error))
    }

    // 等不到 uiSession 时把这件事记下来：否则「服务名在升级后变了」与「这条通道
    // 根本没实现」在日志里长得一模一样，只能靠猜。
    if (typeof setTimeout === 'function') {
      setTimeout(function () {
        if (!uiSessionSeen) beacon('ui-session-missing', { waitedMs: UI_SESSION_WAIT_MS })
      }, UI_SESSION_WAIT_MS)
    }
  }

  exports.apply = apply
  exports.inject = ['remote']

    return module.exports;
  }
});
