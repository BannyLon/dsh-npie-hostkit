/**
 * dsh-npie-searchx —— 宿主侧 Remote 服务。
 *
 * 把宿主检索能力暴露给浏览器：
 *   - searchSessions：跨会话全文检索，可翻页，突破浏览器侧 20 条上限；
 *   - searchEvents ：会话内检索，返回命中的 seq/type/time；
 *   - readEvent    ：读取某条事件及前后上下文，用于「定位到具体某一轮」。
 *
 * 0.4.1 适配：
 *   - 跨会话 / 会话内全文检索改走 `ctx.sessionSearch`（`@deepseek-ai/dsh-session-search`）：
 *     跨会话用 `stream(query, options)`，会话内用 `searchSession(query, options)`。
 *     旧 `sessionQuery.searchSessions` / `sessionQuery.searchEvents` 已在 0.4.1 移除。
 *   - 会话可见性（`listSessions`）与事件窗口（`readEvent`）仍走 `ctx.sessionQuery`。
 *   - 新检索结果按语义字段（prompt / response / thinking / tool-call / tool-result）返回，
 *     这里统一映射回旧的事件类型字符串（user/message、assistant/message、tool/call…）。
 *
 * 骨架来自已实测通过的 dsh-npie-rprobe（TypertRemoteService + @Remote）。
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export const name = 'dsh-npie-searchx'
export const description = '会话检索增强：跨会话分页检索、事件级定位、工具输出检索。'
export const inject = ['sessionQuery']

const NS = 'npieSearchX'
const MAX_SESSIONS = 100      // 一次最多回传的会话数
const MAX_EVENTS = 60         // 一次最多回传的事件数
const COUNT_CAP = 500         // 「命中 N 处」的计数上限
const SEARCH_BUDGET_MS = 800  // 单次跨会话搜索时间预算，超时返回已有结果
const MAX_SNIPPET = 400       // 片段裁剪

/** 0.4.1 语义字段 → 旧事件类型字符串。 */
const FIELD_EVENT_TYPE = {
  'title': 'session/title',
  'prompt': 'user/message',
  'response': 'assistant/message',
  'thinking': 'assistant/message',
  'tool-call': 'tool/call',
  'tool-result': 'tool/result',
}

const initializers = []

/** 语义字段映射为事件类型（未知字段原样返回）。 */
export function eventTypeForField(field) {
  return FIELD_EVENT_TYPE[field] ?? String(field ?? '')
}

/** 宿主 Remote 服务。 */
export class NpieSearchXService extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, NS)
    for (const fn of initializers) fn.call(this)
  }

  /** 侧栏可见会话 id 集合（有 cwd，且不是子会话/侧边会话；0.4.1 起 rewind 子会话也是侧栏行）。 */
  async visibleIds(signal) {
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined) throw new Error('sessionQuery unavailable')
    const all = await provider.listSessions(signal)
    return new Set(all
      .filter(r => r.header.cwd !== undefined
        && (r.header.origin === undefined || r.header.origin === 'rewind'))
      .map(r => r.header.id))
  }

  /** 取可用的全文检索服务与其上限；不可用时抛出，让调用方回退。 */
  searchService() {
    const service = this.ctx.get('sessionSearch')
    if (service === undefined) throw new Error('sessionSearch unavailable')
    const caps = typeof service.capabilities === 'function' ? service.capabilities() : undefined
    if (caps?.enabled === false) throw new Error('sessionSearch disabled')
    const maxLimit = Number(caps?.maxLimit) > 0 ? Number(caps.maxLimit) : MAX_SESSIONS
    return { service, maxLimit }
  }

  /**
   * 跨会话全文检索：走 `ctx.sessionSearch.stream()`，一次请求取回最多 limit 条会话命中。
   * 只在用户消息与助手回复里检索（与旧版 MESSAGE_TYPES 口径一致）。
   */
  async searchSessions(request, signal) {
    signal?.throwIfAborted?.()
    const q = typeof request?.query === 'string' ? request.query.trim() : ''
    if (q === '') return { items: [], hasMore: false, count: 0, pages: 0 }
    const { service, maxLimit } = this.searchService()

    const cap = Math.min(Math.max(1, Number(request.limit) || MAX_SESSIONS), MAX_SESSIONS)
    const limit = Math.min(cap, maxLimit)
    const items = []
    const seen = new Set()
    let pages = 0
    let hasMore = false
    let timedOut = false

    // 时间预算：内核的 stream 懒加载，超时主动中止并返回已收集结果。
    const budget = new AbortController()
    const timer = setTimeout(() => { timedOut = true; budget.abort() }, SEARCH_BUDGET_MS)
    const onAbort = () => budget.abort()
    signal?.addEventListener?.('abort', onAbort, { once: true })

    try {
      const frames = service.stream({
        query: q,
        // 侧栏可见性口径照抄 0.4.1 官方 searchStream：排除子会话/侧边会话与无 cwd 会话。
        origins: [null, 'rewind'],
        requireCwd: true,
        fields: ['prompt', 'response'],
        limit,
      }, { signal: budget.signal, preferContentExcerpt: true })

      for await (const frame of frames) {
        if (frame?.type === 'done') { hasMore = frame.hasMore === true; break }
        if (frame?.type !== 'matches' || !Array.isArray(frame.items)) continue
        pages++
        for (const hit of frame.items) {
          if (items.length >= cap) break
          if (hit === null || typeof hit !== 'object') continue
          // 侧栏可见性兜底：requireCwd 已过滤，这里再挡一次缺失 cwd 的脏数据。
          if (typeof hit.cwd !== 'string' || hit.cwd === '') continue
          const id = String(hit.sessionId ?? '')
          if (id === '' || seen.has(id)) continue
          const match = hit.match ?? {}
          // 只检索了 prompt/response，seq 必然是事件序号；缺 seq 的命中无法定位，丢弃。
          if (match.seq === null || match.seq === undefined) continue
          seen.add(id)
          items.push({
            sessionId: id,
            title: hit.title ?? '',
            cwd: hit.cwd,
            updatedAt: Number(hit.createdAt ?? match.time ?? 0),
            snippet: String(match.snippet ?? '').slice(0, MAX_SNIPPET),
            seq: match.seq,
            type: eventTypeForField(match.field),
            time: match.time,
          })
        }
      }
    } catch (error) {
      // 外部 signal 取消照常抛出；内部时间预算耗尽则返回已有结果并标 hasMore。
      if (!timedOut) throw error
      hasMore = true
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }

    return { items, hasMore, count: items.length, pages }
  }

  /**
   * 会话内检索：走 `ctx.sessionSearch.searchSession()`。
   * 返回可定位的 seq/type/time；items 受请求 limit 限制，total 为内核返回的全部命中数
   * （上限为 min(COUNT_CAP, maxLimit)，默认 100），hasMore 表示还有更多命中。
   */
  async searchEvents(request, signal) {
    signal?.throwIfAborted?.()
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : ''
    const q = typeof request?.query === 'string' ? request.query.trim() : ''
    if (sessionId === '' || q === '') return { items: [], count: 0, total: 0, hasMore: false }
    const visible = await this.visibleIds(signal)
    if (!visible.has(sessionId)) return { items: [], count: 0, total: 0, hasMore: false }
    const { service, maxLimit } = this.searchService()
    const caps = typeof service.capabilities === 'function' ? service.capabilities() : undefined
    const cap = Math.min(Math.max(1, Number(request.limit) || MAX_EVENTS), MAX_EVENTS)
    // 只搜事件字段（排除 title，title 命中没有 seq，无法定位）；内核对未索引字段会忽略。
    const indexed = Array.isArray(caps?.indexedFields) ? caps.indexedFields : undefined
    const fields = indexed === undefined
      ? ['prompt', 'response', 'thinking', 'tool-call', 'tool-result']
      : indexed.filter(field => field !== 'title')
    const countLimit = Math.min(Math.max(cap, COUNT_CAP), maxLimit)

    let result
    try {
      result = await service.searchSession({
        sessionId,
        query: q,
        ...(fields.length > 0 ? { fields } : {}),
        limit: countLimit,
      }, { signal })
    } catch (error) {
      // 会话不在检索存储里：按无命中处理，不让面板报错。
      if (error?.code === 'SESSION_SEARCH_SESSION_NOT_FOUND') {
        return { items: [], count: 0, total: 0, hasMore: false }
      }
      throw error
    }

    const hits = Array.isArray(result?.items) ? result.items : []
    const items = []
    for (const hit of hits) {
      if (items.length >= cap) break
      if (hit === null || typeof hit !== 'object') continue
      if (hit.seq === null || hit.seq === undefined) continue
      items.push({
        seq: hit.seq,
        type: eventTypeForField(hit.field),
        time: hit.time,
        snippet: String(hit.snippet ?? '').slice(0, MAX_SNIPPET),
      })
    }
    return {
      items,
      count: items.length,
      total: hits.filter(hit => hit !== null && typeof hit === 'object' && hit.seq !== null && hit.seq !== undefined).length,
      hasMore: result?.hasMore === true,
    }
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
    // 按 seq 相对 target 拆成前后两段。
    const brief = (e) => ({ seq: e.seq, type: e.type, time: e.time })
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
