import { Context } from '@deepseek-ai/cordis'
import { NpieSearchXService } from './index.js'

const ctx = new Context()
ctx.provide('typertGateway', {})
ctx.provide('remoteAccess', {})
const sessions = [
  { header: { id: 's1', cwd: '/p1', title: '会话一', updatedAt: 100, origin: undefined } },
  { header: { id: 's2', cwd: '/p2', title: '会话二', updatedAt: 90, origin: undefined } },
  { header: { id: 'sub', cwd: '/p1', title: '子会话', updatedAt: 80, origin: 'subagent' } },
]
ctx.provide('sessionQuery', {
  async listSessions() { return sessions },
  async readEvent(req) {
    return {
      target: { seq: 5, type: 'tool/result', time: 100, data: { message: { source: { callId: 'c1' } } } },
      events: [
        { seq: 4, type: 'user/message', time: 99, data: { id: 'm1' } },
        { seq: 5, type: 'tool/result', time: 100, data: { message: { source: { callId: 'c1' } } } },
      ],
      startSeq: 4,
      endSeq: 5,
    }
  },
})
let streamCalls = 0
let withinCalls = 0
ctx.provide('sessionSearch', {
  capabilities() {
    return { enabled: true, indexedFields: ['title', 'prompt', 'response', 'thinking', 'tool-call', 'tool-result'], maxLimit: 100 }
  },
  async *stream(req) {
    streamCalls++
    yield {
      type: 'matches',
      items: [
        { sessionId: 's1', title: '会话一', cwd: '/p1', createdAt: 50, match: { field: 'response', seq: 5, time: 100, snippet: '报错 TypeError: foo.bar', highlights: [] } },
        { sessionId: 's2', title: '会话二', cwd: '/p2', createdAt: 40, match: { field: 'prompt', seq: 2, time: 90, snippet: '另一条', highlights: [] } },
      ],
    }
    yield { type: 'done', hasMore: false, complete: true }
  },
  async searchSession(req) {
    withinCalls++
    return {
      sessionId: req.sessionId,
      items: [
        { field: 'tool-result', seq: 5, time: 100, snippet: 'tool output here', highlights: [] },
        { field: 'response', seq: 6, time: 101, snippet: '回答', highlights: [] },
      ],
      hasMore: false,
      complete: true,
    }
  },
})
await new Promise(r => setTimeout(r, 100))
let svc
ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
await new Promise(r => setTimeout(r, 200))

const a = await svc.searchSessions({ query: '报错', limit: 100 })
console.log('searchSessions:', a.count, '条 | 过滤子会话:', a.items.every(i => i.sessionId !== 'sub'), '| 有 snippet:', a.items[0]?.snippet?.slice(0, 20), '| 类型映射:', a.items[0]?.type)
const b = await svc.searchEvents({ sessionId: 's1', query: 'tool' })
console.log('searchEvents:', b.count, '条 | 含工具输出:', b.items[0]?.type)
const c = await svc.readEvent({ sessionId: 's1', seq: 5, before: 1, after: 1 })
console.log('readEvent: target seq', c?.target?.seq, '| anchorKey', c?.anchorKey, '| before', c?.before?.length)
const d = await svc.searchEvents({ sessionId: 'sub', query: 'x' })
console.log('子会话被拒:', d.count === 0)
console.log('调用路径: stream', streamCalls, '次 | searchSession', withinCalls, '次')
