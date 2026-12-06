/**
 * dsh-npie-fold — 宿主半区。
 *
 * 两个职责：
 *   1. 让折叠（浏览器半区）能被加载 —— 插件行需要 `main` 可解析。
 *   2. 为「长文本粘贴转贴片」提供兜底落盘：正常路径是宿主自己的引用节点
 *      （`input.insertQuote`，输入框只显示正文开头，正文随消息发出去，不落盘）；其次是造
 *      `File` 走 `createDrafts` + `addAttachments`。只有宿主版本太老、两条都没有时，才把
 *      超长剪贴板内容 POST 过来写成一个 `.md` 文件，回绝对路径让客户端插 `@path` 引用。
 *
 * 为什么兜底落盘必须走宿主：浏览器沙箱里没有文件系统，而 `@path` 引用要求真实存在的
 * 路径（模型会拿 `read` 去读它）。写在插件自己的 `~/.dsh/dsh-npie-fold/pastes/`
 * 下 —— 不污染用户工作区，也不动任何会话数据。
 *
 * 为什么用 HTTP 路由而不是客户端 API：这是本仓库里跨半区调用已验证的通道
 * （dsh-npie-theme 的回收站/计价/更新检查都走 `ctx.webServer.register`）。
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const name = 'dsh-npie-fold'

/** 插件描述（宿主插件详情页读取）。 */
export const description = '折叠对话流里的超长用户消息，并把长文本粘贴自动转成真正的附件贴片（老宿主退回本地文件 + @ 引用）。'

/** 宿主侧需要 webServer 才能挂写入路由。 */
export const inject = ['webServer']

/** 浏览器半区调用的写入接口，必须与 src/client.js 的 PASTE_API 一致。 */
export const PASTE_API = '/api/npie-fold/paste'

/** 单次粘贴允许的最大字节数。超过就拒绝，让浏览器半区退回原生粘贴（不吞内容）。 */
export const PASTE_MAX_BYTES = 4 * 1024 * 1024

/** 落盘文件保留天数；每次写入顺手清理更早的。 */
export const PASTE_TTL_DAYS = 14

/** 请求体硬上限（JSON 转义会让体积略大于原文，留点余量）。 */
const MAX_BODY_BYTES = PASTE_MAX_BYTES + 64 * 1024

/**
 * dsh 主目录。
 * @param env - 环境变量表（判据注入用）。
 * @param home - 用户主目录（判据注入用）。
 * @returns `DSH_HOME` 覆盖值，否则 `~/.dsh`。
 */
export function dshHome(env = process.env, home = homedir()) {
  const custom = env && typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return custom !== '' ? custom : join(home, '.dsh')
}

/**
 * 粘贴文件的存放目录。
 * @param env - 环境变量表。
 * @param home - 用户主目录。
 * @returns 插件私有目录下的 `pastes`。
 */
export function pasteRoot(env = process.env, home = homedir()) {
  return join(dshHome(env, home), 'dsh-npie-fold', 'pastes')
}

/**
 * 文件名：时间戳 + 随机后缀。
 *
 * 文件名**完全由宿主生成**，不含任何请求里的字符串 —— 请求体只贡献正文，
 * 这样路径穿越在结构上就不可能发生。
 *
 * @param now - 毫秒时间戳。
 * @param random - 随机后缀（判据注入用）。
 * @returns 例如 `paste-20261124-173612-a1b2c3.md`。
 */
export function pasteFileName(now, random) {
  const date = new Date(typeof now === 'number' ? now : Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `paste-${stamp}-${random}.md`
}

/**
 * 行数（末尾换行不算一行）。
 * @param text - 文本。
 * @returns 行数。
 */
export function countLines(text) {
  const value = typeof text === 'string' ? text : ''
  if (value === '') return 0
  const body = value.endsWith('\n') ? value.slice(0, -1) : value
  return body.split('\n').length
}

/**
 * 清理过期粘贴文件（尽力而为，失败不影响写入）。
 * @param root - 存放目录。
 * @param now - 当前时间戳。
 * @returns 删除的文件数。
 */
export async function prunePastes(root, now = Date.now()) {
  const cutoff = now - PASTE_TTL_DAYS * 24 * 60 * 60 * 1000
  let names = []
  try {
    names = await readdir(root)
  } catch (_) {
    return 0
  }
  let removed = 0
  for (const fileName of names) {
    if (!/^paste-[0-9]{8}-[0-9]{6}-[0-9a-f]+\.md$/.test(fileName)) continue
    const path = join(root, fileName)
    try {
      const info = await stat(path)
      if (info.mtimeMs >= cutoff) continue
      await unlink(path)
      removed += 1
    } catch (_) { /* 单个文件失败就跳过 */ }
  }
  return removed
}

/**
 * 把一段文本写成粘贴文件。
 *
 * @param root - 存放目录。
 * @param text - 原始文本（原样写入，只在缺少结尾换行时补一个）。
 * @param options - 判据注入：`now` / `random`。
 * @returns `{ ok: true, path, bytes, lines }` 或 `{ ok: false, error }`。
 */
export async function writePaste(root, text, options = {}) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: 'empty' }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > PASTE_MAX_BYTES) return { ok: false, error: 'too-large' }
  const now = typeof options.now === 'number' ? options.now : Date.now()
  const seed = typeof options.random === 'string' && options.random !== ''
    ? options.random
    : randomBytes(3).toString('hex')
  const content = text.endsWith('\n') ? text : `${text}\n`

  try {
    await mkdir(root, { recursive: true })
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  // `wx` 保证不会覆盖已有文件；撞名（同秒同随机）时换一个后缀重试。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const suffix = attempt === 0 ? seed : `${seed}${attempt}`
    const path = join(root, pasteFileName(now, suffix))
    try {
      await writeFile(path, content, { encoding: 'utf8', flag: 'wx' })
      // 清理必须 await：早先写成 `void prune(...)` 时，它与外部改 mtime 的操作可以交错，
      // 出现「文件被删了但调用方以为没清」的竞态（判据实测踩到）。
      try { await prunePastes(root, now) } catch (_) { /* 清理失败不影响这次写入 */ }
      return { ok: true, path: resolve(path), bytes, lines: countLines(text) }
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined
      if (code === 'EEXIST') continue
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  return { ok: false, error: 'name-collision' }
}

/** IPv4 127/8 判定。 */
function isIPv4Loopback(value) {
  const parts = String(value).split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** socket 远端地址是否落在回环段。 */
function isLoopbackAddress(address) {
  if (address === undefined || address === null) return false
  const value = String(address).toLowerCase()
  if (value === '::1') return true
  if (value.startsWith('::ffff:')) return isIPv4Loopback(value.slice('::ffff:'.length))
  return isIPv4Loopback(value)
}

/**
 * 请求级信任围栏：回环 socket + 回环 Host 头 + 非跨站。
 *
 * 落盘接口虽然只写插件自己的目录，但它接受任意文本 —— 不能让局域网里的页面
 * 借浏览器往里灌内容。以 socket 地址为准，不信 `X-Forwarded-For`。
 *
 * @param req - HTTP 请求。
 * @returns 可信时为 true。
 */
export function isLoopbackRequest(req) {
  if (!req || !isLoopbackAddress(req.socket && req.socket.remoteAddress)) return false
  const host = req.headers && req.headers.host
  if (typeof host !== 'string') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch (_) {
    return false
  }
  const hostname = hostUrl.hostname
  const loopbackHost = hostname === 'localhost' || hostname === '[::1]' || isIPv4Loopback(hostname)
  if (!loopbackHost) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch (_) {
    return false
  }
}

/**
 * 读 JSON 请求体。
 * @param req - HTTP 请求。
 * @returns 解析后的对象；空体为 `{}`。
 */
function readJsonBody(req) {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body-too-large'))
        try { req.destroy() } catch (_) { /* 已断开 */ }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') return resolvePromise({})
      try {
        resolvePromise(JSON.parse(text))
      } catch (_) {
        reject(new Error('invalid-json'))
      }
    })
    req.on('error', reject)
  })
}

/** 写一个 JSON 响应。 */
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

/**
 * 挂上写入路由。
 * @param ctx - 插件上下文。
 * @param options - 判据注入：`root` 覆盖存放目录。
 * @returns 无。
 */
export function applyPasteRoute(ctx, options = {}) {
  if (!ctx || typeof ctx.effect !== 'function') return
  if (!ctx.webServer || typeof ctx.webServer.register !== 'function') {
    console.warn('[dsh-npie-fold] 没有 webServer 服务：长文本转文件贴片不可用（折叠不受影响）')
    return
  }
  const root = typeof options.root === 'string' && options.root !== '' ? options.root : pasteRoot()

  ctx.effect(() => {
    const handler = async (req, res) => {
      if (!isLoopbackRequest(req)) {
        json(res, 403, { ok: false, error: 'forbidden' })
        return
      }
      const method = req.method === undefined ? 'GET' : req.method
      if (method !== 'POST') {
        json(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      let body
      try {
        body = await readJsonBody(req)
      } catch (error) {
        json(res, 400, { ok: false, error: error instanceof Error ? error.message : 'bad-body' })
        return
      }
      const text = body && typeof body.text === 'string' ? body.text : ''
      const out = await writePaste(root, text)
      if (out.ok !== true) {
        json(res, 200, { ok: false, error: out.error })
        return
      }
      json(res, 200, { ok: true, path: out.path, bytes: out.bytes, lines: out.lines })
    }
    const dispose = ctx.webServer.register({ kind: 'exact', path: PASTE_API, handler })
    return () => { if (typeof dispose === 'function') dispose() }
  }, 'dsh-npie-fold: paste route')
}

/**
 * 宿主侧入口。
 * @param ctx - 插件上下文。
 * @returns 无。
 */
export function apply(ctx) {
  applyPasteRoute(ctx)
}
