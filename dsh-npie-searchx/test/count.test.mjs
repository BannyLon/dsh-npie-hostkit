/**
 * count.test.mjs —— 「命中 N 处」计数护栏。
 *
 * searchEvents 的 items 有 cap（回传给 UI 的行数），但 total 是真实命中数，
 * 用于按钮展开框顶部的「命中 N 处」。必须有测试钉住：
 *   1. total 统计所有翻页，不等于 items.length；
 *   2. items 到 cap 后不再增长，但 total 继续数完；
 *   3. 翻到最后一页就停（hasMore=false），不会无限循环。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { NpieSearchXService } from '../index.js'

function providerWithPages(pages) {
  let cursor = 0
  return {
    async listSessions() {
      return [{ header: { id: 's1', cwd: '/tmp', origin: undefined } }]
    },
    async searchEvents() {
      const page = pages[cursor]
      cursor += 1
      return page
    },
  }
}

const hit = (seq) => ({ seq, type: 'tool/result', time: seq, surface: 'current', snippet: 'x' })

test('searchEvents：total 数完所有页，items 只回传 cap 条', async () => {
  // 第一页 20 条（items 装满 3 条的 cap），第二页 5 条，然后结束。
  const pages = [
    { items: [hit(1), hit(2), hit(3)], nextCursor: 'c2' },
    { items: [hit(4), hit(5)], nextCursor: undefined },
  ]
  const ctx = new Context()
  ctx.provide('typertGateway', {})
  ctx.provide('remoteAccess', {})
  ctx.provide('sessionQuery', providerWithPages(pages))
  let svc = null
  ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
  await new Promise(r => setTimeout(r, 100))
  assert.ok(svc !== null, '服务实例化成功')
  const result = await svc.searchEvents({ sessionId: 's1', query: 'x', limit: 3 })
  assert.equal(result.items.length, 3, 'items 被 cap 限制')
  assert.equal(result.total, 5, 'total 跨页累计（3 + 2），不是 items.length')
  assert.equal(result.hasMore, false, '翻到最后一页后 hasMore=false')
})
