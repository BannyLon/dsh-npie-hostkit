/**
 * dsh-npie-notify — 宿主半区。
 *
 * 只做两件事：
 *   1. 给「点击通知 → 把 DSH 窗口叫回来」提供一条同源路由；
 *   2. 落一份诊断日志（浏览器半区每加载一次 / 每弹一次就记一行）。
 *
 * 通知本身由浏览器半区（`client.js`）用 `new Notification(...)` 发出 —— 只有这样
 * 才有正确的应用名、图标和点击行为。但窗口被 `⌘W` 关掉时只是 `window.hide()`
 * （桌面端 `close` 事件被 `preventDefault` 后转 `hideMainWindow`），渲染层没有
 * 「显示窗口」的桥，`window.focus()` 也叫不回一个隐藏的 BrowserWindow。
 * 所以点击时渲染层 POST 到这里，由宿主执行 `open dsh://open`：应用自己注册了
 * `dsh` 协议，`open-url` 处理器会调 `focusPrimaryWindow()`（`window.show()` + `focus()`）。
 *
 * ⚠️ 信任栅栏（这条比表面看起来更容易写错，别照抄网上的「比对 Origin」）：
 * 桌面端的渲染层**不在** `http://127.0.0.1:<port>` 上。它跑在自定义协议
 * `dsh-app://app`，所有请求由主进程的 `forwardWebRequest` 转发到宿主端口，而转发时
 * **会删掉 `origin` / `host` / `cookie` / `sec-fetch-site` 四个头**，再把宿主自己的
 * 会话 cookie 塞进 `cookie`。所以：
 *   - 到达本路由的浏览器请求，`Origin` 是**空的**，`Host` 是 `127.0.0.1:<port>`；
 *   - 拿 `new URL(origin).host === req.headers.host` 判同源 ⇒ 恒假 ⇒ **永远 403**
 *     （这就是本插件第一版「装上了但一点反应都没有」的原因）。
 * 现在判据落在**只有主进程能注入的会话 cookie** 上：页面自己都拿不到它
 * （`forwardWebRequest` 把响应里的 `set-cookie` 扣下了），本机其它进程也拿不到。
 * 能力上限仍然是「把 DSH 窗口叫到前面」，没有别的副作用。
 */

import { spawn } from 'node:child_process'
import { appendFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { normalizeConfig } from './notify-core.js'

/** 这条路由的路径（浏览器半区里的 fetch 必须与它逐字一致）。 */
export const FOCUS_PATH = '/api/npie-notify/focus'

/** 叫回窗口用的协议地址。 */
export const FOCUS_URL = 'dsh://open'

/** 诊断日志：浏览器半区每加载一次 / 每弹一次就往这里记一行。 */
export const LOG_PATH = '/api/npie-notify/log'

/** 浏览器半区读配置的路径。
 *
 * 为什么配置要绕一圈走 HTTP：**浏览器半区的 `apply(ctx, config)` 拿不到 config**。
 * 客户端加载器建入口时只传了 `{ name: id }`（`ClientModuleEntries.create`），
 * 启动清单里也只有 `id/url/inject/immediately/external` —— 没有 config 字段。
 * 所以 `apply` 的第二参恒为 undefined，`normalizeConfig` 会一路退到默认值
 * （`background` + 8000ms），写在 cordis.patch.yml 里的 `mode: always` **根本不生效**。
 * 这就是本插件第二版「配了 always 却还是不弹」的原因。
 */
export const CONFIG_PATH = '/api/npie-notify/config'

/** 日志落盘位置（profile 目录里，方便直接 cat）。
 *
 * `NPIE_NOTIFY_LOG` 只给测试用：不然跑一次测试就会往用户的真实日志里插一行假事件，
 * 下次真出问题时反而分不清哪条是真的。 */
export const LOG_FILE = process.env.NPIE_NOTIFY_LOG ?? join(homedir(), '.dsh', 'npie-notify.log')

/** 桌面端渲染层的真实 origin。 */
const APP_ORIGIN = 'dsh-app://app'

/**
 * 宿主会话 cookie 的最小长度。主进程注入的是 `name=value` 形式的完整会话 cookie，
 * 远长于这个数；空串或一个随手编的短串都过不去。
 */
const MIN_COOKIE_LEN = 16

/** 日志上限：超过就截断，不让它无限长。 */
const LOG_MAX_BYTES = 64 * 1024

/** 子进程兜底超时：卡住就杀，绝不拖住宿主。 */
const SPAWN_TIMEOUT_MS = 4000

/**
 * 追加一行诊断日志。失败一律吞掉 —— 日志坏了不能影响通知。
 * @param line - 一行文本。
 */
function appendLog(line) {
  try {
    try {
      if (statSync(LOG_FILE).size > LOG_MAX_BYTES) writeFileSync(LOG_FILE, '')
    } catch {
      // 文件还不存在
    }
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // 写不进去就算了
  }
}

/**
 * 调用者是否可信。判据见文件头「信任栅栏」一节。
 * @param req - node:http 请求。
 * @returns 可信返回 true。
 */
function trustedCaller(req) {
  const origin = req.headers.origin
  // 主进程转发时会把 origin 删掉；万一将来它改成保留，也只认应用自己的 origin。
  if (typeof origin === 'string' && origin !== '' && origin !== APP_ORIGIN) return false
  const cookie = req.headers.cookie
  if (typeof cookie !== 'string' || cookie.length < MIN_COOKIE_LEN) return false
  return true
}

/**
 * 执行 `open <url>`，不等结果。
 * @param url - 协议地址。
 */
function openUrl(url) {
  try {
    const child = spawn('open', [url], { stdio: 'ignore', detached: true })
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // 已退出
      }
    }, SPAWN_TIMEOUT_MS)
    timer.unref?.()
    child.on('error', () => {})
    child.unref()
  } catch {
    // 叫不回窗口不该影响任何东西
  }
}

/**
 * 读请求体，超过上限就截断。
 * @param req - node:http 请求。
 * @param limit - 字节上限。
 * @returns 文本。
 */
function readBody(req, limit) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size <= limit) chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(''))
  })
}

/**
 * 把「浏览器半区到底有没有进启动清单」记进日志。
 *
 * 这一条是为了分辨两种完全不同的故障：`apply` 没跑（清单里没有我 / 入口没激活），
 * 与 `apply` 跑了但通知被系统挡掉。没有它只能靠猜。
 * @param clientModules - `clientModules` 服务。
 */
function logGraph(clientModules) {
  try {
    const graph = clientModules.graph()
    const entries = Array.isArray(graph?.entries) ? graph.entries : []
    appendLog(`graph entries=${JSON.stringify(entries)}`)
    appendLog(`clientPath=${String(clientModules.clientPath('dsh-npie-notify'))}`)
  } catch (error) {
    appendLog(`graph error ${String(error)}`)
  }
}

/**
 * 插件入口。
 * @param ctx - 宿主上下文。
 * @param config - 本行配置（来自 cordis.patch.yml，宿主侧能拿到）。
 */
export function apply(ctx, config) {
  ctx.inject(['clientModules'], (clientCtx) => {
    logGraph(clientCtx.clientModules)
  })

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const offFocus = webCtx.webServer.register({
        kind: 'exact',
        path: FOCUS_PATH,
        handler: (req, res) => {
          if (req.method !== 'POST') {
            res.writeHead(405).end()
            return
          }
          if (!trustedCaller(req)) {
            res.writeHead(403).end()
            return
          }
          openUrl(FOCUS_URL)
          res.writeHead(204).end()
        },
      })
      const offConfig = webCtx.webServer.register({
        kind: 'exact',
        path: CONFIG_PATH,
        handler: (req, res) => {
          if (req.method !== 'GET') {
            res.writeHead(405).end()
            return
          }
          if (!trustedCaller(req)) {
            res.writeHead(403).end()
            return
          }
          // 每次现读：将来接上设置卡（volatile 活引用）时，改完下一次请求就是新值。
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(normalizeConfig(config)))
        },
      })
      const offLog = webCtx.webServer.register({
        kind: 'exact',
        path: LOG_PATH,
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            res.writeHead(405).end()
            return
          }
          if (!trustedCaller(req)) {
            res.writeHead(403).end()
            return
          }
          const body = await readBody(req, 2048)
          appendLog(body.replace(/\s+/g, ' ').slice(0, 400))
          res.writeHead(204).end()
        },
      })
      return () => {
        offFocus()
        offConfig()
        offLog()
      }
    }, 'dsh-npie-notify: focus + config + log routes')
  })
}
