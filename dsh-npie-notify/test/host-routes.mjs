/**
 * 宿主半区路由测试：真跑 `index.js` 的 `apply`，用最小桩接住路由并直接调 handler。
 *
 * 为什么值得单独测：这条路由的**信任栅栏**已经错过两次（比对 Origin ⇒ 恒 403），
 * 而它的失败形态是「静默 403」——浏览器半区的打点被吞掉，看起来像插件没加载。
 * 只读源码断言不出这种错，必须把请求真的喂进去。
 *
 * 注意：`POST /focus` 的成功路径**不在这里测**——它会真的 `open dsh://open`
 * 把用户的 DSH 窗口弹到前面。这里只测它的拒绝路径。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CONFIG = { mode: 'always', minDurationMs: 0, includeSubagents: false, notifyOnInput: true }

/** 装一个宿主半区，返回抓到的路由表。 */
let mountSeq = 0
async function mount(config = CONFIG) {
  const routes = new Map()
  const disposers = []
  const fakeWebCtx = {
    webServer: {
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    },
    effect(fn) {
      disposers.push(fn())
    },
  }
  const ctx = {
    inject(names, callback) {
      // 只满足 webServer；clientModules 在测试里不存在（它的回调只写日志）。
      if (names.includes('webServer')) callback(fakeWebCtx)
    },
  }
  // 每次 mount 都拿一份全新模块：LOG_FILE 在模块加载时读 NPIE_NOTIFY_LOG，
  // 若同一毫秒内两次 mount 复用同一缓存实例，日志用例会写到旧路径（偶发 ENOENT）。
  const mod = await import(`../index.js?ts=${Date.now()}-${++mountSeq}`)
  mod.apply(ctx, config)
  return { routes, mod, dispose: () => disposers.forEach((fn) => fn()) }
}

/** 造一对假的 req/res。 */
function call(handler, { method, headers = {}, body = '' } = {}) {
  const req = {
    method,
    headers,
    on(event, listener) {
      if (event === 'data') listener(Buffer.from(body))
      if (event === 'end') listener()
      return req
    },
  }
  const res = {
    status: undefined,
    headers: undefined,
    body: '',
    writeHead(status, extra) {
      this.status = status
      this.headers = extra
      return this
    },
    end(payload) {
      if (payload !== undefined) this.body = String(payload)
      return this
    },
  }
  return Promise.resolve(handler(req, res)).then(() => res)
}

/** 桌面端渲染层转发过来的请求长这样：没有 origin，带宿主会话 cookie。 */
const SHELL_HEADERS = { cookie: 'dsh-session=0123456789abcdef0123456789abcdef' }

test('config 路由：带宿主 cookie 才给配置', async () => {
  const { routes, dispose } = await mount()
  const handler = routes.get('/api/npie-notify/config')
  assert.ok(handler, 'config 路由必须注册')

  const ok = await call(handler, { method: 'GET', headers: SHELL_HEADERS })
  assert.equal(ok.status, 200)
  assert.deepEqual(JSON.parse(ok.body), CONFIG)
  assert.match(ok.headers['content-type'], /application\/json/)

  const denied = await call(handler, { method: 'GET', headers: {} })
  assert.equal(denied.status, 403, '本机其它进程拿不到宿主会话 cookie')

  const shortCookie = await call(handler, { method: 'GET', headers: { cookie: 'x=1' } })
  assert.equal(shortCookie.status, 403, '随手编的短串不该过')

  const post = await call(handler, { method: 'POST', headers: SHELL_HEADERS })
  assert.equal(post.status, 405)
  dispose()
})

test('config 路由会现读配置（换成别的档位立刻反映）', async () => {
  const { routes, dispose } = await mount({ mode: 'off', minDurationMs: 8000, includeSubagents: true })
  const res = await call(routes.get('/api/npie-notify/config'), { method: 'GET', headers: SHELL_HEADERS })
  assert.deepEqual(JSON.parse(res.body), {
    mode: 'off',
    minDurationMs: 8000,
    includeSubagents: true,
    notifyOnInput: true,
  })
  dispose()
})

test('config 路由对非法值做归一（不把坏配置透给前端）', async () => {
  const { routes, dispose } = await mount({ mode: 'nonsense', minDurationMs: -5, includeSubagents: 'yes' })
  const res = await call(routes.get('/api/npie-notify/config'), { method: 'GET', headers: SHELL_HEADERS })
  assert.deepEqual(JSON.parse(res.body), {
    mode: 'background',
    minDurationMs: 8000,
    includeSubagents: false,
    notifyOnInput: true,
  })
  dispose()
})

test('log 路由：没有宿主 cookie 一律 403，有就落盘', async () => {
  // 日志路径必须换到临时文件：跑测试不能往用户真实日志里插假事件。
  const logFile = join(tmpdir(), `npie-notify-test-${process.pid}-${Date.now()}.log`)
  process.env.NPIE_NOTIFY_LOG = logFile
  const { routes, dispose } = await mount()
  const handler = routes.get('/api/npie-notify/log')
  assert.ok(handler, 'log 路由必须注册')

  assert.equal((await call(handler, { method: 'POST', headers: {}, body: '{"event":"x"}' })).status, 403)
  assert.equal((await call(handler, { method: 'GET', headers: SHELL_HEADERS })).status, 405)

  const ok = await call(handler, { method: 'POST', headers: SHELL_HEADERS, body: '{"event":"apply"}' })
  assert.equal(ok.status, 204)
  const log = readFileSync(logFile, 'utf8')
  assert.match(log, /\{"event":"apply"\}/, '同源请求必须真的写进日志')
  dispose()
})

test('focus 路由的拒绝路径（成功路径会把窗口弹到前面，不在测试里跑）', async () => {
  const { routes, dispose } = await mount()
  const handler = routes.get('/api/npie-notify/focus')
  assert.ok(handler, 'focus 路由必须注册')

  assert.equal((await call(handler, { method: 'POST', headers: {} })).status, 403)
  assert.equal((await call(handler, { method: 'POST', headers: { cookie: 'x=1' } })).status, 403)
  assert.equal((await call(handler, { method: 'GET', headers: SHELL_HEADERS })).status, 405)
  dispose()
})

test('外站 origin 一律拒（哪怕带了 cookie）', async () => {
  const { routes, dispose } = await mount()
  const res = await call(routes.get('/api/npie-notify/config'), {
    method: 'GET',
    headers: { ...SHELL_HEADERS, origin: 'https://evil.example' },
  })
  assert.equal(res.status, 403)
  dispose()
})
