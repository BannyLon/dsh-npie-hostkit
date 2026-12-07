/**
 * patch 自检的测试。
 *
 * 分两组：
 *   A. 纯函数行为 —— inspectRow / auditRows / auditMessages 在缺失、启用、
 *      禁用、可选 row 四种情形下的判定与分级。
 *   B. 真实文件对账 —— 读本插件真实的 cordis.patch.yml，断言它声明的每个
 *      disabled row 都出现在 audit.js 的 GUARDED_ROWS 里，反之亦然。
 *      这条测试保证「改了 YAML 忘了改常量」不会漏过。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import {
  CHOKE_POINT_ROWS,
  GUARDED_ROWS,
  PROFILE_OPTIONAL_ROWS,
  STATUS,
  auditMessages,
  auditRows,
  inspectRow,
} from '../audit.js'
import { readAuditEnabled } from '../core.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PATCH_FILE = join(HERE, '..', 'cordis.patch.yml')

/** 构造一个只有 store 的最小 loader。 */
function makeLoader(entries) {
  return { store: entries }
}

// ── A. 纯函数 ──────────────────────────────────────────────────────────────

test('inspectRow：row 不存在 → missing', () => {
  assert.equal(inspectRow(makeLoader({}), 'otel').status, STATUS.MISSING)
  // loader 本身缺失也不该抛
  assert.equal(inspectRow(undefined, 'otel').status, STATUS.MISSING)
  assert.equal(inspectRow(null, 'otel').status, STATUS.MISSING)
})

test('inspectRow：disabled 为 true → disabled；为 false → enabled', () => {
  assert.equal(inspectRow(makeLoader({ otel: { disabled: true } }), 'otel').status, STATUS.DISABLED)
  assert.equal(inspectRow(makeLoader({ otel: { disabled: false } }), 'otel').status, STATUS.ENABLED)
})

test('inspectRow：disabled 只认严格 true，其它真值不算已禁用', () => {
  // 防止上游把 disabled 改成 'yes' / 1 这类宽松真值时误判为已禁用
  assert.equal(inspectRow(makeLoader({ otel: { disabled: 1 } }), 'otel').status, STATUS.ENABLED)
  assert.equal(inspectRow(makeLoader({ otel: { disabled: 'true' } }), 'otel').status, STATUS.ENABLED)
  assert.equal(inspectRow(makeLoader({ otel: {} }), 'otel').status, STATUS.ENABLED)
})

test('inspectRow：标记 optional 的 row 缺失时仍报 missing，但 optional=true', () => {
  const r = inspectRow(makeLoader({}), 'product-analytics')
  assert.equal(r.status, STATUS.MISSING)
  assert.equal(r.optional, true)
})

test('auditRows：全部禁用 → ok', () => {
  const loader = makeLoader(Object.fromEntries(GUARDED_ROWS.map(id => [id, { disabled: true }])))
  const r = auditRows(loader)
  assert.equal(r.ok, true)
  assert.deepEqual(r.enabled, [])
  assert.deepEqual(r.missing, [])
})

test('auditRows：有一条没禁用 → ok=false，且能点名', () => {
  const entries = Object.fromEntries(GUARDED_ROWS.map(id => [id, { disabled: true }]))
  entries['session-telemetry-otel'] = { disabled: false }
  const r = auditRows(makeLoader(entries))
  assert.equal(r.ok, false)
  assert.deepEqual(r.enabled, ['session-telemetry-otel'])
})

test('auditRows：必需 row 缺失进 missing，可选 row 缺失进 missingOptional', () => {
  const entries = Object.fromEntries(GUARDED_ROWS.map(id => [id, { disabled: true }]))
  delete entries['session-log-deepseek']       // 必需
  delete entries['product-analytics']          // 可选
  const r = auditRows(makeLoader(entries))
  assert.equal(r.ok, true)                              // 缺失不影响 ok
  assert.deepEqual(r.missing, ['session-log-deepseek'])
  assert.deepEqual(r.missingOptional, ['product-analytics'])
})

test('auditRows：缺失 + 没禁用同时出现时两个数组都要对', () => {
  const entries = { otel: { disabled: false } }
  const r = auditRows(makeLoader(entries))
  assert.equal(r.ok, false)
  assert.deepEqual(r.enabled, ['otel'])
  assert.ok(r.missing.includes('session-log-deepseek'))
  assert.ok(!r.missing.includes('product-analytics'))   // 进了 missingOptional
})

test('auditRows：扼守型 row 缺失时单列进 missingChokePoint，同时仍在 missing 里', () => {
  const entries = Object.fromEntries(GUARDED_ROWS.map(id => [id, { disabled: true }]))
  delete entries['otel']                                // 扼守型
  const r = auditRows(makeLoader(entries))
  assert.deepEqual(r.missingChokePoint, ['otel'])
  assert.ok(r.missing.includes('otel'), 'missing 仍要包含它，不能从总清单里消失')
  assert.equal(r.ok, true, '缺失不改 ok，ok 只反映「本该禁用却仍启用」')
})

test('auditRows：扼守型 row 正常禁用时 missingChokePoint 为空', () => {
  const loader = makeLoader(Object.fromEntries(GUARDED_ROWS.map(id => [id, { disabled: true }])))
  assert.deepEqual(auditRows(loader).missingChokePoint, [])
})

// ── auditMessages 分级 ────────────────────────────────────────────────────

test('auditMessages：漏禁用走 error，缺失走 warn', () => {
  const bad = auditMessages({ rows: [], enabled: ['otel'], missing: ['session-log-deepseek'], missingChokePoint: [], ok: false })
  const levels = bad.map(m => m.level)
  assert.deepEqual(levels, ['error', 'warn'])
  assert.match(bad[0].message, /otel/)
  assert.match(bad[1].message, /session-log-deepseek/)
})

test('auditMessages：扼守型 row 缺失走 error，且不与普通缺失混在同一条', () => {
  const msgs = auditMessages({
    rows: [],
    enabled: [],
    missing: ['otel', 'session-log-deepseek'],
    missingChokePoint: ['otel'],
    ok: true,
  })
  // 扼守型 error 在前，普通缺失 warn 在后
  assert.deepEqual(msgs.map(m => m.level), ['error', 'warn'])
  assert.match(msgs[0].message, /扼守型/)
  assert.match(msgs[0].message, /otel/)
  assert.doesNotMatch(msgs[0].message, /session-log-deepseek/, '普通缺失不该混进扼守型的 error')
  assert.match(msgs[1].message, /session-log-deepseek/)
  assert.doesNotMatch(msgs[1].message, /otel/, '已按扼守型报过的 row 不该在 warn 里重复')
})

test('auditMessages：扼守型缺失 + 漏禁用 → 两条 error，顺序为「正在上报」优先', () => {
  const msgs = auditMessages({
    rows: [],
    enabled: ['session-telemetry-otel'],
    missing: ['otel'],
    missingChokePoint: ['otel'],
    ok: false,
  })
  assert.deepEqual(msgs.map(m => m.level), ['error', 'error'])
  assert.match(msgs[0].message, /session-telemetry-otel/, '正在上报的排最前')
  assert.match(msgs[1].message, /扼守型/)
})

test('auditMessages：全部生效且无缺失 → 只有一条 info', () => {
  const good = auditMessages({ rows: new Array(7).fill({}), enabled: [], missing: [], missingChokePoint: [], ok: true })
  assert.equal(good.length, 1)
  assert.equal(good[0].level, 'info')
  assert.match(good[0].message, /7 条 patch 已生效/)
})

test('auditMessages：只有缺失、没有漏禁用 → 只有 warn，不出 info', () => {
  const msgs = auditMessages({ rows: [], enabled: [], missing: ['otel'], missingChokePoint: [], ok: true })
  assert.deepEqual(msgs.map(m => m.level), ['warn'])
})

test('auditMessages：能带上 DSH 版本号', () => {
  const msgs = auditMessages({ rows: [], enabled: ['otel'], missing: [], missingChokePoint: [], ok: false }, { version: '0.2.3-alpha.4' })
  assert.match(msgs[0].message, /0\.2\.3-alpha\.4/)
})

// ── readAuditEnabled ──────────────────────────────────────────────────────

test('readAuditEnabled：缺省为 true，兼容 volatile get()，get() 抛错也回 true', () => {
  assert.equal(readAuditEnabled(undefined), true)
  assert.equal(readAuditEnabled({}), true)
  assert.equal(readAuditEnabled({ auditPatches: true }), true)
  assert.equal(readAuditEnabled({ auditPatches: false }), false)
  assert.equal(readAuditEnabled({ auditPatches: { get: () => true } }), true)
  assert.equal(readAuditEnabled({ auditPatches: { get: () => false } }), false)
  assert.equal(readAuditEnabled({ auditPatches: { get: () => { throw new Error('x') } } }), true)
})

// ── B. 与真实 cordis.patch.yml 对账 ─────────────────────────────────────────

/** 从 patch 文件里抽出所有 `- id: xxx` 且紧随 `disabled: true` 的 row id。 */
function parsePatchedIds(text) {
  const ids = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*-\s+id:\s*(\S+)\s*$/)
    if (!m) continue
    // 往下找第一条非空、非注释行，看是不是 disabled: true
    for (let k = i + 1; k < lines.length; k++) {
      const line = lines[k].trim()
      if (line === '' || line.startsWith('#')) continue
      if (/^disabled:\s*true\s*$/.test(line)) ids.push(m[1])
      break
    }
  }
  return ids
}

test('真实 cordis.patch.yml：禁用的 row 与 GUARDED_ROWS 完全一致', () => {
  const text = readFileSync(PATCH_FILE, 'utf8')
  const patched = parsePatchedIds(text)

  assert.ok(patched.length > 0, 'patch 文件里没解析到任何 disabled row，解析逻辑或文件有问题')

  const declared = [...GUARDED_ROWS].sort()
  const actual = [...patched].sort()
  assert.deepEqual(
    actual,
    declared,
    'cordis.patch.yml 的禁用清单与 audit.js 的 GUARDED_ROWS 不一致：' +
      '改了 YAML 要同步改常量，否则自检会漏掉或多报。',
  )
})

test('真实 cordis.patch.yml：每条禁用都带 config: {}', () => {
  // loader 语义：基线 row 自带 config 时，只写 disabled: true 不会命中。
  const text = readFileSync(PATCH_FILE, 'utf8')
  const blocks = text.split(/^\s*-\s+id:\s*/m).slice(1)
  for (const block of blocks) {
    const name = block.split('\n')[0].trim()
    if (!/disabled:\s*true/.test(block)) continue
    assert.match(
      block,
      /config:\s*\{\s*\}/,
      `row ${name} 缺 config: {} ；只写 disabled: true 可能不生效`,
    )
  }
})

test('真实 cordis.patch.yml：可选 row 清单是 GUARDED_ROWS 的子集', () => {
  for (const id of PROFILE_OPTIONAL_ROWS) {
    assert.ok(GUARDED_ROWS.includes(id), `optional row ${id} 不在 GUARDED_ROWS 里，永远不会被自检`)
  }
})

test('扼守型 row 清单是 GUARDED_ROWS 的子集，且与可选 row 不重叠', () => {
  for (const id of CHOKE_POINT_ROWS) {
    assert.ok(GUARDED_ROWS.includes(id), `扼守型 row ${id} 不在 GUARDED_ROWS 里，永远不会被自检`)
    assert.ok(
      !PROFILE_OPTIONAL_ROWS.includes(id),
      `扼守型 row ${id} 同时被标成可选，分级会自相矛盾`,
    )
  }
})
