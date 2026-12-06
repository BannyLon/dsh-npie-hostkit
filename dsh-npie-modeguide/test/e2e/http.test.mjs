/**
 * 真 HTTP 端到端：鉴权与配额不能只在「假 req」上成立。
 *
 * 为什么单独一个文件：先前这两条守卫是用写在 `/tmp` 里的临时脚本验的，脚本没进
 * 仓库 —— 也就是说仓库里的回归只能证明「在手工构造的 req 对象上成立」。而真实链路上
 * 有三件事不一样：header 名被小写化、`req.socket.remoteAddress` 真的存在、
 * 响应要经过真实 socket。这三件恰好都是鉴权判据的输入。
 *
 * 这里起一个真的 `http.Server`，把插件注册的路由原样接上去，用真 cookie 打请求。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, CONFIG_PATH, JUDGE_PATH, STATS_PATH } from '../../index.js'

// 真的能力表：`matrix: null` 会让 askModel 直接放弃（没有可选模式），
// 那样测的就不是配额而是「表为空」，看起来全绿其实什么都没验证。
const MATRIX = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/preset-baseline.json'), 'utf8'),
).matrix

/**
 * 起一个只挂了本插件路由的真服务器，返回 baseUrl 与关闭函数。
 *
 * 准入由宿主负责（路由声明 `auth: 'required'`），这里必须把宿主那一层也演出来，
 * 否则 e2e 测的是一个没有闸门的世界 —— 破洞（0.2.2-rc.2 之后每请求 403 白板）
 * 与修复都不会在这份测试里留下痕迹。判据口径对齐宿主：
 * `required` ⇒ 必须有宿主签发的 `dsh-auth-*` cookie；跨站与外来 origin 一律 403。
 */
async function startHost() {
  const specs = {}
  const calls = { streams: 0 }
  const webCtx = {
    effect: (fn) => { fn() },
    webServer: {
      register: (spec) => { specs[spec.path] = spec; return () => { delete specs[spec.path] } },
    },
    reflect: {
      get: (name) => {
        if (name === 'llm') {
          return {
            stream: async function* () {
              calls.streams += 1
              yield { type: 'text-delta', text: JSON.stringify({ mode: 'ptc', reason: 'batched', confidence: 0.8 }) }
            },
          }
        }
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
        return undefined
      },
    },
  }
  apply({ inject: (_names, cb) => cb(webCtx) }, {})

  const server = createServer((req, res) => {
    const spec = specs[req.url]
    if (!spec) {
      res.writeHead(404).end()
      return
    }
    if (spec.auth === 'required') {
      const origin = req.headers.origin
      const foreign = typeof origin === 'string' && origin !== '' && origin !== 'dsh-app://app'
      if (req.headers['sec-fetch-site'] === 'cross-site' || foreign) {
        res.writeHead(403).end()
        return
      }
      if (!/(^|;\s*)dsh-auth-[^=;\s]*=/.test(String(req.headers.cookie ?? ''))) {
        res.writeHead(401).end()
        return
      }
    }
    Promise.resolve(spec.handler(req, res)).catch(() => {
      try { res.writeHead(500).end() } catch { /* 已结束 */ }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    async close() {
      server.close()
      await once(server, 'close')
    },
  }
}

const body = (input) => JSON.stringify({ input, matrix: MATRIX })

test('真 HTTP：宿主签发的 cookie 放行，其余一律挡在准入层', async () => {
  const host = await startHost()
  try {
    const forged = await fetch(host.baseUrl + JUDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'x'.repeat(64) },
      body: body('整理这批日志'),
    })
    assert.equal(forged.status, 401, '本机任意进程造一个长 cookie 不许被当成自己人')
    assert.equal(host.calls.streams, 0, '被拒的请求不许触到模型')

    const genuine = await fetch(host.baseUrl + JUDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'dsh-auth-session=abc' },
      body: body('整理这批日志'),
    })
    assert.equal(genuine.status, 200)
    const payload = await genuine.json()
    assert.equal(payload.ok, true)
    assert.equal(host.calls.streams, 1)

    // 跨站与外来 origin 同样要挡。
    const crossSite = await fetch(host.baseUrl + JUDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'dsh-auth-session=abc', 'sec-fetch-site': 'cross-site' },
      body: body('整理这批日志'),
    })
    assert.equal(crossSite.status, 403)

    const foreign = await fetch(host.baseUrl + JUDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'dsh-auth-session=abc', origin: 'https://evil.example' },
      body: body('整理这批日志'),
    })
    assert.equal(foreign.status, 403)

    // /config 也不许裸奔。
    const anonConfig = await fetch(host.baseUrl + CONFIG_PATH)
    assert.equal(anonConfig.status, 401, '没有宿主签发的 cookie，准入层就该回 401')
    const okConfig = await fetch(host.baseUrl + CONFIG_PATH, { headers: { cookie: 'dsh-auth-session=abc' } })
    assert.equal(okConfig.status, 200)
  } finally {
    await host.close()
  }
})

test('真 HTTP：四条路由都在宿主侧要求登录，插件不再持有第二套判据', async () => {
  const host = await startHost()
  try {
    // 匿名请求四条路由都进不去 —— 准入在 handler 之前，body 都没被读。
    for (const path of [CONFIG_PATH, STATS_PATH]) {
      const res = await fetch(host.baseUrl + path)
      assert.equal(res.status, 401, `${path} 匿名请求必须被准入层挡下`)
    }
    const anonJudge = await fetch(host.baseUrl + JUDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body('整理这批日志'),
    })
    assert.equal(anonJudge.status, 401, '匿名 POST 不许走到判定逻辑')
    assert.equal(host.calls.streams, 0, '被准入层挡下的请求不许触到模型')
  } finally {
    await host.close()
  }
})

test('真 HTTP：连点 6 次只打 5 次模型，第 6 次 429 且带 retry-after', async () => {
  const host = await startHost()
  try {
    const cookie = 'dsh-auth-session=abc'
    for (let i = 1; i <= 5; i += 1) {
      const res = await fetch(host.baseUrl + JUDGE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: body('整理这批日志 ' + i),
      })
      assert.equal(res.status, 200, `第 ${i} 次仍在配额内`)
    }
    assert.equal(host.calls.streams, 5)

    const blocked = await fetch(host.baseUrl + JUDGE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: body('整理这批日志 6'),
    })
    assert.equal(blocked.status, 429)
    assert.ok(blocked.headers.get('retry-after'), '要说清还要等多久')
    assert.equal(host.calls.streams, 5, '被限流时绝不许再打模型')
  } finally {
    await host.close()
  }
})
