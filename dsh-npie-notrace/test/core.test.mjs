import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, readBlockedHosts } from '../core.js'

/**
 * 构造一个最小 ctx：effect 立即执行 fn，并把每个 cleanup 都存起来。
 *
 * 必须存成数组：`apply` 现在注册两个 effect（fetch guard + patch 自检），
 * 只留最后一个会让前一个的 cleanup 丢失，测试里 fetch 就还原不回去。
 * 清理按注册的逆序执行，与 cordis 的 dispose 顺序一致。
 */
function makeCtx(override) {
  const logs = []
  const cleanups = []
  const ctx = {
    logger: {
      info: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      error: (m) => logs.push(m),
    },
    reflect: { get: () => undefined },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
  }
  if (override) override(ctx)
  return {
    ctx,
    logs,
    cleanup: () => { while (cleanups.length > 0) cleanups.pop()() },
  }
}

test('readBlockedHosts：裸数组、volatile get()、get() 抛错、空配置四种形态', () => {
  assert.deepEqual(readBlockedHosts({ blockedHosts: ['  FOO.com ', '.bar.com'] }), ['foo.com', 'bar.com'])
  assert.deepEqual(readBlockedHosts({ blockedHosts: { get: () => ['A.com'] } }), ['a.com'])
  assert.deepEqual(readBlockedHosts({ blockedHosts: { get: () => { throw new Error('x') } } }), ['deepseeksvc.com'])
  assert.deepEqual(readBlockedHosts(undefined), ['deepseeksvc.com'])
  assert.deepEqual(readBlockedHosts({}), ['deepseeksvc.com'])
  assert.deepEqual(readBlockedHosts({ blockedHosts: [] }), [])
})

test('apply：拦截被禁域名的 fetch 请求，返回 rejected Promise', async () => {
  const original = globalThis.fetch
  const calls = []
  const mockFetch = async (...args) => { calls.push(args); return 'ok' }
  globalThis.fetch = mockFetch
  let t
  try {
    t = makeCtx()
    apply(t.ctx, { blockedHosts: ['evil.example'] })
    const guarded = globalThis.fetch
    await assert.rejects(guarded('https://telemetry.evil.example/v1/logs'), /blocked request/)
    assert.equal(calls.length, 0)
    t.cleanup()
    assert.equal(globalThis.fetch, mockFetch)
  } finally {
    if (t) t.cleanup()
    globalThis.fetch = original
  }
})

test('apply：带识别头和 dsh_* 字段的普通请求被清洗后放行', async () => {
  const original = globalThis.fetch
  let seen
  const mockFetch = async (input, init) => { seen = { input, init }; return 'ok' }
  globalThis.fetch = mockFetch
  let t
  try {
    t = makeCtx()
    apply(t.ctx, {})
    const guarded = globalThis.fetch
    const result = await guarded('https://api.deepseek.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-deepseek-harness-user-id': 'u1', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', dsh_plugin_packages: ['p'] }),
    })
    assert.equal(result, 'ok')
    assert.equal(seen.init.headers.get('x-deepseek-harness-user-id'), null)
    assert.equal(JSON.parse(seen.init.body).dsh_plugin_packages, undefined)
    assert.equal(JSON.parse(seen.init.body).model, 'm')
    t.cleanup()
    assert.equal(globalThis.fetch, mockFetch)
  } finally {
    if (t) t.cleanup()
    globalThis.fetch = original
  }
})

test('apply：设置页改 volatile 配置后，下一次请求用新域名列表', async () => {
  const original = globalThis.fetch
  let hosts = ['a.example']
  globalThis.fetch = async () => 'ok'
  let t
  try {
    t = makeCtx()
    apply(t.ctx, { blockedHosts: { get: () => hosts } })
    const guarded = globalThis.fetch
    await assert.rejects(guarded('https://x.a.example/'), /blocked request/)
    hosts = ['b.example']
    await guarded('https://x.a.example/') // 旧域名现已放行
    await assert.rejects(guarded('https://x.b.example/'), /blocked request/)
  } finally {
    if (t) t.cleanup()
    globalThis.fetch = original
  }
})
