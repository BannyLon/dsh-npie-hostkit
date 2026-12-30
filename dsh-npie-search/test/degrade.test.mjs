/**
 * degrade.test.mjs —— 宿主不给东西时，插件必须闭嘴。
 *
 * 为什么单独一条文件：这类错误不写在断言里就一定复发。真实宿主在冷启动、
 * 断连、服务未就绪时本来就会缺服务；这时候抛一条 TypeError 出去，会把一个
 * 「本来只是不生效」的情况变成「看起来像插件坏了」。
 *
 * 判据直接跑**构建产物**（client.js），不是源码 —— 宿主 eval 的是产物，
 * 验源码等于验了个别的东西。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const BUNDLE = readFileSync(join(ROOT, 'client.js'), 'utf8')

/** 最小的 React 替身：只满足工厂里的类型检查。 */
const FAKE_REACT = {
  createElement: () => ({ type: 'div' }),
  useState: (value) => [value, () => {}],
  useReducer: (_reducer, initial) => [initial, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
}

/**
 * 在一个隔离的全局环境里加载产物，避免各用例互相污染 window/document。
 * @param {object} options - 选项。
 * @param {object|null} options.react - 交给 factory 的 React。
 * @param {boolean} options.document - 是否伪造 document。
 * @returns {object} 产物的导出面。
 */
function loadBundle({ react = FAKE_REACT, document: withDocument = true } = {}) {
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  let captured = null

  globalThis.window = {
    __ModuleLoader__: {
      // 宿主真实的调用形状：factory(require)，require 只在这里出现一次。
      load: ({ factory }) => { captured = factory(() => react) },
    },
  }
  if (withDocument) {
    globalThis.document = {
      head: { appendChild() {} },
      body: { setAttribute() {} },
      getElementById: () => null,
      createElement: () => ({ setAttribute() {}, remove() {}, style: {} }),
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: () => [],
      documentElement: { lang: 'zh-CN' },
    }
  } else {
    delete globalThis.document
  }

  try {
    // 宿主也是用 eval 的方式跑这份产物，这里保持一致。
    new Function(BUNDLE)()
  } finally {
    globalThis.window = previousWindow
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
  return captured
}

test('产物能加载，并且导出 apply', () => {
  const exported = loadBundle()
  assert.ok(exported !== null, '产物没有向宿主注册自己')
  assert.equal(typeof exported.apply, 'function', '缺少 apply，宿主不会调用它')
})

test('宿主连 slots 都没有：静默不生效，不抛', () => {
  const exported = loadBundle()
  assert.doesNotThrow(() => exported.apply({}, () => FAKE_REACT))
})

test('宿主每次取服务都抛错：静默不生效，不抛', () => {
  const exported = loadBundle()
  const throwing = {
    slots: { inject: (_name, factory) => factory(), register: () => () => {} },
    get() { throw new Error('service unavailable') },
  }
  assert.doesNotThrow(() => exported.apply(throwing, () => FAKE_REACT))
})

test('宿主拒绝注册插槽：不抛（只打一条 warning 给排查用）', () => {
  const exported = loadBundle()
  const refusing = {
    slots: {
      inject: (_name, factory) => factory(),
      register: () => { throw new Error('refused') },
    },
    get() { return undefined },
  }
  assert.doesNotThrow(() => exported.apply(refusing, () => FAKE_REACT))
})

test('没有 React：静默不生效，不抛', () => {
  const exported = loadBundle({ react: undefined })
  assert.doesNotThrow(() => exported.apply({}, () => undefined))
})

test('没有插槽系统时不留残留样式', () => {
  // loadBundle 会还原全局，所以这里先拿到导出面，再自己造一个记录 appendChild 的 document。
  const exported = loadBundle()
  const appended = []
  globalThis.document = {
    head: { appendChild: (node) => appended.push(node) },
    getElementById: () => null,
    createElement: () => ({ setAttribute() {}, remove() { this.removed = true }, style: {} }),
    addEventListener() {},
    removeEventListener() {},
    documentElement: { lang: 'zh-CN' },
  }
  try {
    // 宿主没有 slots，也没有 effect：样式插进去了就必须自己收掉。
    exported.apply({}, () => FAKE_REACT)
    const stillThere = appended.filter((node) => node.removed !== true)
    assert.equal(stillThere.length, 0, '插件不生效时不该把样式留在页面里')
  } finally {
    delete globalThis.document
  }
})

/* ────────────────────── 键位接管 ────────────────────── */

/**
 * 造一个「配置先 loading、过一会儿才 ready」的假宿主。
 * 这是真机上的真实时序：插件 apply 比宿主读完 keybindings.json 早。
 * @param {object} options - 选项。
 * @returns {object} 假 shortcuts 服务与记录。
 */
function createSlowShortcuts({ readyAfter = 1, supportSubscribe = true } = {}) {
  const record = { edits: [], polls: 0 }
  let listeners = []
  let sequence = 0
  let snapshot = { revision: 'rev-0', sequence, status: 'loading' }

  const publish = () => {
    snapshot = { ...snapshot, sequence: ++sequence, revision: `rev-${sequence}` }
    for (const listener of [...listeners]) listener()
  }

  return {
    record,
    service: {
      config: {
        getSnapshot: () => {
          record.polls += 1
          // 第 readyAfter 次读之后才变成 ready —— 模拟文件读完的那一刻。
          if (snapshot.status === 'loading' && record.polls > readyAfter) {
            snapshot = { ...snapshot, status: 'ready', sequence: ++sequence, revision: `rev-${sequence}` }
            for (const listener of [...listeners]) listener()
          }
          return snapshot
        },
        subscribe: (listener) => {
          if (!supportSubscribe) throw new Error('no subscribe')
          listeners.push(listener)
          return () => { listeners = listeners.filter((l) => l !== listener) }
        },
      },
      edit: async (edit, revision) => {
        record.edits.push({ edit, revision })
        if (snapshot.status === 'loading') return { status: 'not-ready', snapshot }
        if (revision !== snapshot.revision) return { status: 'stale', snapshot }
        snapshot = { ...snapshot, sequence: ++sequence, revision: `rev-${sequence}` }
        return { status: 'saved', snapshot }
      },
    },
    /** 推一次配置变化（模拟宿主读完文件后主动推送）。 */
    publish,
  }
}

test('配置还在 loading 时，不能直接放弃接管 ⌘K', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service, record } = createSlowShortcuts({ readyAfter: 3 })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 3000 })
    assert.equal(ok, true, '配置从 loading 转 ready 后应当成功接管')
    assert.deepEqual(record.edits[0].edit, { type: 'set', id: 'npie.searchPanel.open', binding: { code: 'KeyK', modifiers: ['primary'] } })
    // 这里没有 conflict ⇒ 不许顺手把宿主的 session.search 也清掉（见上一条判据）。
    assert.equal(record.edits.length, 1, '没有冲突时只该投一次')
  } finally {
    delete globalThis.localStorage
  }
})

test('拿不到订阅时，轮询也要能等到配置就绪', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service } = createSlowShortcuts({ readyAfter: 2, supportSubscribe: false })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 3000 })
    assert.equal(ok, true, '没有 subscribe 时应当靠轮询等到 ready')
  } finally {
    delete globalThis.localStorage
  }
})

/**
 * dsh 0.3.0-rc.1 的 revision 是**流动的**（依据宿主 `dsh-client-shortcuts` 源码）：
 *   · `ShortcutPersistence.accept()` 每调用一次就换一个新 UUID 当 revision；
 *   · `ShortcutsService.register()` **每次都会** `syncDefinitions()` →
 *     `adapter.get()` → `setDefinitions()` → `accept()`，又换一次（异步）；
 *   · `edit(edit, revision)` 先比较 revision 再写盘，不等就 `stale`。
 * 启动期各插件陆续注册命令，所以「读到的 revision」到「拿去写盘」之间必然被换掉：
 * 真机日志 `edit set npie.searchPanel.open -> stale`，⌘K 一直抢不下来。
 *
 * 注意：服务的 `readCurrent()` **不在对外接口上**（只在持久层与 web adapter 内部），
 * 所以判据不许假设它存在 —— 只能靠 `config.getSnapshot()` 重读 published revision。
 *
 * 反向对照：世界一直不让步时必须有界退出并如实报失败，否则判据会变成恒真式。
 */
function createChurningShortcuts({ staleTimes = 1, hostHolds = true, failAfterRelease = false, webRefusal = false } = {}) {
  const record = { edits: [] }
  let sequence = 4
  let published = 'rev-0'
  const publish = () => { sequence += 1; published = `rev-${sequence}`; return published }
  const left = new Map()
  const wanted = { code: 'KeyK', modifiers: ['primary'] }
  // 宿主 `session.search` 手里有没有 ⌘K：`set` 成 null 才算让开，`reset` 回到默认。
  let hostBinding = hostHolds ? wanted : null
  let released = false
  const service = {
    config: {
      // 服务层 `publish` → `registry.configure(snapshot)`：发布快照跟着持久层走。
      getSnapshot: () => ({ status: 'ready', revision: published, sequence }),
      subscribe: () => () => {},
    },
    edit: async (edit, revision) => {
      record.edits.push({ id: edit.id, type: edit.type, revision, binding: edit.binding })
      const remaining = left.get(edit.id) ?? staleTimes
      if (remaining > 0) {
        // 就在「读到 revision」与「拿去写盘」之间，别的插件注册命令把 revision 换掉了。
        left.set(edit.id, remaining - 1)
        publish()
        return { status: 'stale', snapshot: { revision: published, sequence } }
      }
      if (revision !== published) return { status: 'stale', snapshot: { revision: published, sequence } }
      if (edit.id === 'session.search') {
        hostBinding = edit.type === 'reset' ? wanted : edit.binding
        released = edit.binding === null
        publish()
        return { status: 'saved', snapshot: { revision: published, sequence } }
      }
      if (released && failAfterRelease) {
        publish()
        return { status: 'write-failed', snapshot: { revision: published, sequence } }
      }
      // web 运行时：宿主 `bindingIssue()` 对浏览器保留键回 unsupported-browser，
      // 和「别人占着」是两件事，不能混为一谈。
      if (webRefusal) {
        return { status: 'conflict', issue: 'unsupported-browser', conflicts: [], snapshot: { revision: published, sequence } }
      }
      // ★ 宿主 protocol 的 `displaced` 分支：谁想把别人还占着的默认键位抢走，直接 conflict。
      if (hostBinding !== null) {
        return { status: 'conflict', conflicts: ['session.search'], snapshot: { revision: published, sequence } }
      }
      publish()
      return { status: 'saved', snapshot: { revision: published, sequence } }
    },
  }
  return { service, record }
}

test('用户的 ⌘K 已经不在宿主手里：只投一次，不许乱动别人的键位', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service, record } = createChurningShortcuts({ staleTimes: 0, hostHolds: false })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 1000 })
    assert.equal(ok, true)
    assert.deepEqual(record.edits.map((row) => row.id), [exported.COMMAND_ID],
      '没有冲突时不该去动 session.search（否则会抹掉用户自己的设置）')
  } finally {
    delete globalThis.localStorage
  }
})

test('宿主占着 ⌘K 时：先让它松手再占位（0.3.0-rc.1 的顺序）', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service, record } = createChurningShortcuts({ staleTimes: 0, hostHolds: true })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 1000 })
    assert.equal(ok, true, '让开之后必须真的拿到键位')
    assert.deepEqual(record.edits.map((row) => row.id),
      [exported.COMMAND_ID, 'session.search', exported.COMMAND_ID],
      '必须「先试 → 被拒 → 让它松手 → 再占」，顺序反了必被 conflict')
    assert.equal(record.edits[1].binding, null, '让开就是显式设成 null')
    assert.deepEqual(record.edits[2].binding, exported.WANTED_BINDING)
  } finally {
    delete globalThis.localStorage
  }
})

test('松手之后仍然抢不到：必须 reset 回滚，不能白丢 ⌘K', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service, record } = createChurningShortcuts({ staleTimes: 0, hostHolds: true, failAfterRelease: true })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 1000 })
    assert.equal(ok, false, '抢不到就如实返回 false')
    const last = record.edits[record.edits.length - 1]
    assert.equal(last.id, 'session.search', '最后一步必须把宿主那条还回去')
    assert.equal(last.type, 'reset', '用 reset 回到默认，而不是猜一个键位写回去')
  } finally {
    delete globalThis.localStorage
  }
})

test('web 运行时宿主禁了 ⌘K（unsupported-browser）：只说明一次，不去动宿主键位', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service, record } = createChurningShortcuts({ staleTimes: 0, webRefusal: true })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 1000 })
    assert.equal(ok, false)
    assert.deepEqual(record.edits.map((row) => row.id), [exported.COMMAND_ID],
      '宿主策略拒绝时不该再去清 session.search（那会白丢宿主的搜索键）')
  } finally {
    delete globalThis.localStorage
  }
})

test('启动期 revision 被 register→syncDefinitions 换掉：重读之后仍然抢到 ⌘K', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const { service, record } = createChurningShortcuts({ staleTimes: 2, hostHolds: false })
  const maxAttempts = exported.MAX_EDIT_ATTEMPTS ?? 6
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 1000 })
    assert.equal(ok, true, 'revision 被别人换掉之后，靠重读发布快照仍应拿到键位')
    assert.equal(record.edits.length, 3, '被拒 2 次 ⇒ 一共投 3 次')
    assert.equal(new Set(record.edits.map((row) => row.revision)).size, 3,
      '每次重投都必须换用新的 revision，不能拿旧的硬撞')
    assert.ok(record.edits.length <= maxAttempts, '重投必须有界')
  } finally {
    delete globalThis.localStorage
  }
})

test('反向对照：世界一直不让步时必须如实失败（不能装作抢到）', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const maxAttempts = exported.MAX_EDIT_ATTEMPTS ?? 6
  let sequence = 0
  let published = 'rev-x'
  const edits = []
  const hostile = {
    config: { getSnapshot: () => ({ status: 'ready', revision: published, sequence }), subscribe: () => () => {} },
    // 每次投递前都有人抢先改一次：我们永远不会赢。
    edit: async (edit, revision) => {
      edits.push(revision)
      sequence += 1
      published = `rev-y${sequence}`
      return { status: 'stale', snapshot: { revision: published, sequence } }
    },
  }
  try {
    const ok = await exported.applyBinding(hostile, { timeoutMs: 300 })
    assert.equal(ok, false, '抢不到就必须返回 false，不许谎报成功')
    assert.equal(edits.length, maxAttempts, '必须有界退出，重投次数等于上限')
  } finally {
    delete globalThis.localStorage
  }
})

test('世界没动（revision 没前进）时不再重投同一个值', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const edits = []
  const stuck = {
    config: { getSnapshot: () => ({ status: 'ready', revision: 'rev-1', sequence: 1 }), subscribe: () => () => {} },
    // 防御性判据：回的还是我们刚投的那个 revision ⇒ 再投一次毫无意义。
    edit: async (edit, revision) => {
      edits.push(revision)
      return { status: 'stale', snapshot: { revision } }
    },
  }
  try {
    const ok = await exported.applyBinding(stuck, { timeoutMs: 300 })
    assert.equal(ok, false)
    assert.equal(edits.length, 1, 'revision 没变就不该重投')
  } finally {
    delete globalThis.localStorage
  }
})

test('配置永远不 ready：不动用户键位，安静返回 false', async () => {
  const exported = loadBundle()
  globalThis.localStorage = undefined
  const edits = []
  const neverReady = {
    config: { getSnapshot: () => ({ status: 'loading', revision: 'rev-0', sequence: 0 }), subscribe: () => () => {} },
    edit: async (edit) => { edits.push(edit); return { status: 'not-ready' } },
  }
  try {
    const ok = await exported.applyBinding(neverReady, { timeoutMs: 400 })
    assert.equal(ok, false)
    assert.equal(edits.length, 0, '读不到配置时一个字节都不该写')
  } finally {
    delete globalThis.localStorage
  }
})

test('已经记过账就不再重复改键（不覆盖用户自己的设置）', async () => {
  const exported = loadBundle()
  const store = new Map([['dsh.npie-search.claimed.v1', 'done']])
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  }
  const { service, record } = createSlowShortcuts({ readyAfter: 0 })
  try {
    const ok = await exported.applyBinding(service, { timeoutMs: 1000 })
    assert.equal(ok, false)
    assert.equal(record.edits.length, 0, '记过账之后不许再动键位配置')
  } finally {
    delete globalThis.localStorage
  }
})

/* ────────────────────── React 获取路径 ────────────────────── */

/**
 * apply 需要 document 才肯干活（浏览器半区没有 document 就没有意义）。
 * loadBundle 会还原全局，所以验 apply 之前得自己给一个。
 * @param {function} run - 在配有 document 的环境里执行。
 * @returns {*} run 的返回值。
 */
function withDom(run) {
  const previous = globalThis.document
  globalThis.document = {
    head: { appendChild() {} },
    body: { setAttribute() {} },
    getElementById: () => null,
    createElement: () => ({ setAttribute() {}, remove() {}, style: {} }),
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
    documentElement: { lang: 'zh-CN' },
  }
  const restore = () => {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
  let result
  try { result = run() } catch (error) { restore(); throw error }
  // 传进来的是 async 函数时必须等它跑完再还原 —— 否则 finally 抢在 await 之前执行，
  // 异步调度的 apply 醒来时 document 已经没了，测试会误报「没注册」。
  if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
    return result.finally(restore)
  }
  restore()
  return result
}

test('apply 能从 factory 拿到的 require 里取到 React', () => {
  // 这条守的是一个真实事故：apply(ctx, config) 的第二个参数是 Cordis 的配置对象，
  // 不是 require。第一版把 config 当 require 用，真机上插件「装上了但什么都不做」。
  const exported = loadBundle()
  const registered = []
  const ctx = {
    slots: {
      inject: (name, factory) => factory(),
      register: (spec) => { registered.push(spec.id); return () => {} },
    },
    get() { return undefined },
  }

  withDom(() => exported.apply(ctx))

  assert.ok(registered.includes('dsh-npie-search:panel'),
    'apply 必须在 React 可用时真的注册面板 —— 没注册说明 React 没取到')
})

test('apply 不看第二个参数（那是配置对象，不是 require）', () => {
  // 反向断言：就算宿主传了一个看起来像函数的配置，也不能靠它取 React。
  // 真正的来源只有 factory 的 require。
  const exported = loadBundle()
  const registered = []
  const ctx = {
    slots: {
      inject: (name, factory) => factory(),
      register: (spec) => { registered.push(spec.id); return () => {} },
    },
    get() { return undefined },
  }
  const misleadingConfig = () => ({ useState: () => [false, () => {}] })
  withDom(() => exported.apply(ctx, misleadingConfig))
  assert.ok(registered.length > 0, '取 React 不该依赖 apply 的第二个参数')
})

test('factory 没给 require 时，apply 安静禁用而不是抛错', () => {
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  let captured = null
  globalThis.window = { __ModuleLoader__: { load: ({ factory }) => { captured = factory(undefined) } } }
  globalThis.document = {
    head: { appendChild() {} },
    getElementById: () => null,
    createElement: () => ({ setAttribute() {}, remove() {}, style: {} }),
    addEventListener() {},
    removeEventListener() {},
    documentElement: { lang: 'zh-CN' },
  }
  try {
    new Function(BUNDLE)()
    assert.doesNotThrow(() => captured.apply({ slots: { inject() {}, register() {} } }))
  } finally {
    globalThis.window = previousWindow
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

/* ────────────────────── 插件根 inject ────────────────────── */

test('宿主侧 inject 不得声明浏览器侧服务', () => {
  // 这条判据第一版写反了：断言 index.js 必须声明 slots。
  // 事实是 slots/locale/sessions 都只存在于浏览器侧，宿主进程里没有；
  // 宿主侧声明一个不存在的服务，插件行会永久 pending，浏览器半区永不加载。
  // 参照 theme 和 fold：它们的宿主侧 inject 只有真实存在的 webServer。
  const clientOnly = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'shortcuts']
  return import('../index.js').then((mod) => {
    assert.ok(Array.isArray(mod.inject), 'index.js 必须导出 inject 数组')
    for (const name of clientOnly) {
      assert.ok(!mod.inject.includes(name),
        `${name} 是浏览器侧服务，宿主侧声明它会让插件行永久 pending`)
    }
  })
})

test('宿主侧 inject 为空（宿主半区是空壳，不用任何宿主服务）', async () => {
  const mod = await import('../index.js')
  assert.deepEqual(mod.inject, [], '宿主半区不做事，就不该声明宿主服务')
})

test('浏览器半区必须导出 inject，且含 slots', () => {
  // 宿主对未声明服务的访问是硬校验：`cannot get property "slots" without inject`。
  // 这个错误只出现在「插件」页的一行小字里，界面表现是「装上了但什么都没发生」。
  // index.js 的 inject 是宿主侧的，管不到浏览器侧 —— 两边都要有。
  const exported = loadBundle()
  assert.ok('inject' in exported, 'client.js 必须导出 inject（浏览器侧 Cordis 只认它）')
  assert.ok(Array.isArray(exported.inject), 'inject 必须是数组')
  assert.ok(exported.inject.includes('slots'), 'inject 必须包含 slots')
})

test('浏览器侧 inject 必须声明六个服务', () => {
  // 这条判据改过三次，前两次都基于当时的错误假设，记在这里免得再绕回去：
  //
  //   v1：断言 locale/sessions/... 是「可选、能降级」，**不该**进 inject。→ 错。
  //   v2：断言六个全进 inject，同时**也改了** dsh.client.inject（包名清单）。→ 插件完全不激活，
  //       但真凶是后者，我当时错怪了服务名清单。
  //   v3（现在）：六个服务全进 inject，dsh.client.inject 保持不写。
  //
  // 真机实测（探针插件逐个验证）：不在 inject 里声明，读它就是
  // `cannot get property "X" without inject` —— Cordis 在 Proxy 的 get trap 里硬拦截，
  // `ctx.get(name, false)` 的非 strict 模式**绕不过去**（拦截发生在属性访问那一层，
  // 还没轮到 strict 参数起作用）。声明之后六个全部 found: true（get-strict），插件正常激活。
  const exported = loadBundle()
  const required = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'shortcuts']
  assert.deepEqual([...exported.inject].sort(), [...required].sort(),
    'inject 必须恰好是这六个服务；少一个就读不到，多一个会拖累激活')
})

test('浏览器半区必须导出 inject，且含 slots', () => {
  // 宿主对未声明服务的访问是硬校验：`cannot get property "slots" without inject`。
  // 这个错误只出现在「插件」页的一行小字里，界面表现是「装上了但什么都没发生」。
  // index.js 的 inject 是宿主侧的，管不到浏览器侧 —— 两边都要有。
  const exported = loadBundle()
  assert.ok('inject' in exported, 'client.js 必须导出 inject（浏览器侧 Cordis 只认它）')
  assert.ok(Array.isArray(exported.inject), 'inject 必须是数组')
  assert.ok(exported.inject.includes('slots'), 'inject 必须包含 slots')
})

test('safeGet 不能把真实服务当成空对象丢掉', () => {
  // Cordis 的服务实例被 Proxy 包装，`Object.keys()` **恒为空数组**。
  // 曾经为「区分未声明服务」加过 `Object.keys(value).length === 0 → null` 的判空，
  // 结果把所有真实服务都误杀了：installCommand 直接 return，改键从未执行，
  // 表现就是「⌘K 还是宿主的」。这条判据守着那个事故。
  const exported = loadBundle()
  class ServiceLike {
    register() { return () => {} }
    get config() { return { getSnapshot: () => ({ revision: 'r1' }) } }
  }
  const service = new ServiceLike()

  // 先证明这类实例的 Object.keys 确实是空的（前提成立）
  assert.equal(Object.keys(service).length, 0, '前提：服务实例的 Object.keys 为空')

  const ctx = { get: () => service }
  const got = exported.safeGet(ctx, 'shortcuts')
  assert.ok(got !== null, 'safeGet 不能因为 Object.keys 为空就丢弃真实服务')
  assert.equal(typeof got.register, 'function')
})

test('safeGet 对真正缺失的服务仍返回 null', () => {
  const exported = loadBundle()
  assert.equal(exported.safeGet({ get: () => undefined }, 'shortcuts'), null)
  assert.equal(exported.safeGet({ get: () => null }, 'shortcuts'), null)
  assert.equal(exported.safeGet({ get() { throw new Error('boom') } }, 'shortcuts'), null)
  assert.equal(exported.safeGet(null, 'shortcuts'), null)
})

test('插槽注册失败不能连带跳过快捷键安装', async () => {
  // 这是真机上「面板能弹、但 ⌘K 永远不生效」的根因：
  // 上一版在插槽注册外面写 `catch { return }`，插槽一出问题整个函数当场返回，
  // installCommand 一行都跑不到。两件事互相独立，必须各自尝试。
  const { Context } = await import('@deepseek-ai/cordis')
  const exported = loadBundle()
  const log = []
  const ctx = new Context()
  // 让 inject **本身**抛错，才能命中 installOverlay 里那段 catch。
  // 上一版只在 register 里抛，被 inject 内部的 try 吞掉了，判据因此守不住回归。
  ctx.provide('slots', {
    inject: () => { throw new Error('slot declaration refused') },
    register: () => () => {},
  })
  ctx.provide('locale', { getSnapshot: () => ({ active: 'zh-CN' }), subscribe: () => () => {} })
  ctx.provide('sessions', { list: { getSnapshot: () => ({ ids: [], byId: {} }), subscribe: () => () => {} }, search: async () => ({ ok: true, value: { items: [] } }) })
  ctx.provide('workspaces', { list: { getSnapshot: () => ({ items: [], archivedSessionIds: [] }), subscribe: () => () => {} } })
  ctx.provide('uiWorkspace', { openSession() {}, unarchiveSession: async () => {} })
  ctx.provide('shortcuts', {
    config: { getSnapshot: () => ({ status: 'ready', revision: 'r1', sequence: 1 }), subscribe: () => () => {} },
    register: (c) => { log.push('cmd:' + c.id); return () => {} },
    edit: async (e) => { log.push('edit:' + e.id); return { status: 'saved', snapshot: { revision: 'r2' } } },
  })

  await new Promise((r) => setTimeout(r, 150))
  // 关键：await 必须发生在 withDom **内部**。
  // apply 是异步调度的，如果在外面等，document 已经被还原，apply 第一行就 return 了 ——
  // 那样测出来的「没注册」是测试环境的问题，不是实现的问题。
  await withDom(async () => {
    ctx.plugin(exported)
    await new Promise((r) => setTimeout(r, 1200))
  })

  assert.ok(log.includes('cmd:npie.searchPanel.open'),
    '插槽注册失败时，快捷键命令仍必须注册（否则 ⌘K 永远不生效）')
})

test('面板开不了时，侧栏按钮不能拦住宿主的点击', () => {
  // 真机事故：上一版无条件 stopImmediatePropagation + open()。
  // 面板一旦没挂上，宿主原本的内联搜索也被拦掉 —— 用户看到的是「点了什么都没发生」，
  // 比装插件之前更糟。纪律：**先确认自己能接住，再拦宿主**。
  const exported = loadBundle()
  const listeners = []
  const previousElement = globalThis.Element
  const previousDocument = globalThis.document

  class FakeElement {
    closest() { return this }
    getAttribute() { return '搜索会话' }
  }
  globalThis.Element = FakeElement
  globalThis.document = {
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }),
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    head: { appendChild() {} },
    body: { appendChild() {} },
    getElementById: () => null,
    createElement: () => ({ setAttribute() {}, remove() {}, style: {}, appendChild() {} }),
    documentElement: { lang: 'zh-CN' },
  }

  try {
    // 情形 A：面板开不了 —— 不能拦
    let prevented = false
    const offA = exported.installSidebarButton(() => false)
    listeners[0].fn({
      target: new FakeElement(),
      preventDefault: () => { prevented = true },
      stopPropagation: () => {},
      stopImmediatePropagation: () => {},
    })
    assert.equal(prevented, false, '面板开不了时必须放行，让宿主的内联搜索照常工作')
    offA()

    // 情形 B：面板能开 —— 必须拦，否则两个搜索框会同时出现
    listeners.length = 0
    prevented = false
    const offB = exported.installSidebarButton(() => true)
    listeners[0].fn({
      target: new FakeElement(),
      preventDefault: () => { prevented = true },
      stopPropagation: () => {},
      stopImmediatePropagation: () => {},
    })
    assert.equal(prevented, true, '面板能开时要拦住宿主，避免两个搜索框同时出现')
    offB()
  } finally {
    globalThis.Element = previousElement
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('searchContent：远端就绪时走 searchx，回传超过 20 条的摘要', async () => {
  // 这是「突破 20 条」的接入点判据：浏览器侧 sessions.search 被宿主硬限 20，
  // dsh-npie-searchx 通过远端 cursor 翻页拿更多。远端就绪时必须优先用它。
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  let got = null
  globalThis.__npieSearchX = {
    ready: true,
    searchSessions: async (req) => {
      got = req
      const items = []
      for (let i = 0; i < 60; i++) items.push({ sessionId: 's' + i, snippet: 'snippet ' + i })
      return { items }
    },
  }
  try {
    const map = await exported.searchContent({ search: async () => ({ items: [] }) }, '关键词', new AbortController().signal)
    assert.equal(map.size, 60, '远端返回的 60 条要全部保留（突破 20）')
    assert.equal(got.limit, 60, '请求远端时传提速后的 limit=60（仍远超宿主 20 条上限）')
    assert.equal(got.query, '关键词')
  } finally {
    if (prev === undefined) delete globalThis.__npieSearchX
    else globalThis.__npieSearchX = prev
  }
})

test('searchContent：远端未就绪/失败时回退到宿主 sessions.search', async () => {
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  const host = { search: async () => ({ ok: true, value: { items: [{ sessionId: 'host1', snippet: 'host snippet' }] } }) }

  globalThis.__npieSearchX = { ready: false, searchSessions: async () => { throw new Error('should not be called') } }
  const a = await exported.searchContent(host, 'x', new AbortController().signal)
  assert.equal(a.get('host1'), 'host snippet', '未就绪时走宿主')

  globalThis.__npieSearchX = { ready: true, searchSessions: async () => { throw new Error('remote down') } }
  const b = await exported.searchContent(host, 'x', new AbortController().signal)
  assert.equal(b.get('host1'), 'host snippet', '远端抛错时也回退')

  try {
    if (prev === undefined) delete globalThis.__npieSearchX
    else globalThis.__npieSearchX = prev
  } catch (_) {}
})

/**
 * 0.4.1 真机契约：浏览器侧 `sessions.search()` 已移除，只剩 `searchStream(request, signal)`，
 * 它产出 `{type:'matches', items}` / `{type:'done'}` 的异步帧。
 * 旧判据只伪造 `search`，所以对「装了但搜不出正文」全绿——下面这组直接验新契约。
 */
function hostStream(requests, frames) {
  return {
    searchStream: (request, signal) => {
      requests.push({ request, signal })
      return (async function* () {
        for (const frame of frames) {
          signal?.throwIfAborted?.()
          yield frame
        }
      })()
    },
  }
}

test('searchContent：0.4.1 只有 searchStream 时，能从 matches 帧拿到摘要', async () => {
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  delete globalThis.__npieSearchX
  const requests = []
  const host = hostStream(requests, [
    { type: 'matches', items: [
      { sessionId: 'session-7db95ff1', field: 'user/message', snippet: '…dsh-npie-hostkit…' },
      { sessionId: 'session-7db95ff1', field: 'assistant/message', snippet: '重复命中应忽略' },
      { sessionId: 'session-other', field: 'user/message', snippet: '…dsh-npie-hostkit…' },
    ] },
    { type: 'matches', items: [{ sessionId: 's3', snippet: '' }] },
    { type: 'done', hasMore: false, available: true, complete: true },
  ])
  try {
    const map = await exported.searchContent(host, ' dsh-npie-hostkit ', new AbortController().signal)
    assert.equal(map.size, 2, '每条会话只保留一条非空摘要')
    assert.equal(map.get('session-7db95ff1'), '…dsh-npie-hostkit…')
    assert.equal(map.get('session-other'), '…dsh-npie-hostkit…')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].request.query, 'dsh-npie-hostkit', '请求词要 trim')
    assert.equal(requests[0].request.archived, 'exclude')
    assert.equal(requests[0].request.expanded, true, 'expanded:true 才能突破 20 条上限')
  } finally {
    if (prev !== undefined) globalThis.__npieSearchX = prev
  }
})

test('searchContent：远端就绪但回传空结果时，必须回退宿主 searchStream', async () => {
  // 这条守的是本次真机事故：远端过滤口径与 0.4.1 宿主不一致时返回 0 条，
  // 旧实现直接 return 空表，不再走宿主 ⇒ 正文关键词一律「没有匹配的会话」。
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  const requests = []
  const host = hostStream(requests, [
    { type: 'matches', items: [{ sessionId: 'from-host', snippet: '宿主摘要' }] },
    { type: 'done', available: true, complete: true },
  ])
  globalThis.__npieSearchX = { ready: true, searchSessions: async () => ({ items: [], count: 0 }) }
  try {
    const map = await exported.searchContent(host, 'dsh-npie-hostkit', new AbortController().signal)
    assert.equal(map.get('from-host'), '宿主摘要', '远端空结果不能截断降级链')
    assert.equal(requests.length, 1)
  } finally {
    if (prev === undefined) delete globalThis.__npieSearchX
    else globalThis.__npieSearchX = prev
  }
})

test('searchContent：远端超时时也回退宿主 searchStream，且不留悬挂计时器', async () => {
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  const requests = []
  const host = hostStream(requests, [
    { type: 'matches', items: [{ sessionId: 'slow-host', snippet: '超时兜底' }] },
    { type: 'done', available: true, complete: true },
  ])
  globalThis.__npieSearchX = {
    ready: true,
    searchSessions: () => new Promise(() => {}), // 永不 settle
  }
  try {
    const map = await exported.searchContent(host, '关键词', new AbortController().signal)
    assert.equal(map.get('slow-host'), '超时兜底', '远端卡住时必须超时回退')
    assert.ok(exported.CONTENT_SEARCH_TIMEOUT_MS >= 3000, '首次索引对账需要放宽超时预算')
  } finally {
    if (prev === undefined) delete globalThis.__npieSearchX
    else globalThis.__npieSearchX = prev
  }
})

test('searchContent：远端与宿主两路都剔除注入记忆假命中', async () => {
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  const mem = '… [偏好·12-06] 6 插件同步原则：GitHub 仓库 BannyLon/dsh-npie-hostkit 是真相源…'
  const real = '…git+https://github.com/BannyLon/dsh-npie-hostkit.git …'
  try {
    globalThis.__npieSearchX = {
      ready: true,
      searchSessions: async () => ({ items: [{ sessionId: 'fake', snippet: mem }, { sessionId: 'real', snippet: real }] }),
    }
    const hostA = hostStream([], [{ type: 'matches', items: [{ sessionId: 'never', snippet: real }] }])
    const fromRemote = await exported.searchContent(hostA, 'remote-only', new AbortController().signal)
    assert.equal(fromRemote.size, 1, '注入摘要不得进入远端结果')
    assert.equal(fromRemote.get('real'), real)

    delete globalThis.__npieSearchX
    const hostB = hostStream([], [{ type: 'matches', items: [
      { sessionId: 'fake', snippet: mem },
      { sessionId: 'real', snippet: real },
    ] }])
    const fromHost = await exported.searchContent(hostB, 'host-only', new AbortController().signal)
    assert.equal(fromHost.size, 1, '注入摘要不得进入宿主降级结果')
    assert.equal(fromHost.get('real'), real)
  } finally {
    if (prev === undefined) delete globalThis.__npieSearchX
    else globalThis.__npieSearchX = prev
  }
})

test('searchContent：同一宿主实例重复查询命中缓存，零 IPC', async () => {
  const exported = loadBundle()
  const prev = globalThis.__npieSearchX
  delete globalThis.__npieSearchX
  const requests = []
  const host = hostStream(requests, [
    { type: 'matches', items: [{ sessionId: 'cached', snippet: '真命中' }] },
    { type: 'done' },
  ])
  try {
    const a = await exported.searchContent(host, '缓存词', new AbortController().signal)
    const b = await exported.searchContent(host, '缓存词', new AbortController().signal)
    assert.equal(a.get('cached'), '真命中')
    assert.equal(b.get('cached'), '真命中')
    assert.equal(requests.length, 1, '第二次必须命中缓存，不再发宿主请求')
    assert.ok(exported.REMOTE_TIMEOUT_MS < exported.CONTENT_SEARCH_TIMEOUT_MS,
      '远端超时必须短于宿主兜底超时，避免空结果拖满 4 秒')
  } finally {
    if (prev === undefined) delete globalThis.__npieSearchX
    else globalThis.__npieSearchX = prev
  }
})
