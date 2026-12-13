/**
 * dsh-npie-fold — React 来源回归守卫（0.3.0 适配）。
 *
 * 事故形态（dsh 0.3.0-rc.1 实测）：
 *   宿主**不再把 React 挂到全局**（`window.React` = undefined，页面全局只剩
 *   `__ModuleLoader__`）。折叠插件的外壳是 `factory: () => {…}`，源里靠
 *   `resolveReact()` 读全局 ⇒ 恒 null ⇒ 标记组件注册不上 ⇒「长文本粘贴转
 *   文件」整块静默失效（折叠本身不受影响，所以没有任何报错，只有一条 warn）。
 *
 * 判据分两层，缺一不可：
 *   ① **静态**：产物外壳必须是 `factory: (require) =>`（否则模块工厂拿不到
 *      `require('react')`，运行期再怎么写都取不到 React）。
 *   ② **行为**：把产物真的放进沙箱，删掉全局 React，只给一个
 *      `require('react')`，`resolveReact()` 必须返回那一份 —— 这条是「外壳
 *      改了但源没改」与「源改了但外壳没改」都能抓住的那条。
 *
 * 反向对照：同一份产物在**只有全局 React** 的沙箱里也必须取到（旧宿主的
 * 路径不能被我这次改动弄坏）。
 *
 * 不启浏览器：React 来源是模块解析问题，不是布局问题。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const BUILT = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** 把产物装进沙箱，返回插件导出。 */
function loadPlugin({ withGlobalReact, withRequire, patch }) {
  const fakeReact = {
    createElement: () => null,
    useRef: () => ({ current: null }),
    useEffect: () => {},
  }
  const win = {}
  if (withGlobalReact) win.React = fakeReact
  // 宿主 Web 加载器的替身：产物第一句就是 window.__ModuleLoader__.load({...})。
  win.__ModuleLoader__ = { load: (m) => { win.__plugin = m } }
  const sandbox = {
    window: win,
    document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), head: { appendChild() {} } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console: { log() {}, info() {}, warn() {}, error() {} },
  }
  sandbox.globalThis = sandbox
  sandbox.window.document = sandbox.document
  vm.createContext(sandbox)
  vm.runInContext(typeof patch === 'function' ? patch(BUILT) : BUILT, sandbox, { filename: 'client.js' })
  const mod = sandbox.window.__plugin
  assert.ok(mod && typeof mod.factory === 'function', '产物没有向 __ModuleLoader__ 注册 factory')
  const req = withRequire
    ? (id) => {
      if (id === 'react') return fakeReact
      throw new Error(`unexpected require(${id})`)
    }
    : undefined
  const api = mod.factory(req)
  return { api, fakeReact }
}

test('产物外壳必须接收 require 形参', () => {
  assert.match(BUILT, /factory:\s*\(\s*require\s*\)\s*=>/)
})

test('反向对照：外壳退回 `factory: ()` 时，0.3.0 现场必须取不到 React', () => {
  // 比「源码里没有旧写法」更硬：真的把外壳改坏，行为判据必须红。
  // （字符串扫描会被注释里的反例命中 —— 本文件顶上就抄了旧写法。）
  const { api } = loadPlugin({
    withGlobalReact: false,
    withRequire: true,
    patch: (text) => text.replace(/factory:\s*\(\s*require\s*\)\s*=>/, 'factory: () =>'),
  })
  assert.equal(api.resolveReact(), null)
})

test('0.3.0 现场（无全局 React，只有 require("react")）能取到 React', () => {
  const { api, fakeReact } = loadPlugin({ withGlobalReact: false, withRequire: true })
  assert.equal(api.resolveReact(), fakeReact)
})

test('旧宿主现场（只有全局 React，没有 require）仍然能取到 React', () => {
  const { api, fakeReact } = loadPlugin({ withGlobalReact: true, withRequire: false })
  assert.equal(api.resolveReact(), fakeReact)
})

test('两条来源都没有时返回 null，不抛', () => {
  const { api } = loadPlugin({ withGlobalReact: false, withRequire: false })
  assert.equal(api.resolveReact(), null)
})
