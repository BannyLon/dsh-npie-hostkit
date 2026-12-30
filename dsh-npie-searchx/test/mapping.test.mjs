/**
 * mapping.test.mjs —— 0.4.1 sessionSearch 迁移护栏。
 *
 * 0.4.1 移除了 sessionQuery.searchSessions / searchEvents，改为 ctx.sessionSearch：
 *   - 跨会话：stream(query, options) → matches/done 帧，命中形状 SessionSearchSessionHit
 *   - 会话内：searchSession(query, options) → { items: SessionSearchMatch[], hasMore, complete }
 * 本测试钉住：请求参数、字段映射（field → 事件类型）、cap/hasMore、以及服务缺失时的行为。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { NpieSearchXService, eventTypeForField } from '../index.js'

function makeContext({ searchSearch, streamImpl, capabilities, sessions } = {}) {
  const ctx = new Context()
  ctx.provide('typertGateway', {})
  ctx.provide('remoteAccess', {})
  ctx.provide('sessionQuery', {
    async listSessions() {
      return sessions ?? [
        { header: { id: 's1', cwd: '/p1', origin: undefined } },
        { header: { id: 's2', cwd: '/p2', origin: 'rewind' } },
        { header: { id: 'sub', cwd: '/p1', origin: 'subagent' } },
        { header: { id: 'side', cwd: '/p1', origin: 'side' } },
        { header: { id: 'nocwd', origin: undefined } },
      ]
    },
  })
  if (searchSearch !== undefined || streamImpl !== undefined || capabilities !== undefined) {
    ctx.provide('sessionSearch', {
      capabilities: capabilities ?? (() => ({ enabled: true, indexedFields: ['title', 'prompt', 'response', 'tool-call'], maxLimit: 100 })),
      async *stream(query, options) {
        if (streamImpl === undefined) { yield { type: 'done', hasMore: false, complete: true }; return }
        yield* streamImpl(query, options)
      },
      searchSession: searchSearch ?? (async () => ({ sessionId: 's1', items: [], hasMore: false, complete: true })),
    })
  }
  return ctx
}

async function serviceOf(ctx) {
  let svc = null
  ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
  await new Promise(r => setTimeout(r, 100))
  assert.ok(svc !== null, '服务实例化成功')
  return svc
}

const hit = (overrides = {}) => ({
  sessionId: 's1', title: '会话一', cwd: '/p1', createdAt: 111,
  match: { field: 'response', seq: 5, time: 222, snippet: '片段', highlights: [] },
  ...overrides,
})

test('eventTypeForField：0.4.1 语义字段映射回旧事件类型', () => {
  assert.equal(eventTypeForField('prompt'), 'user/message')
  assert.equal(eventTypeForField('response'), 'assistant/message')
  assert.equal(eventTypeForField('thinking'), 'assistant/message')
  assert.equal(eventTypeForField('tool-call'), 'tool/call')
  assert.equal(eventTypeForField('tool-result'), 'tool/result')
  assert.equal(eventTypeForField('title'), 'session/title')
  assert.equal(eventTypeForField('unknown'), 'unknown')
})

test('searchSessions：走 sessionSearch.stream，请求参数符合 0.4.1 官方口径', async () => {
  let seenQuery = null
  let seenOptions = null
  const ctx = makeContext({
    streamImpl: function* (query, options) {
      seenQuery = query
      seenOptions = options
      yield { type: 'matches', items: [hit()] }
      yield { type: 'done', hasMore: false, complete: true }
    },
  })
  const svc = await serviceOf(ctx)
  const result = await svc.searchSessions({ query: '  报错  ', limit: 60 })
  assert.equal(seenQuery.query, '报错', '查询词 trim 后传给内核')
  assert.deepEqual(seenQuery.origins, [null, 'rewind'], '侧栏可见性口径：顶层会话 + rewind 子会话')
  assert.equal(seenQuery.requireCwd, true)
  assert.deepEqual(seenQuery.fields, ['prompt', 'response'], '与旧 MESSAGE_TYPES 口径一致')
  assert.equal(seenQuery.limit, 60)
  assert.equal(seenOptions.preferContentExcerpt, true)
  assert.equal(result.count, 1)
  assert.equal(result.pages, 1)
  assert.equal(result.hasMore, false)
  const item = result.items[0]
  assert.deepEqual(item, {
    sessionId: 's1', title: '会话一', cwd: '/p1', updatedAt: 111,
    snippet: '片段', seq: 5, type: 'assistant/message', time: 222,
  })
})

test('searchSessions：上限夹到 maxLimit，cap 截断后 done.hasMore 决定 hasMore', async () => {
  let seenQuery = null
  const ctx = makeContext({
    capabilities: () => ({ enabled: true, indexedFields: ['prompt', 'response'], maxLimit: 2 }),
    streamImpl: function* (query) {
      seenQuery = query
      yield {
        type: 'matches',
        items: [
          hit({ sessionId: 'a' }), hit({ sessionId: 'b' }),
        ],
      }
      yield { type: 'done', hasMore: true, complete: true }
    },
  })
  const svc = await serviceOf(ctx)
  const result = await svc.searchSessions({ query: 'x', limit: 100 })
  assert.equal(seenQuery.limit, 2, '请求 limit 被 maxLimit 夹住')
  assert.equal(result.count, 2)
  assert.equal(result.hasMore, true, 'done.hasMore 透传')
})

test('searchSessions：缺 cwd 或重复会话的命中被过滤，超过 cap 的命中不再收集', async () => {
  const ctx = makeContext({
    streamImpl: function* () {
      yield {
        type: 'matches',
        items: [
          hit({ sessionId: 'nocwd', cwd: undefined }),
          hit({ sessionId: 'a' }),
          hit({ sessionId: 'a' }),
          hit({ sessionId: 'b' }),
          hit({ sessionId: 'c' }),
        ],
      }
      yield { type: 'done', hasMore: true, complete: true }
    },
  })
  const svc = await serviceOf(ctx)
  const result = await svc.searchSessions({ query: 'x', limit: 2 })
  assert.deepEqual(result.items.map(i => i.sessionId), ['a', 'b'])
  assert.equal(result.count, 2)
  assert.equal(result.hasMore, true)
})

test('searchSessions：空查询不触达内核', async () => {
  let called = 0
  const ctx = makeContext({
    streamImpl: function* () { called++; yield { type: 'done', hasMore: false, complete: true } },
  })
  const svc = await serviceOf(ctx)
  const result = await svc.searchSessions({ query: '   ' })
  assert.deepEqual(result, { items: [], hasMore: false, count: 0, pages: 0 })
  assert.equal(called, 0)
})

test('searchSessions：sessionSearch 缺失或禁用时抛出，让调用方回退', async () => {
  const missing = await serviceOf(makeContext())
  await assert.rejects(() => missing.searchSessions({ query: 'x' }), /sessionSearch unavailable/)
  const disabled = await serviceOf(makeContext({
    capabilities: () => ({ enabled: false, indexedFields: [], maxLimit: 100 }),
  }))
  await assert.rejects(() => disabled.searchSessions({ query: 'x' }), /sessionSearch disabled/)
})

test('searchSessions：stream 抛错时向上传播（时间预算外）', async () => {
  const ctx = makeContext({
    streamImpl: function* () { throw new Error('index failed') },
  })
  const svc = await serviceOf(ctx)
  await assert.rejects(() => svc.searchSessions({ query: 'x' }), /index failed/)
})

test('searchEvents：走 sessionSearch.searchSession，映射字段并透传 hasMore', async () => {
  let seenRequest = null
  const ctx = makeContext({
    searchSearch: async (request) => {
      seenRequest = request
      return {
        sessionId: 's1',
        items: [
          { field: 'tool-call', seq: 3, time: 30, snippet: 'tool call', highlights: [] },
          { field: 'thinking', seq: 4, time: 40, snippet: '思考', highlights: [] },
        ],
        hasMore: true,
        complete: true,
      }
    },
  })
  const svc = await serviceOf(ctx)
  const result = await svc.searchEvents({ sessionId: 's1', query: 'tool', limit: 60 })
  assert.equal(seenRequest.sessionId, 's1')
  assert.equal(seenRequest.query, 'tool')
  assert.equal(seenRequest.limit, 100, '计数请求取 min(max(cap, COUNT_CAP), maxLimit)')
  assert.deepEqual(seenRequest.fields, ['prompt', 'response', 'tool-call'], '排除未索引字段与 title')
  assert.deepEqual(result.items, [
    { seq: 3, type: 'tool/call', time: 30, snippet: 'tool call' },
    { seq: 4, type: 'assistant/message', time: 40, snippet: '思考' },
  ])
  assert.equal(result.count, 2)
  assert.equal(result.total, 2)
  assert.equal(result.hasMore, true)
})

test('searchEvents：rewind 会话可见，subagent/side 会话被拒', async () => {
  let calls = 0
  const ctx = makeContext({
    searchSearch: async (request) => {
      calls++
      return { sessionId: request.sessionId, items: [], hasMore: false, complete: true }
    },
  })
  const svc = await serviceOf(ctx)
  const rewind = await svc.searchEvents({ sessionId: 's2', query: 'x' })
  assert.equal(rewind.count, 0)
  assert.equal(calls, 1, 'rewind 会话允许检索')
  const sub = await svc.searchEvents({ sessionId: 'sub', query: 'x' })
  const side = await svc.searchEvents({ sessionId: 'side', query: 'x' })
  const nocwd = await svc.searchEvents({ sessionId: 'nocwd', query: 'x' })
  assert.equal(sub.count + side.count + nocwd.count, 0)
  assert.equal(calls, 1, '不可见会话不触达内核')
})

test('readEvent：仍走 sessionQuery.readEvent，按 seq 拆前后上下文并算 anchorKey', async () => {
  const ctx = new Context()
  ctx.provide('typertGateway', {})
  ctx.provide('remoteAccess', {})
  ctx.provide('sessionQuery', {
    async listSessions() { return [{ header: { id: 's1', cwd: '/p1', origin: undefined } }] },
    async readEvent(request) {
      assert.equal(request.seq, 5)
      return {
        target: { seq: 5, type: 'tool/call', time: 50, data: { callId: 'call-9' } },
        events: [
          { seq: 4, type: 'user/message', time: 40, data: { id: 'm1' } },
          { seq: 5, type: 'tool/call', time: 50, data: { callId: 'call-9' } },
          { seq: 6, type: 'tool/result', time: 60, data: { message: { source: { callId: 'call-9' } } } },
        ],
      }
    },
  })
  const svc = await serviceOf(ctx)
  const window = await svc.readEvent({ sessionId: 's1', seq: 5, before: 2, after: 2 })
  assert.equal(window.anchorKey, '9:tool-callcall-9')
  assert.deepEqual(window.target, { seq: 5, type: 'tool/call', time: 50 })
  assert.deepEqual(window.before, [{ seq: 4, type: 'user/message', time: 40 }])
  assert.deepEqual(window.after, [{ seq: 6, type: 'tool/result', time: 60 }])
})
