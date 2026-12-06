/**
 * dsh-npie-searchx —— 宿主侧 Remote 服务。
 *
 * 把宿主内部 `sessionQuery` 的三种能力暴露给浏览器：
 *   - searchSessions：跨会话全文检索，可翻页，突破浏览器侧 20 条上限；
 *   - searchEvents ：会话内检索（含工具输出），返回命中的 seq/type/time；
 *   - readEvent    ：读取某条事件及前后上下文，用于「定位到具体某一轮」。
 *
 * 骨架来自已实测通过的 dsh-npie-rprobe（TypertRemoteService + @Remote）。
 * 过滤口径照抄官方 dsh-api-session-controller/src/list.ts 的 search()：
 * 只用 listSessions 里「cwd 存在且 origin 不存在」的侧栏可见会话。
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export const name = 'dsh-npie-searchx'
export const description = '会话检索增强：跨会话分页检索、事件级定位、工具输出检索。'
export const inject = ['sessionQuery']

const NS = 'npieSearchX'
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])
const MAX_SESSIONS = 100      // 一次最多回传的会话数
const MAX_EVENTS = 60         // 一次最多回传的事件数
const MAX_PAGES = 3           // 翻页预算：实测 8 页太慢，3 页足够
const SEARCH_BUDGET_MS = 800  // 单次搜索时间预算，超时就返回已有结果
const MAX_SNIPPET = 400       // 片段裁剪

const initializers = []

/** 宿主 Remote 服务。 */
export class NpieSearchXService extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, NS)
    for (const fn of initializers) fn.call(this)
  }

  /** 侧栏可见会话 id 集合。 */
  async visibleIds(signal) {
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined) throw new Error('sessionQuery unavailable')
    const all = await provider.listSessions(signal)
    return new Set(all
      .filter(r => r.header.cwd !== undefined && r.header.origin === undefined)
      .map(r => r.header.id))
  }

  /**
   * 跨会话全文检索，循环 cursor 翻页，最多回传 MAX_SESSIONS 条。
   */
  async searchSessions(request, signal) {
    signal?.throwIfAborted?.()
    const q = typeof request?.query === 'string' ? request.query.trim() : ''
    if (q === '') return { items: [], hasMore: false, count: 0 }
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined) throw new Error('sessionQuery unavailable')

    // 不再预先 listSessions 全量扫描 —— hit.header 自带 cwd/origin，直接判断即可。
    const cap = Math.min(Math.max(1, Number(request.limit) || MAX_SESSIONS), MAX_SESSIONS)
    const deadline = Date.now() + SEARCH_BUDGET_MS
    const items = []
    const seen = new Set()
    let cursor
    let pages = 0
    let hasMore = false

    while (items.length < cap && pages < MAX_PAGES) {
      signal?.throwIfAborted?.()
      if (Date.now() > deadline) { hasMore = true; break }
      pages++
      const page = await provider.searchSessions({
        query: q,
        eventFilters: [
          { kind: 'type', values: [...MESSAGE_TYPES] },
          { kind: 'surface', values: ['current'] },
        ],
        limit: Math.min(cap, 32),
        ...(cursor === undefined ? {} : { cursor }),
      }, { signal })
      for (const hit of (page.items ?? [])) {
        // 侧栏可见性：cwd 存在且无 origin（排除子会话/侧边会话），照抄官方口径。
        const header = hit.header
        if (header === undefined || header.cwd === undefined || header.origin !== undefined) continue
        if (hit.bestMatch?.surface !== 'current') continue
        if (!MESSAGE_TYPES.has(hit.bestMatch?.type)) continue
        if (seen.has(hit.header.id)) continue
        seen.add(hit.header.id)
        items.push({
          sessionId: hit.header.id,
          title: hit.header.title ?? '',
          cwd: hit.header.cwd ?? '',
          updatedAt: Number(hit.header.updatedAt ?? hit.header.time ?? 0),
          snippet: String(hit.bestMatch.snippet ?? '').slice(0, MAX_SNIPPET),
          seq: hit.bestMatch.seq,
          type: hit.bestMatch.type,
          time: hit.bestMatch.time,
        })
        if (items.length >= cap) break
      }
      cursor = page.nextCursor
      if (cursor === undefined || (page.items ?? []).length === 0) break
      if (items.length >= cap) { hasMore = true; break }
    }
    if (cursor !== undefined && items.length < cap) hasMore = true
    return { items, hasMore, count: items.length, pages }
  }

  /** 会话内检索事件（含工具输出），返回可定位的 seq/type/time。 */
  async searchEvents(request, signal) {
    signal?.throwIfAborted?.()
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
    const q = typeof request?.query === 'string' ? request.query.trim() : ''
    if (sessionId === '' || q === '') return { items: [], count: 0 }
    const visible = await this.visibleIds(signal)
    if (!visible.has(sessionId)) return { items: [], count: 0 }
    const provider = this.ctx.get('sessionQuery')
    const cap = Math.min(Math.max(1, Number(request.limit) || MAX_EVENTS), MAX_EVENTS)
    const COUNT_CAP = 500   // 计数上限：用户展开时才跑，但仍不能无限翻页

    let cursor
    let pages = 0
    const items = []
    let total = 0
    let exhausted = false
    // 翻页策略：items 到 cap 后不再收集，但继续翻完以数出 total（封顶 COUNT_CAP）。
    while (!exhausted && total < COUNT_CAP && pages < MAX_PAGES * 4) {
      signal?.throwIfAborted?.()
      pages++
      const page = await provider.searchEvents({
        sessionId,
        query: q,
        limit: Math.min(cap, 20),
        ...(cursor === undefined ? {} : { cursor }),
      }, { signal })
      const hits = page.items ?? []
      total += hits.length
      for (const hit of (page.items ?? [])) {
        if (items.length < cap) items.push({
          seq: hit.seq,
          type: hit.type,
          time: hit.time,
          surface: hit.surface,
          snippet: String(hit.snippet ?? '').slice(0, MAX_SNIPPET),
        })
      }
      cursor = page.nextCursor
      if (cursor === undefined || hits.length === 0) exhausted = true
    }
    return { items, count: items.length, total, hasMore: !exhausted }
  }

  /** 读取某条事件 + 前后上下文，用于「跳到那一轮」。 */
  async readEvent(request, signal) {
    signal?.throwIfAborted?.()
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
    const seq = Number(request?.seq)
    if (sessionId === '' || !Number.isFinite(seq)) return null
    const visible = await this.visibleIds(signal)
    if (!visible.has(sessionId)) return null
    const provider = this.ctx.get('sessionQuery')
    const window = await provider.readEvent({
      sessionId,
      seq,
      before: Math.min(Math.max(0, Number(request.before) || 0), 5),
      after: Math.min(Math.max(0, Number(request.after) || 0), 5),
    }, signal)
    const target = window.target ?? {}
    // SessionEventWindow 没有 before/after 字段 —— 它是 { events, startSeq, endSeq }。
    // 之前读 window.before/after 永远拿到空数组，所以 UI 显示「上下文 0/0」。
    // 按 seq 相对 target 拆成前后两段。
    const brief = (e) => ({ seq: e.seq, type: e.type, time: e.time, surface: e.surface })
    const events = Array.isArray(window.events) ? window.events : []
    // 精确行定位：按宿主 Conversation 的 conversationContextKey(kind, id) 规则，
    // 算出目标事件在 Chat DOM 上的 data-chat-node-key。客户端用它直接 scrollIntoView，
    // 不再只能滚到「轮首」。规则与 dsh-client-ui-conversation/src/client/contract/
    // conversation.ts 的 conversationContextKey 一致：`${kind.length}:${kind}${id}`。
    const anchorKey = anchorKeyForEvent(target)
    return {
      target: brief(target),
      anchorKey,
      before: events.filter(e => e.seq < target.seq).map(brief),
      after: events.filter(e => e.seq > target.seq).map(brief),
    }
  }
}

/** 与宿主 conversationContextKey 相同的拼接规则。 */
export function contextKey(kind, id) {
  return `${kind.length}:${kind}${id}`
}

/**
 * 由完整事件算出它在 Chat 视图里的稳定 node key。
 * 覆盖搜索命中的三类主要事件：tool/call、tool/result、user/message、assistant/message。
 * 其它类型返回 null，调用方降级到轮首定位。
 */
export function anchorKeyForEvent(event) {
  if (event === null || typeof event !== 'object') return null
  const data = event.data
  if (data === null || typeof data !== 'object') return null
  switch (event.type) {
    case 'tool/call':
      return typeof data.callId === 'string' && data.callId !== ''
        ? contextKey('tool-call', data.callId) : null
    case 'tool/result': {
      const callId = data.message?.source?.callId
      return typeof callId === 'string' && callId !== ''
        ? contextKey('tool-call', callId) : null
    }
    case 'user/message':
      return data.id !== undefined ? contextKey('input-message', String(data.id)) : null
    default:
      return null
  }
}

// 标准装饰器 @Remote(name) 的纯 JS 等价。
const decorate = (name) => {
  const d = Remote(name)
  d(NpieSearchXService.prototype[name], {
    kind: 'method', name, private: false, static: false,
    addInitializer(fn) { initializers.push(fn) },
  })
}
decorate('searchSessions')
decorate('searchEvents')
decorate('readEvent')

export function apply(ctx) {
  try {
    new NpieSearchXService(ctx)
    console.info('[dsh-npie-searchx] host Remote registered:', NS)
  } catch (error) {
    console.error('[dsh-npie-searchx] host registration failed:', error)
  }
}
