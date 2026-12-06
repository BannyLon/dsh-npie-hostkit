/**
 * 状态机单元测试：直接跑 `wire.js` 的 `createNotifier`，用假 ports + 注入时钟。
 *
 * 与 `client-bundle.mjs` 的分工：那边证明「产物装上之后真的会弹」，
 * 这边证明「边界条件都对」—— 两边都跑，缺一条都不够。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { createNotifier } from '../wire.js'
import { buildInputMessage, buildMessage, formatDuration, normalizeConfig, shouldNotify } from '../notify-core.js'

/** 可控时钟。 */
function clock(start = 1_000_000) {
  let now = start
  return {
    now: () => now,
    advance: (ms) => {
      now += ms
    },
  }
}

/** 假执行层。 */
function ports({ hidden = true, title = '测试会话', isSubagent = false, metaThrows = false, notifyThrows = false } = {}) {
  const shown = []
  return {
    shown,
    ports: {
      isHidden: () => hidden,
      notify: (message) => {
        if (notifyThrows) throw new Error('boom')
        shown.push(message)
        return true
      },
      meta: () => {
        if (metaThrows) throw new Error('meta down')
        return { title, isSubagent }
      },
    },
  }
}

test('formatDuration 边界', () => {
  assert.equal(formatDuration(0), '0 秒')
  assert.equal(formatDuration(-5), '0 秒')
  assert.equal(formatDuration(42_000), '42 秒')
  assert.equal(formatDuration(60_000), '1 分')
  assert.equal(formatDuration(192_000), '3 分 12 秒')
  assert.equal(formatDuration(3_900_000), '1 小时 5 分')
})

test('buildMessage：有标题用标题，没有退到通用文案', () => {
  assert.deepEqual(buildMessage({ title: '  隐藏左侧栏更多菜单  ', durationMs: 65_000 }), {
    title: '隐藏左侧栏更多菜单',
    body: '已完成 · 用时 1 分 5 秒',
  })
  assert.equal(buildMessage({ durationMs: 0 }).title, '回合已完成')
  assert.equal(buildMessage({ title: '   ', durationMs: 0 }).title, '回合已完成')
})

test('normalizeConfig 会解包 volatile 活引用', () => {
  const ref = (value) => ({ get: () => value, [Symbol.for('cosmokit.volatile.write')]: () => {} })
  const cfg = normalizeConfig({ mode: ref('always'), minDurationMs: ref(1000), includeSubagents: ref(true) })
  assert.equal(cfg.mode, 'always')
  assert.equal(cfg.minDurationMs, 1000)
  assert.equal(cfg.includeSubagents, true)
  // 裸读一个 ref 会拿到恒真对象 —— 这条就是那个陷阱本身。
  assert.equal(normalizeConfig({ includeSubagents: ref(false) }).includeSubagents, false)
  assert.equal(normalizeConfig({ mode: 'nonsense' }).mode, 'background')
})

test('shouldNotify 的四条闸门，且每条都能说出被谁挡下', () => {
  const base = { durationMs: 10_000, minDurationMs: 8000, isSubagent: false, includeSubagents: false, hidden: true }
  const ok = (input) => shouldNotify({ ...base, ...input })
  assert.deepEqual(ok({ mode: 'off' }), { ok: false, reason: 'mode=off' })
  assert.deepEqual(ok({ mode: 'always' }), { ok: true, reason: 'mode=always' })
  assert.deepEqual(ok({ mode: 'background', hidden: false }), { ok: false, reason: 'window-visible' })
  assert.deepEqual(ok({ mode: 'background', hidden: true }), { ok: true, reason: 'mode=background+hidden' })
  assert.equal(ok({ mode: 'always', durationMs: 1000 }).ok, false)
  assert.match(ok({ mode: 'always', durationMs: 1000 }).reason, /^too-short 1000<8000$/)
  assert.equal(ok({ mode: 'always', isSubagent: true }).ok, false)
  assert.equal(ok({ mode: 'always', isSubagent: true, includeSubagents: true }).ok, true)
})

test('urgent（在等你）跳过时长闸，其余闸门照旧', () => {
  const base = { durationMs: 0, minDurationMs: 8000, isSubagent: false, includeSubagents: false, hidden: true }
  assert.equal(shouldNotify({ ...base, mode: 'always' }).ok, false, '0 秒的回合不值得弹')
  assert.deepEqual(shouldNotify({ ...base, mode: 'always', urgent: true }), {
    ok: true,
    reason: 'urgent+mode=always',
  })
  // off 与 subagent 两道闸对 urgent 依然有效。
  assert.equal(shouldNotify({ ...base, mode: 'off', urgent: true }).ok, false)
  assert.equal(shouldNotify({ ...base, mode: 'always', urgent: true, isSubagent: true }).ok, false)
  // background 档仍然看可见性。
  assert.equal(shouldNotify({ ...base, mode: 'background', urgent: true, hidden: false }).ok, false)
  assert.deepEqual(shouldNotify({ ...base, mode: 'background', urgent: true, hidden: true }), {
    ok: true,
    reason: 'urgent+mode=background+hidden',
  })
})

test('buildInputMessage 按交互形态给文案，未知形态退到通用说法', () => {
  assert.deepEqual(buildInputMessage({ title: '重构通知链路', kind: 'question' }), {
    title: '重构通知链路',
    body: '在等你回答',
    requireInteraction: true,
  })
  assert.equal(buildInputMessage({ kind: 'plan-review' }).body, '在等你确认计划')
  assert.equal(buildInputMessage({ kind: 'approval' }).body, '在等你批准操作')
  assert.equal(buildInputMessage({ kind: 'wat' }).body, '在等你操作')
  assert.equal(buildInputMessage({ kind: 'question' }).title, 'DSH 在等你')
})

test('normalizeConfig 的 notifyOnInput 只有显式 false 才关', () => {
  assert.equal(normalizeConfig({}).notifyOnInput, true)
  assert.equal(normalizeConfig({ notifyOnInput: undefined }).notifyOnInput, true)
  assert.equal(normalizeConfig({ notifyOnInput: false }).notifyOnInput, false)
  assert.equal(normalizeConfig({ notifyOnInput: 'false' }).notifyOnInput, true, '字符串不是 false')
})

test('trace 记下每条状态与判据（没注入 trace 也不影响行为）', async () => {
  const c = clock()
  const fake = ports({ hidden: false })
  const traced = []
  const notifier = createNotifier({
    config: { mode: 'background', minDurationMs: 8000 },
    ports: { ...fake.ports, trace: (event, detail) => traced.push({ event, detail }) },
    now: c.now,
  })

  await notifier.handleStatus('s1', true)
  c.advance(3000)
  await notifier.handleStatus('s1', false)

  assert.deepEqual(traced.map((row) => row.event), ['status', 'status', 'decide'])
  assert.equal(traced[0].detail.tracked, false, '第一次 running 之前还没记起点')
  assert.equal(traced[1].detail.tracked, true)
  assert.equal(traced[2].detail.ok, false)
  assert.match(traced[2].detail.reason, /^too-short /, '被哪道闸挡下必须写在日志里')
  assert.equal(fake.shown.length, 0)

  // 没有 trace 也必须照常工作。
  const quiet = ports({ hidden: true })
  const plain = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: quiet.ports, now: c.now })
  await plain.handleStatus('s1', true)
  await plain.handleStatus('s1', false)
  assert.equal(quiet.shown.length, 1)
})

test('running → false 弹一次；false → false 不弹', async () => {
  const c = clock()
  const fake = ports()
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: fake.ports, now: c.now })

  await notifier.handleStatus('s1', false)
  assert.equal(fake.shown.length, 0, 'false → false 不是回合结束')

  await notifier.handleStatus('s1', true)
  c.advance(12_000)
  await notifier.handleStatus('s1', false)
  assert.equal(fake.shown.length, 1)
  assert.equal(fake.shown[0].title, '测试会话')
  assert.equal(fake.shown[0].body, '已完成 · 用时 12 秒')
})

test('重复 running 不重置起点', async () => {
  const c = clock()
  const fake = ports()
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: fake.ports, now: c.now })

  await notifier.handleStatus('s1', true)
  c.advance(5000)
  await notifier.handleStatus('s1', true)
  c.advance(5000)
  await notifier.handleStatus('s1', false)
  assert.equal(fake.shown[0].body, '已完成 · 用时 10 秒', '起点应保持第一次 running 的时刻')
})

test('两个会话互不干扰', async () => {
  const c = clock()
  const fake = ports()
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: fake.ports, now: c.now })

  await notifier.handleStatus('a', true)
  await notifier.handleStatus('b', false)
  assert.equal(fake.shown.length, 0, 'B 从没 running 过，它的 false 不算完成')

  c.advance(9000)
  await notifier.handleStatus('a', false)
  assert.equal(fake.shown.length, 1, 'A 结束只弹一次')
})

test('短于 minDurationMs 不打扰', async () => {
  const c = clock()
  const fake = ports()
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 8000 }, ports: fake.ports, now: c.now })

  await notifier.handleStatus('s1', true)
  c.advance(3000)
  await notifier.handleStatus('s1', false)
  assert.equal(fake.shown.length, 0, '3 秒的问答不该弹')

  await notifier.handleStatus('s1', true)
  c.advance(9000)
  await notifier.handleStatus('s1', false)
  assert.equal(fake.shown.length, 1)
})

test('meta 抛错不影响弹（退到通用标题）', async () => {
  const c = clock()
  const fake = ports({ metaThrows: true })
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: fake.ports, now: c.now })

  await notifier.handleStatus('s1', true)
  c.advance(10_000)
  await notifier.handleStatus('s1', false)
  assert.equal(fake.shown.length, 1)
  assert.equal(fake.shown[0].title, '回合已完成')
  assert.equal(notifier.calls.errors.length, 1, '错误被记下来但不外抛')
})

test('notify 抛错不外抛', async () => {
  const c = clock()
  const fake = ports({ notifyThrows: true })
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: fake.ports, now: c.now })

  await notifier.handleStatus('s1', true)
  c.advance(10_000)
  await assert.doesNotReject(() => notifier.handleStatus('s1', false))
  assert.equal(notifier.calls.errors.length, 1)
})

test('非法 sessionId 直接忽略', async () => {
  const c = clock()
  const fake = ports()
  const notifier = createNotifier({ config: { mode: 'always', minDurationMs: 0 }, ports: fake.ports, now: c.now })
  await notifier.handleStatus(undefined, true)
  await notifier.handleStatus('', true)
  assert.equal(notifier.calls.shown.length, 0)
})
