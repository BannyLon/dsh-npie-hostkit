/**
 * 版本门护栏：拦住「把 @deepseek-ai/dsh-* 写进 peerDependencies」这一类回归。
 *
 * 2026-12-06 的事故：本插件曾把 `@deepseek-ai/dsh-typert-protocol` 写成 peer 并锁死为 0.2.3-alpha.2。
 * DSH 内核升到 0.2.3-alpha.4 后，插件页直接报「不兼容」，整个 bundle 被拒载、插件行变成 inactive。
 *
 * 判据来源（宿主真实实现，只读参考）：
 *   @deepseek-ai/dsh-app-boot/src/plugin-compatibility.ts → unmetRequirements()
 *   1. 顶层 engines.dsh 存在 → 只比对它，peerDependencies 被忽略；
 *   2. 否则遍历 peerDependencies，凡 @deepseek-ai/dsh 或 @deepseek-ai/dsh-* 的条目都要能被内核版本满足；
 *   3. dsh.engines（嵌套）与 dsh.compat 宿主从不读取，属于文档性声明。
 *
 * 因此「无 dsh-* peer」才是跨内核升级不炸的关键，本测试用机械判据把它钉住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url))
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

/** 内核每次升级会把这些包统一重编号，任何写死的版本都会在下次升级时变成「不兼容」。 */
const CORE_NAME = /^@deepseek-ai\/dsh(-|$)/

const isCorePackage = name => CORE_NAME.test(name)

/** 匹配「整条范围就是一个精确版本」，如 `0.2.3-alpha.4`。 */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

test('peerDependencies 不得出现 @deepseek-ai/dsh-*（内核重编号包）', () => {
  const peers = Object.keys(manifest.peerDependencies ?? {})
  const violations = peers.filter(isCorePackage)
  assert.deepEqual(
    violations,
    [],
    `peerDependencies 里出现了内核包 ${JSON.stringify(violations)}；`
    + '内核一升级就会被兼容性闸门判「不兼容」，请改用自带的 devDependencies 副本 + 顶层 engines.dsh 宽松范围。',
  )
})

test('dependencies 也不得写死内核包版本', () => {
  // 依赖里写死同样会因为解析到旧副本而与运行中的内核错配；本插件只在 devDependencies 锁协议副本。
  const deps = Object.keys(manifest.dependencies ?? {})
  assert.deepEqual(deps.filter(isCorePackage), [], `dependencies 里出现了内核包 ${JSON.stringify(deps)}`)
})

test('顶层 engines.dsh 必须是宽松范围，不得精确到某个内核版本', () => {
  // 2026-12-13 修正：闸门只读**顶层** engines.dsh（unmetRequirements）。
  // 之前写在 dsh.engines.dsh 里宿主从不读取，等于声明无效、闸门形同虚设。
  const range = manifest.engines?.dsh
  assert.equal(typeof range, 'string', 'package.json 必须在顶层 engines.dsh 声明内核范围')
  // 精确版本（如 0.2.3-alpha.4）会把插件钉死在一个内核上，升级即被闸门拒载。
  assert.ok(!EXACT_VERSION.test(range), `engines.dsh 不得是精确版本，实际是 ${range}`)
  assert.ok(range.includes('>='), `engines.dsh 应为下限式宽松范围，实际是 ${range}`)
  // 嵌套位置不再使用，防止有人又写回去（写了也不生效，只会误导读者）。
  assert.equal(manifest.dsh?.engines?.dsh, undefined, 'dsh.engines.dsh 已废弃，请只写顶层 engines.dsh')
})

test('bundle 与 client 声明保持可用（被拒载事故不得复现）', () => {
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh?.client?.platform, 'web')
  assert.ok(manifest.exports?.['.'] === './index.js')
  assert.ok(manifest.exports?.['./client'] === './client.js')
})
