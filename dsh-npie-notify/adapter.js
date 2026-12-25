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
