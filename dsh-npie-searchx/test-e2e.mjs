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
let callCount = 0
ctx.provide('sessionQuery', {
  async listSessions() { return sessions },
  async searchSessions(req) {
    callCount++
    return { items: [
      { header: sessions[0].header, bestMatch: { sessionId: 's1', surface: 'current', type: 'assistant/message', seq: 5, time: 100, snippet: '报错 TypeError: foo.bar' } },
      { header: sessions[1].header, bestMatch: { sessionId: 's2', surface: 'current', type: 'user/message', seq: 2, time: 90, snippet: '另一条' } },
    ] }
  },
  async searchEvents(req) {
    return { items: [
      { seq: 5, type: 'tool/result', time: 100, surface: 'current', snippet: 'tool output here' },
      { seq: 6, type: 'assistant/message', time: 101, surface: 'current', snippet: '回答' },
    ] }
  },
  async readEvent(req) {
    return { target: { seq: 5, type: 'tool/result', time: 100, surface: 'current' }, before: [{ seq: 4, type: 'user/message', time: 99 }], after: [] }
  },
})
await new Promise(r => setTimeout(r, 100))
let svc
ctx.plugin({ apply(c) { svc = new NpieSearchXService(c) } })
await new Promise(r => setTimeout(r, 200))

const a = await svc.searchSessions({ query: '报错', limit: 100 })
console.log('searchSessions:', a.count, '条 | 过滤子会话:', a.items.every(i => i.sessionId !== 'sub'), '| 有 snippet:', a.items[0]?.snippet?.slice(0,20))
const b = await svc.searchEvents({ sessionId: 's1', query: 'tool' })
console.log('searchEvents:', b.count, '条 | 含工具输出:', b.items[0]?.type)
const c = await svc.readEvent({ sessionId: 's1', seq: 5, before: 1, after: 1 })
console.log('readEvent: target seq', c?.target?.seq, '| before', c?.before?.length)
const d = await svc.searchEvents({ sessionId: 'sub', query: 'x' })
console.log('子会话被拒:', d.count === 0)
