import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { NpieSearchXService } from './index.js'

const ctx = new Context()
ctx.provide('typertGateway', {})
ctx.provide('remoteAccess', {})
ctx.provide('sessionQuery', {
  async listSessions() { return [{ header: { id: 's1', cwd: '/x', title: '测试', updatedAt: 1 } }] },
  async searchSessions() { return { items: [], nextCursor: undefined } },
  async searchEvents() { return { items: [] } },
  async readEvent() { return { target: {}, before: [], after: [] } },
})
await new Promise(r => setTimeout(r, 100))

let instance
ctx.plugin({ apply(c) { instance = new NpieSearchXService(c) } })
await new Promise(r => setTimeout(r, 200))

console.log('实例:', instance ? 'OK' : 'FAIL')
if (instance) {
  const methods = remoteMethods(instance).map(m => m.method ?? m.name)
  console.log('Remote 方法:', JSON.stringify(methods))
  const empty = await instance.searchSessions({ query: 'x' })
  console.log('searchSessions 空结果:', JSON.stringify(empty))
}
