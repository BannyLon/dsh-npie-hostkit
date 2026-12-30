/**
 * count.test.mjs —— 「命中 N 处」计数护栏（0.4.1 sessionSearch 契约）。
 *
 * searchEvents 的 items 有 cap（回传给 UI 的行数），total 是内核 searchSession
 * 返回的全部命中数（上限 min(COUNT_CAP, maxLimit)），用于展开框顶部的「命中 N 处」。
 * 必须有测试钉住：
 *   1. items 到 cap 后不再增长，但 total 统计内核返回的全部命中；
 *   2. 请求内核的 limit 取 min(max(请求 limit, COUNT_CAP), maxLimit)；
 *   3. hasMore 原样透传内核结果。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { NpieSearchXService } from '../index.js'

const hit = (seq) => ({ field: 'response', seq, time: seq, snippet: 'x', highlights: [] })

function makeContext({ hits, hasMore = false, maxLimit = 100, seenRequest = {} }) {
  const ctx = new Context()
  ctx.provide('typertGateway', {})
  ctx.provide('remoteAccess', {})
  ctx.provide('sessionQuery', {
    async listSessions() { return [{ header: { id: 's1', cwd: '/tmp', origin: undefined } }] },
  })
  ctx.provide('sessionSearch', {
    capabilities() { return { enabled: true, indexedFields: ['title', 'prompt', 'response', 'tool-call'], maxLimit } },
    async searchSession(request) {
      seenRequest.request = request
      return { sessionId: 's1', items: hits, hasMore, complete: true }
    },
  })
  return ctx
}

test('searchEvents：items 受 cap 限制，total 是内核返回的全部命中数', async () => {
  const seenRequest = {}
  const ctx = makeContext({ hits: [hit(1), hit(2), hit(3), hit(4), hit(5)], hasMore: false, seenRequest })
  let svc = null
  ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
  await new Promise(r => setTimeout(r, 100))
  assert.ok(svc !== null, '服务实例化成功')
  const result = await svc.searchEvents({ sessionId: 's1', query: 'x', limit: 3 })
  assert.equal(result.items.length, 3, 'items 被 cap 限制')
  assert.equal(result.count, 3, 'count 等于 items.length')
  assert.equal(result.total, 5, 'total 是内核返回的全部命中数，不是 items.length')
  assert.equal(result.hasMore, false, 'hasMore 原样透传')
  assert.equal(seenRequest.request.limit, 100, '向内核请求 min(COUNT_CAP, maxLimit) = 100')
  assert.deepEqual(seenRequest.request.fields, ['prompt', 'response', 'tool-call'], '字段排除 title（title 命中无 seq）')
})

test('searchEvents：maxLimit 小于 COUNT_CAP 时按 maxLimit 请求，hasMore 透传', async () => {
  const seenRequest = {}
  const hits = Array.from({ length: 20 }, (_, i) => hit(i + 1))
  const ctx = makeContext({ hits, hasMore: true, maxLimit: 20, seenRequest })
  let svc = null
  ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
  await new Promise(r => setTimeout(r, 100))
  const result = await svc.searchEvents({ sessionId: 's1', query: 'x', limit: 60 })
  assert.equal(seenRequest.request.limit, 20, '请求 limit 被 maxLimit 夹住')
  assert.equal(result.items.length, 20, 'items 不超过内核返回条数')
  assert.equal(result.total, 20, 'total 为内核返回的全部命中数')
  assert.equal(result.hasMore, true, '内核还有更多命中时 hasMore=true')
})

test('searchEvents：title 命中（seq 为 null）被丢弃，不计入 items 与 total', async () => {
  const hits = [
    { field: 'title', seq: null, time: 1, snippet: '标题命中', highlights: [] },
    hit(2),
  ]
  const ctx = makeContext({ hits })
  let svc = null
  ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
  await new Promise(r => setTimeout(r, 100))
  const result = await svc.searchEvents({ sessionId: 's1', query: 'x', limit: 60 })
  assert.equal(result.items.length, 1)
  assert.equal(result.total, 1, '无 seq 的命中无法定位，不计入 total')
  assert.equal(result.items[0].type, 'assistant/message', 'response 映射回 assistant/message')
})

test('searchEvents：会话不在检索存储里时返回空结果而不是抛错', async () => {
  const ctx = new Context()
  ctx.provide('typertGateway', {})
  ctx.provide('remoteAccess', {})
  ctx.provide('sessionQuery', {
    async listSessions() { return [{ header: { id: 's1', cwd: '/tmp', origin: undefined } }] },
  })
  ctx.provide('sessionSearch', {
    capabilities() { return { enabled: true, indexedFields: ['prompt', 'response'], maxLimit: 100 } },
    async searchSession() {
      const error = new Error('not stored')
      error.code = 'SESSION_SEARCH_SESSION_NOT_FOUND'
      throw error
    },
  })
  let svc = null
  ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
  await new Promise(r => setTimeout(r, 100))
  const result = await svc.searchEvents({ sessionId: 's1', query: 'x' })
  assert.deepEqual(result, { items: [], count: 0, total: 0, hasMore: false })
})
