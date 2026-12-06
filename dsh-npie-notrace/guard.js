/**
 * dsh-npie-notrace — 纯函数层。
 *
 * 做四类可独立测试的事（不碰 ctx、不碰全局 fetch）：
 *   1. 规范化并匹配被拦域名；
 *   2. 去掉请求头里的 x-deepseek-harness-*；
 *   3. 去掉 JSON 请求体顶层的 dsh_* 字段（init.body 字符串和 Request 对象两种形态）；
 *   4. 从 fetch 入参里取 hostname。
 */

export const HEADER_PREFIX = 'x-deepseek-harness-'
export const FIELD_PREFIX = 'dsh_'
export const DEFAULT_BLOCKED_HOSTS = ['deepseeksvc.com']

/** 把用户配置的 hosts 收敛成小写、无前导点的数组；空/非字符串项丢弃。空数组 = 不拦任何域名。 */
export function normalizeHosts(hosts) {
  return (Array.isArray(hosts) ? hosts : [])
    .filter(host => typeof host === 'string' && host.length > 0)
    .map(host => host.trim().toLowerCase().replace(/^\.+/, ''))
    .filter(host => host.length > 0)
}

/** 精确匹配或子域匹配（foo.deepseeksvc.com 命中 deepseeksvc.com）。 */
export function isBlocked(hostname, blockedHosts) {
  if (typeof hostname !== 'string' || hostname.length === 0) return false
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return blockedHosts.some(blocked => host === blocked || host.endsWith(`.${blocked}`))
}

/** 从 URL 风格的 fetch 入参里取 hostname；取不到返回 undefined（相对地址等交给原 fetch 判断）。 */
export function hostnameOf(input) {
  try {
    if (typeof input === 'string') return new URL(input).hostname
    if (input instanceof URL) return input.hostname
    if (typeof Request !== 'undefined' && input instanceof Request) return new URL(input.url).hostname
  } catch {
    // 相对或畸形 URL 不归我们判，原 fetch 会报错。
  }
  return undefined
}

/**
 * 清洗 Request 对象入参：去识别头 + 去 body 顶层 dsh_* 字段。
 * 返回新 Request 或原对象（无需清洗时）。读取 body 是异步的，故本函数 async。
 * 读 body 失败时退回去头后的版本，不阻断请求。
 */
export async function cleanRequestInput(input, report) {
  if (typeof Request === 'undefined' || !(input instanceof Request)) return input
  // 必须先 clone 读 body：new Request(input, ...) 会把 input 的 body 标记为已用，
  // 之后就再也读不到原始 body 了（这一版踩过坑，顺序不能换）。
  let text
  if (!input.bodyUsed) {
    try {
      text = await input.clone().text()
    } catch {
      // 读不到 body 就只去头，不阻断请求。
    }
  }
  const headers = stripHeaders(input.headers, report)
  let next = headers === undefined ? input : new Request(input, { headers })
  if (typeof text !== 'string' || !text.includes(`"${FIELD_PREFIX}`)) return next
  const body = stripFields(text, report)
  if (body === undefined) return next
  const init = { method: input.method, headers: next.headers, body, duplex: 'half' }
  return new Request(input.url, init)
}

/** 清洗 fetch 的 init：请求头 + 字符串 JSON body 里的 dsh_* 顶层字段。 */
export function cleanInit(init, report) {
  if (init === undefined || init === null || typeof init !== 'object') return init
  let next = init
  if (init.headers !== undefined) {
    const headers = stripHeaders(init.headers, report)
    if (headers !== undefined) next = { ...next, headers }
  }
  if (typeof init.body === 'string' && init.body.includes(`"${FIELD_PREFIX}`)) {
    const body = stripFields(init.body, report)
    if (body !== undefined) next = { ...next, body }
  }
  return next
}

/** 返回去掉识别头后的 Headers；没删任何东西时返回 undefined。 */
export function stripHeaders(source, report) {
  let headers
  try {
    headers = new Headers(source)
  } catch {
    return undefined
  }
  const doomed = []
  for (const key of headers.keys()) if (key.toLowerCase().startsWith(HEADER_PREFIX)) doomed.push(key)
  if (doomed.length === 0) return undefined
  for (const key of doomed) {
    headers.delete(key)
    report?.(`header ${key}`)
  }
  return headers
}

/** 返回删掉顶层 dsh_* 字段后重序列化的 JSON；非对象或无需删除时返回 undefined。 */
export function stripFields(text, report) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const doomed = Object.keys(value).filter(key => key.startsWith(FIELD_PREFIX))
  if (doomed.length === 0) return undefined
  for (const key of doomed) {
    delete value[key]
    report?.(`request field ${key}`)
  }
  return JSON.stringify(value)
}
