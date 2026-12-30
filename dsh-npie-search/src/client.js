/**
 * dsh-npie-search —— 浏览器半区（宿主客户端插件入口）。
 *
 * 做的事：把左侧栏那个「原地弹出的小输入框」换成居中的搜索面板。
 *
 * 三条硬约束（都是真机取证换来的，不是估计）：
 *
 *   1. **DOM 收不到 Cmd+K。** 桌面端主进程在 `before-input-event` 里命中快捷键就
 *      `preventDefault()` 并走 IPC 发给 preload，渲染层的 keydown 一条都不来。
 *      所以这个键**只能**通过宿主自己的快捷键命令去接 —— 见 `installCommand`。
 *
 *   2. **不能重复注册宿主已有的命令 id。** 宿主的 `Shortcuts.register()` 遇到重复
 *      直接抛 `Duplicate shortcut command`，抛在 apply 里就是整个插件起不来。
 *      所以新命令用独立 id，并把 Cmd+K 通过「显式改键」写进偏好 —— 宿主的冲突
 *      解析规则是「显式改键挤掉默认值」，正好能把 `session.search` 让出来。
 *
 *   3. **不去改宿主的内联搜索状态。** 那是宿主组件内部的 React state，从外面伸手
 *      只能靠 DOM 猜测，宿主一改版就断。这一版完全不碰它：面板是独立浮层，
 *      宿主自己的小框原样留着（只是再也接不到 Cmd+K 了）。
 *
 * 失败一律静默降级：拿不到服务、找不到宿主、注册被拒 —— 都只是「这个插件不生效」，
 * 绝不白屏、绝不把宿主搞挂。
 */

import { createSearchPanel, STYLE_TEXT } from './view.js'
import { collectSnippets, findTurnForSeq } from './core.js'

/** 插件 id，与 package.json 一致。 */
export const PKG = 'dsh-npie-search'

/**
 * 浏览器侧 Cordis 的依赖声明 —— 六个服务全部必须。
 *
 * 这是**实测**出来的，不是推理（探针插件在真机上逐个验证过）：
 *
 *   - 不在 inject 里声明，读它就是 `cannot get property "X" without inject`，
 *     这是 Cordis 在 Proxy 的 get trap 里做的硬拦截；
 *   - `ctx.get(name, false)`（非 strict）**绕不过去** —— 拦截发生在属性访问那一层，
 *     还没轮到 strict 参数起作用；
 *   - 声明之后六个服务全部 `found: true`（get-strict），插件正常激活。
 *
 * 所以「依赖写全反而卡死」这个判断是错的：卡死的原因是**同时**改了
 * `dsh.client.inject`（那份是包名清单，另一套机制），不是服务名清单。
 *
 * 六个服务名均已逐一核对过提供方的 provide 语句：
 *   slots(ui-renderer) / locale(locale) / sessions(session-controller)
 *   workspaces(workspace-controller) / uiWorkspace(ui-workspace) / shortcuts(shortcuts)
 */
export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'shortcuts']

/** 我们的命令 id。刻意避开 `session.search`，因为那个 id 已经被宿主占了。 */
export const COMMAND_ID = 'npie.searchPanel.open'

/** 要抢的键位。macOS 上 primary 展开成 meta，也就是 ⌘K。 */
export const WANTED_BINDING = { code: 'KeyK', modifiers: ['primary'] }

/** 宿主自己的搜索命令：它默认占着 ⌘K，必须由它先松手我们才抢得到。 */
export const HOST_SEARCH_ID = 'session.search'

/** 读全文检索的超时（毫秒）。首次索引对账可能超过 1.2s，留足 4s 再放弃。 */
export const CONTENT_SEARCH_TIMEOUT_MS = 4000

/** 远端主路超时：searchx 内部预算 800ms，给 1.5s 足够，别让空查询拖满 4s。 */
export const REMOTE_TIMEOUT_MS = 1500

/** 同一宿主服务实例上的查询结果缓存：命中时零 IPC。 */
const CONTENT_CACHE = new WeakMap()
const CONTENT_CACHE_LIMIT = 24
const CONTENT_CACHE_TTL_MS = 30_000

/** 样式标签 id。 */
const STYLE_ID = 'npie-search-style'

/* ────────────────────── 宿主服务读取 ────────────────────── */

/**
 * 安全地取一个宿主服务。
 *
 * 为什么不用 `ctx.get(name)` 的返回值直接判空：Cordis 的属性访问器在服务缺席时
 * 可能直接抛错，可选链 `ctx?.foo` 防不住（这是这个工作区踩过的老坑）。
 * 所以整套包在 try 里。
 * @param {object} ctx - 插件上下文。
 * @param {string} name - 服务名。
 * @returns {object|null} 服务对象，取不到就 null。
 */
export function safeGet(ctx, name) {
  if (ctx === null || typeof ctx !== 'object') return null
  // 先走非 strict：`ctx.get(name, false)` 会返回「已提供但尚未激活」的实现。
  // strict 模式（默认）只认 ACTIVE 状态，插件刚启动时常常拿不到 —— 那正是
  // 之前「服务探测全 false、搜不出东西」的来源。
  try {
    if (typeof ctx.get === 'function') {
      const loose = ctx.get(name, false)
      if (loose !== undefined && loose !== null) return loose
    }
  } catch (_) { /* 落到下面的直接读取 */ }
  try {
    const value = ctx[name]
    return value === undefined || value === null ? null : value
  } catch (_) {
    return null
  }
}

/**
 * 读一个可观察快照的当前值。
 * @param {object|null} store - 带 getSnapshot 的对象。
 * @param {*} fallback - 读不到时的返回值。
 * @returns {*} 快照值或兜底。
 */
export function readSnapshot(store, fallback) {
  if (store === null || typeof store !== 'object') return fallback
  try {
    const value = typeof store.getSnapshot === 'function' ? store.getSnapshot() : store
    return value === undefined || value === null ? fallback : value
  } catch (_) {
    return fallback
  }
}

/**
 * 订阅一个可观察快照。
 * @param {object|null} store - 带 subscribe 的对象。
 * @param {() => void} listener - 变化回调。
 * @returns {() => void} 取消订阅；拿不到就返回空函数。
 */
export function subscribeSnapshot(store, listener) {
  if (store === null || typeof store !== 'object' || typeof store.subscribe !== 'function') {
    return () => {}
  }
  try {
    const off = store.subscribe(listener)
    return typeof off === 'function' ? off : () => {}
  } catch (_) {
    return () => {}
  }
}

/* ────────────────────── 数据整形 ────────────────────── */

/**
 * 把宿主的会话列表快照整成 core 认识的行。
 *
 * 归档从哪来：宿主把归档集放在 workspace 快照里（`archivedSessionIds`），
 * 会话行本身不带这个字段 —— 所以必须两路合起来看，只读会话列表永远拿不到归档状态。
 * @param {object} listState - `sessions.list` 快照。
 * @param {Set<string>} archived - 归档会话 id 集合。
 * @returns {Array<object>} 行数组。
 */
export function normalizeRows(listState, archived) {
  const ids = Array.isArray(listState?.ids) ? listState.ids : []
  const byId = listState?.byId !== null && typeof listState?.byId === 'object' ? listState.byId : {}
  const archivedSet = archived instanceof Set ? archived : new Set()

  const rows = []
  for (const id of ids) {
    const summary = byId[id]
    if (summary === null || typeof summary !== 'object') continue
    const key = String(summary.id ?? id)
    rows.push({
      id: key,
      title: typeof summary.title === 'string' ? summary.title : '',
      displayTitle: typeof summary.displayTitle === 'string' ? summary.displayTitle : '',
      updatedAt: Number(summary.updatedAt ?? 0),
      running: summary.running === true,
      blank: summary.blank === true,
      archived: archivedSet.has(key),
    })
  }
  return rows
}

/**
 * 判断当前界面语言是不是中文。
 * @param {object|null} locale - 宿主 locale 服务。
 * @returns {boolean} true 表示中文。
 */
export function isChineseLocale(locale) {
  if (locale === null || typeof locale !== 'object') return false
  try {
    const snapshot = readSnapshot(locale, null)
    const active = snapshot?.active ?? snapshot?.id ?? ''
    if (typeof active === 'string' && /^zh/iu.test(active)) return true
    const lang = globalThis?.document?.documentElement?.lang ?? ''
    return /^zh/iu.test(String(lang))
  } catch (_) {
    return false
  }
}

/* ────────────────────── 全文检索 ────────────────────── */

/** 按宿主服务实例隔离地读查询缓存（越界/过期一律当作未命中）。 */
function readContentCache(sessions, q) {
  const entry = CONTENT_CACHE.get(sessions)?.get(q)
  if (entry === undefined || Date.now() - entry.at >= CONTENT_CACHE_TTL_MS) return undefined
  return entry.value
}

/** 只缓存非空结果：空结果可能是索引尚未对账完成，不能把「暂空」钉死 30 秒。 */
function writeContentCache(sessions, q, snippets) {
  if (snippets.size === 0) return
  let bucket = CONTENT_CACHE.get(sessions)
  if (bucket === undefined) {
    bucket = new Map()
    CONTENT_CACHE.set(sessions, bucket)
  }
  if (bucket.size >= CONTENT_CACHE_LIMIT) bucket.delete(bucket.keys().next().value)
  bucket.set(q, { value: snippets, at: Date.now() })
}

/**
 * 调宿主的全文检索，把结果整理成「会话 id → 真实摘要」。
 *
 * 0.4.1 起浏览器侧 `sessions.search()` 已被 `sessions.searchStream()` 取代：
 * 它返回 matches / done 帧的异步流。旧契约仍保留，两条都支持。
 * 远端 `dsh-npie-searchx` 优先，但远端空结果、失败、超时都继续回退宿主，
 * 避免远端过滤口径与当前宿主不一致时整条检索链路静默空掉。
 * 注入记忆块的假命中由 core.collectSnippets 统一剔除；失败、超时、被取消
 * 都只是返回已收到的真实摘要（或空表），本地标题匹配照常工作。
 * @param {object|null} sessions - 宿主 sessions 服务。
 * @param {string} query - 查询词。
 * @param {AbortSignal} signal - 取消信号。
 * @returns {Promise<Map<string, string>>} 摘要映射。
 */
export async function searchContent(sessions, query, signal) {
  if (typeof query !== 'string' || query.trim() === '') return new Map()
  if (signal?.aborted) return new Map()
  const q = query.trim()
  if (sessions === null || typeof sessions !== 'object') return new Map()

  const cached = readContentCache(sessions, q)
  if (cached !== undefined) return cached

  const snippets = new Map()

  // ① 远端主路（dsh-npie-searchx）：循环 cursor 翻页，突破 20 条硬上限。
  // 对方用 `globalThis.__npieSearchX` 暴露句柄；没装/没就绪/空结果都回退宿主接口。
  const remote = globalThis?.__npieSearchX
  if (remote !== null && remote !== undefined && remote.ready === true
      && typeof remote.searchSessions === 'function') {
    let timer
    try {
      // 远端没有 signal 参数，卡住时 Promise 永远不 settle；用 race 硬超时。
      const result = await Promise.race([
        remote.searchSessions({ query: q, limit: 60 }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('remote timeout')), REMOTE_TIMEOUT_MS) }),
      ])
      collectSnippets(result?.items, snippets)
      if (snippets.size > 0) {
        if (!signal?.aborted) writeContentCache(sessions, q, snippets)
        return snippets
      }
      // 远端返回空时不能就此收工：它的过滤口径可能漏掉宿主能搜到的会话。
    } catch (_) {
      // 远端失败/超时就回退到宿主接口，不让面板空掉。
    } finally {
      clearTimeout(timer)
    }
  }

  if (signal?.aborted) return snippets

  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), CONTENT_SEARCH_TIMEOUT_MS)
  const combined = typeof AbortSignal?.any === 'function'
    ? AbortSignal.any([signal, timeout.signal].filter(Boolean))
    : signal

  try {
    if (typeof sessions.searchStream === 'function') {
      // 0.4.1：searchStream(request, signal) → {type:'matches', items} / {type:'done'} 异步流。
      // expanded:true 把单批上限从 20 抬到宿主的 searchExpandedLimit（默认 100）。
      const stream = await sessions.searchStream({ query: q, archived: 'exclude', expanded: true }, combined)
      if (stream !== null && stream !== undefined && typeof stream[Symbol.asyncIterator] === 'function') {
        for await (const frame of stream) {
          if (combined?.aborted) break
          if (frame === null || typeof frame !== 'object' || frame.type !== 'matches') continue
          collectSnippets(frame.items, snippets)
          if (snippets.size >= 100) break
        }
      }
    } else if (typeof sessions.search === 'function') {
      // ≤0.3.0 的旧契约：sessions.search(query, signal) → {ok, value:{items}}。
      const result = await sessions.search(q, combined)
      if (result !== null && typeof result === 'object' && result.ok !== false) {
        const value = result.ok === true ? result.value : result
        collectSnippets(value?.items, snippets)
      }
    }
    if (!signal?.aborted) writeContentCache(sessions, q, snippets)
    return snippets
  } catch (_) {
    // 取消、超时、宿主拒绝 —— 返回已收到的片段（没有就是空表）。
    return snippets
  } finally {
    clearTimeout(timer)
  }
}

/* ────────────────────── 样式与挂载点 ────────────────────── */

/**
 * 把样式插进文档头。
 * @returns {() => void} 移除句柄。
 */
export function injectStyle() {
  if (typeof document === 'undefined') return () => {}
  const existing = document.getElementById(STYLE_ID)
  if (existing !== null) return () => { try { existing.remove() } catch (_) {} }
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.setAttribute('data-plugin', PKG)
  style.textContent = STYLE_TEXT
  document.head.appendChild(style)
  return () => { try { style.remove() } catch (_) {} }
}

/* ────────────────────── 命令与键位 ────────────────────── */

/**
 * 注册「打开搜索面板」命令，并把 Cmd+K 从宿主那条命令上让过来。
 *
 * 这是整个插件唯一需要跟宿主「抢」的地方，所以讲清楚它为什么能成：
 *
 *   - 宿主的冲突校验只看 **defaults**。所以我们的命令默认不声明任何键位，
 *     注册时不会和 `session.search` 的默认 Cmd+K 撞车。
 *   - 键位通过 `shortcuts.edit({ type: 'set' })` 写进用户偏好。宿主的解析规则是
 *     「显式改键挤掉默认值」：我们改了自己那条 → 它拿到 Cmd+K；同时把宿主的
 *     `session.search` 显式设成 null → 它让出 Cmd+K。
 *   - 桌面端主进程同样按 `effectiveShortcuts()` 算键位，改完偏好它会重新同步，
 *     `before-input-event` 就会把 Cmd+K 发给我们这条命令。
 *
 * 记账：偏好只写一次（用 localStorage 记版本），否则用户自己改键会被我们每次启动覆盖。
 * @param {object} ctx - 插件上下文。
 * @param {() => void} open - 打开面板。
 * @returns {() => void} 撤销句柄。
 */
export function installCommand(ctx, open) {
  const shortcuts = safeGet(ctx, 'shortcuts')
  if (shortcuts === null || typeof shortcuts.register !== 'function') return () => {}

  let disposeCommand = () => {}
  try {
    disposeCommand = shortcuts.register({
      id: COMMAND_ID,
      // label 是懒调用的，但它一旦抛错会让整条命令失效 —— 这里兜住。
      label: () => {
        try {
          return isChineseLocale(safeGet(ctx, 'locale')) ? '搜索会话' : 'Search sessions'
        } catch (_) {
          return 'Search sessions'
        }
      },
      aliases: ['search sessions', 'search panel', '搜索会话'],
      // 关键：默认不占键位，避免与宿主 session.search 的默认 Cmd+K 冲突。
      defaults: {},
      regions: ['page', 'editable'],
      // 和宿主 `session.search` 保持一致：侧栏是常驻区域，不是「模态」。
      // 写 [] 会让 ⌘K 在侧栏展开时被 modal 规则挡掉 —— 而侧栏恰恰是一直开着的。
      modals: ['sidebar'],
      resolve: () => ({ status: 'handled', run: open }),
    })
  } catch (error) {
    // 注册被拒（比如宿主改了校验规则）——不抛，让插件其余部分继续工作。
    console.warn(`[${PKG}] shortcut registration refused:`, error)
    return () => {}
  }

  let cancelled = false
  applyBinding(shortcuts).then((ok) => {
    if (cancelled) return
    console.info(`[${PKG}] shortcut claim:`, ok ? 'done' : 'not applied (host refused, or config not ready)')
  }).catch((error) => {
    if (cancelled) return
    console.warn(`[${PKG}] keyboard preference not applied:`, error)
  })

  return () => {
    cancelled = true
    try { disposeCommand() } catch (_) { /* 已卸载 */ }
  }
}

/** 标记「已经抢过 Cmd+K」，避免每次启动都把用户的改键覆盖掉。 */
export const BINDING_CLAIM_KEY = 'dsh.npie-search.claimed.v1'

/** 抢键位时最多投递几次（每次都要重读发布快照）。 */
export const MAX_EDIT_ATTEMPTS = 6
/** 两次投递之间留出的时间：够启动期别的插件把 `setDefinitions()` 走完。 */
export const RETRY_DELAY_MS = 120

const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * 等宿主把键位配置读出来。
 *
 * 为什么必须等：宿主的 `ShortcutPersistence.edit()` 第一件事就是
 * `if (snapshot.status === 'loading') return 'not-ready'`。插件 apply 得比它读完文件早，
 * 一上来就 edit 必定被拒 —— 而 `not-ready` 是**暂时性**的，不是失败。
 * 第一版没等，直接放弃，结果就是「插件装上了但 ⌘K 永远不归它」。
 *
 * 这里同时给两条路：订阅配置变化（正常情况），以及轮询兜底（订阅拿不到时）。
 * @param {object} shortcuts - 宿主 shortcuts 服务。
 * @param {object} options - 选项。
 * @param {number} options.timeoutMs - 最多等多久。
 * @returns {Promise<string|null>} 可用的 revision；超时返回 null。
 */
export function waitForConfig(shortcuts, { timeoutMs = 10_000 } = {}) {
  return new Promise((resolve) => {
    let settled = false
    let off = () => {}
    let timer = null

    const finish = (revision) => {
      if (settled) return
      settled = true
      if (timer !== null) clearInterval(timer)
      try { off() } catch (_) { /* 已退订 */ }
      resolve(revision)
    }

    const probe = () => {
      const snapshot = readSnapshot(shortcuts.config, null)
      if (snapshot === null || snapshot === undefined) return null
      if (snapshot.status === 'loading') return null
      return typeof snapshot.revision === 'string' ? snapshot.revision : null
    }

    const ready = probe()
    if (ready !== null) { finish(ready); return }

    off = subscribeSnapshot(shortcuts.config, () => {
      const revision = probe()
      if (revision !== null) finish(revision)
    })

    // 订阅可能拿不到（宿主没实现 subscribe），也可能恰好错过一次推送；轮询兜底。
    const startedAt = Date.now()
    timer = setInterval(() => {
      const revision = probe()
      if (revision !== null) { finish(revision); return }
      if (Date.now() - startedAt >= timeoutMs) finish(null)
    }, 200)
  })
}

/**
 * 把 Cmd+K 写到我们的命令上，并把宿主那条让出来。
 *
 * 只在第一次成功时记账：用户之后自己在设置页改键，我们不再插手。
 * @param {object} shortcuts - 宿主 shortcuts 服务。
 * @param {object} options - 选项。
 * @param {number} options.timeoutMs - 等配置就绪的上限。
 * @returns {Promise<boolean>} 是否生效。
 */
export async function applyBinding(shortcuts, { timeoutMs = 10_000 } = {}) {
  if (shortcuts === null || typeof shortcuts.edit !== 'function') {
    console.warn(`[${PKG}] no shortcuts.edit; cannot claim the key`)
    return false
  }
  const storage = globalThis?.localStorage
  try {
    if (storage !== null && storage !== undefined && storage.getItem(BINDING_CLAIM_KEY) === 'done') {
      console.info(`[${PKG}] binding already claimed earlier; leaving it alone`)
      return false
    }
  } catch (_) { /* 隐私模式等读不了存储，继续尝试 */ }

  const ready = await waitForConfig(shortcuts, { timeoutMs })
  if (ready === null) {
    // 读不到配置就不动用户的东西。下次启动会再试。
    console.warn(`[${PKG}] shortcut config never became ready; leaving keybindings untouched`)
    return false
  }

  let current = ready
  // ★ dsh 0.3.0-rc.1 的 revision 是**流动**的（宿主 dsh-client-shortcuts 源码）：
  //   · `ShortcutPersistence.accept()` 每次都给一个新 UUID 当 revision；
  //   · `ShortcutsService.register()` 每次都会 `syncDefinitions()` →
  //     `adapter.get()` → `setDefinitions()` → `accept()`，**又换一次**；
  //   · `edit(edit, revision)` 先比较 revision 才写盘，不等就返回 `stale`。
  // 启动期各插件正在陆续注册命令，于是「上一步拿到的 revision」到下一步必然过期：
  // 真机日志 `edit set npie.searchPanel.open -> stale`，⌘K 永远抢不下来。
  // 只用「上一次返回的快照」重投一次也不够 —— 重投的间隙又被 churn 掉了。
  //
  // 所以每次投递前都重读一次发布快照；只有「手里的 revision 和上一次实际投出去的
  // 不一样」才值得再投（一样就说明世界没动，同一个再撞一次照样 stale）。
  // 上限 6 次 × 120ms：真被别人一直改写时也要退出，不许死循环。
  const publishedRevision = () => {
    const snapshot = readSnapshot(shortcuts.config, null)
    if (snapshot === null || snapshot === undefined) return null
    return typeof snapshot.revision === 'string' ? snapshot.revision : null
  }
  const step = async (edit) => {
    let result = null
    let used = current
    let lastSent = null
    for (let attempt = 0; attempt < MAX_EDIT_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await delay(RETRY_DELAY_MS)
      const live = publishedRevision()
      if (live !== null) {
        // 发布快照还停在上一次投出去的那个 revision 上 ⇒ 世界没动，不重投。
        if (live === lastSent) break
        used = live
      }
      lastSent = used
      try {
        result = await shortcuts.edit(edit, used)
      } catch (error) {
        console.warn(`[${PKG}] edit threw for ${edit.id}:`, error)
        throw error
      }
      // 每一步的结果都记下来：这条链路以前完全是黑盒，出问题只能猜。
      const suffix = attempt === 0 ? '' : ` (retry ${attempt} with the republished revision)`
      const blocked = Array.isArray(result?.conflicts) && result.conflicts.length > 0
        ? ` (blocked by ${result.conflicts.join(', ')})`
        : ''
      const issue = typeof result?.issue === 'string' ? ` (issue ${result.issue})` : ''
      console.info(`[${PKG}] edit ${edit.type} ${edit.id} -> ${result?.status}${suffix}${blocked}${issue}`)
      if (result?.status !== 'stale') break
      // stale 返回的快照是**持久层**自己的 revision，比 registry 那份更权威；
      // 它还没被投过，下一轮就拿它去投。
      const snapshot = result?.snapshot
      if (snapshot !== null && snapshot !== undefined && typeof snapshot.revision === 'string') {
        used = snapshot.revision
      }
    }
    if (result?.snapshot?.revision !== undefined) current = result.snapshot.revision
    return result
  }

  const claim = { type: 'set', id: COMMAND_ID, binding: WANTED_BINDING }
  const release = { type: 'set', id: HOST_SEARCH_ID, binding: null }
  const restore = { type: 'reset', id: HOST_SEARCH_ID }
  try {
    // ★ 顺序在 0.3.0-rc.1 上**反过来了**：宿主的 `edit()` 会把「抢走别人默认键位」的操作
    //   判成 `conflict` 直接拒绝（`displaced` 分支，protocol.js），所以先占位必定失败
    //   （真机日志：`edit set npie.searchPanel.open -> conflict`）。
    //   必须先让宿主的 `session.search` 松手，再占位；占不到就把它 `reset` 回默认，
    //   不能让用户平白丢掉 ⌘K。
    let mine = await step(claim)
    if (mine?.status !== 'saved') {
      const blockedBy = Array.isArray(mine?.conflicts) ? mine.conflicts : []
      // web 运行时（`dsh web` 网页版）有浏览器保留键白名单，⌘K 不在里面：
      // 宿主 `bindingIssue()` 直接回 `unsupported-browser`（`runtime === 'desktop'` 时则完全放行）。
      // 这是宿主策略而不是故障，安静说明一句就够，别每次启动刷一条 warning。
      if (mine?.status === 'conflict' && mine.issue === 'unsupported-browser') {
        console.info(`[${PKG}] web runtime refuses ⌘K as browser-unsafe; panel opens from the sidebar button`)
        return false
      }
      if (mine?.status !== 'conflict' || !blockedBy.includes(HOST_SEARCH_ID)) {
        // 用户自己把 ⌘K 指给了别的命令、或撞上保留键：这是**确定的**结论，
        // 不该每次启动都重试。not-ready/stale 才是时机问题，留给下次。
        console.warn(`[${PKG}] could not claim the shortcut:`, mine?.status, blockedBy, mine?.issue ?? '')
        return false
      }
      const freed = await step(release)
      if (freed?.status !== 'saved') {
        console.warn(`[${PKG}] cannot release ${HOST_SEARCH_ID}; keeping its key:`, freed?.status)
        return false
      }
      mine = await step(claim)
      if (mine?.status !== 'saved') {
        const undone = await step(restore)
        console.warn(`[${PKG}] claim failed after releasing ${HOST_SEARCH_ID}:`, mine?.status,
          'restored:', undone?.status)
        return false
      }
    }
    try {
      if (storage !== null && storage !== undefined) storage.setItem(BINDING_CLAIM_KEY, 'done')
    } catch (_) { /* 记不住就下次再试，不致命 */ }
    return true
  } catch (error) {
    console.warn(`[${PKG}] binding edit failed:`, error)
    return false
  }
}

/* ────────────────────── 侧栏按钮接管 ────────────────────── */

/** 宿主搜索按钮的稳定锚点：侧栏工作区 header。 */
export const HEADER_SELECTOR = '[data-sidebar-workspace-header]'

/**
 * 拦住宿主侧栏里的搜索按钮，改开我们的面板。
 *
 * 为什么用捕获阶段：宿主的按钮是 React 的 onClick（冒泡阶段），
 * 在捕获阶段先 `stopPropagation()` 就能把它的内联展开挡掉，而按钮本身
 * 仍然能拿到点击反馈。
 *
 * 为什么按 aria-label 找按钮：那是宿主写死的可访问名，比 CSS Modules 的
 * 哈希类名稳定得多（类名换个版本就变）。找不到就什么都不做 —— 降级成
 * 「只有 Cmd+K 能打开」，不会报错。
 * @param {() => void} open - 打开面板。
 * @returns {() => void} 撤销句柄。
 */
export function installSidebarButton(open) {
  if (typeof document === 'undefined') return () => {}

  const isSearchButton = (element) => {
    if (!(element instanceof Element)) return false
    const button = element.closest('button')
    if (button === null) return false
    if (button.closest(HEADER_SELECTOR) === null) return false
    const label = button.getAttribute('aria-label') ?? ''
    return /搜索会话|search sessions/iu.test(label)
  }

  const onClick = (event) => {
    if (!isSearchButton(event.target)) return

    // 纪律：**先确认自己能接住，再拦宿主**。
    //
    // 上一版是无条件 stopImmediatePropagation + open()。一旦面板没挂上
    // （注册失败、服务没就绪、插件被停用），宿主原本的内联搜索也被拦掉了 ——
    // 结果就是「点了什么都没发生」，比装插件之前更糟。用户实际踩到了这一条。
    //
    // 现在的顺序：
    //   1. 调 open()，用它的返回值判断面板是否真的能开；
    //   2. 只有真的开了，才阻止事件冒泡（宿主的内联框不展开）；
    //   3. 开不了就什么都不做，宿主照常工作。
    let opened = false
    try {
      opened = open() !== false
    } catch (error) {
      console.warn(`[${PKG}] sidebar button open failed; letting the host handle it:`, error)
      opened = false
    }
    if (!opened) return

    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
  }

  document.addEventListener('click', onClick, true)
  return () => document.removeEventListener('click', onClick, true)
}

/* ────────────────────── 挂载 ────────────────────── */

/**
 * 把面板挂到 `shell.overlay`。
 *
 * 为什么是这个插槽：宿主把 `shell.overlay` 明确留给「跨栏全屏浮层」，且它是
 * `list` 类型（新增一个 id 只会加一个，不会顶掉别人），层级也在所有栏之上。
 * @param {object} ctx - 插件上下文。
 * @param {object} React - React 命名空间。
 * @returns {() => void} 撤销句柄。
 */
export function installOverlay(ctx, React) {
  // `slots` 已经在插件根 inject 里声明过，所以到这里它**必须**在。
  //
  // 注意这里不能只是「没有就静静返回」：那会把「宿主没给服务」这种真故障
  // 伪装成「这个宿主不提供挂载点」，查起来毫无线索。宿主本身对未声明的服务
  // 会直接抛 `cannot get property "slots" without inject`，我们跟着把话说清楚。
  if (ctx === null || typeof ctx !== 'object' || ctx.slots === null || ctx.slots === undefined
    || typeof ctx.slots.inject !== 'function') {
    console.error(`[${PKG}] slots service missing although declared in inject; panel disabled`)
    return () => {}
  }

  const ctrl = createController(ctx)

  // 视图构造失败（React 版本差异导致 hooks 缺失等）只让面板不出现，
  // 不能把异常抛到宿主的 apply 里 —— 那会让整个插件树重建，比少一个面板糟得多。
  let SearchPanel
  try {
    SearchPanel = createSearchPanel(React)
  } catch (error) {
    console.warn(`[${PKG}] panel unavailable:`, error)
    return () => {}
  }
  const h = React.createElement

  // 只用最小的宿主界面：不引 primitives，避免跟着宿主版本漂移。
  const Panel = function NpieSearchPanel() {
    const state = React.useState(false)
    const open = state[0]
    const setOpen = state[1]
    const [, forceRender] = React.useReducer((value) => value + 1, 0)

    // 挂载时把「谁来开面板」交给控制器，并订阅宿主数据：
    // 结果要跟着运行状态、归档、标题改动实时更新，而不是打开那一刻的旧快照。
    React.useEffect(() => {
      ctrl.bind(setOpen)
      const off = ctrl.subscribe(forceRender)
      return () => { off(); ctrl.unbind() }
    }, [])

    return h(SearchPanel, {
      open,
      onClose: () => setOpen(false),
      onOpenSession: (id) => { ctrl.openSession(id) },
      onLocateEvent: (id, seq) => { ctrl.locateEvent(id, seq) },
      onRestoreArchived: (id) => { ctrl.restoreArchived(id) },
      getRows: () => ctrl.getRows(),
      getWorkspaces: () => ctrl.getWorkspaces(),
      searchContent: (query, signal) => ctrl.searchContent(query, signal),
      getFallbackLabel: () => ctrl.fallbackLabel(),
      isZh: () => ctrl.isZh(),
      now: () => Date.now(),
    })
  }

  // 面板注册失败**不能**连带跳过下面的快捷键安装。
  //
  // 上一版这里写的是 `catch { return }`：只要插槽注册出一点问题，整个函数当场返回，
  // `installCommand` 一行都跑不到 —— 结果就是「面板偶尔能弹、但 ⌘K 永远不生效」。
  // 两件事互相独立，一个坏了另一个该照常装。
  try {
    ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: `${PKG}:panel`,
      order: 50,
      label: () => (isChineseLocale(safeGet(ctx, 'locale')) ? '搜索面板' : 'Search panel'),
    }, Panel))
  } catch (error) {
    console.error(`[${PKG}] overlay registration failed (shortcut install continues):`, error)
  }

  // 启动自检：把关键事实打到控制台。
  //
  // 为什么要这么啰嗦：这个插件失败时**一点动静都没有** —— 面板不出现、快捷键不生效，
  // 界面上什么都看不出来。前几轮排查全靠猜，代价是用户反复重启。
  // 有了这几行，打开 DevTools（⌥⌘I）就能一眼看出卡在哪一步。
  try {
    const probe = {
      slots: safeGet(ctx, 'slots') !== null,
      locale: safeGet(ctx, 'locale') !== null,
      sessions: safeGet(ctx, 'sessions') !== null,
      workspaces: safeGet(ctx, 'workspaces') !== null,
      uiWorkspace: safeGet(ctx, 'uiWorkspace') !== null,
      shortcuts: safeGet(ctx, 'shortcuts') !== null,
    }
    console.info(`[${PKG}] services:`, probe)
    if (probe.shortcuts !== true) {
      console.error(`[${PKG}] shortcuts service missing; Cmd+K will not be claimed`)
    }
  } catch (error) {
    console.warn(`[${PKG}] service probe failed:`, error)
  }

  const offCommand = installCommand(ctx, () => ctrl.open())
  const offButton = installSidebarButton(() => ctrl.open())

  console.info(`[${PKG}] ready: overlay + command + sidebar button installed`)

  return () => {
    try { offButton() } catch (_) {}
    try { offCommand() } catch (_) {}
  }
}

/**
 * 定位到会话里某个事件所属的那一行。
 *
 * 真实链路（没有全局变量、没有猜）：
 *   1. sessions.using() 借到已保留的 binding；
 *   2. session.projections.faceOf('turnOutline') 读出 [{turn, seq}]，
 *      用 findTurnForSeq 精确算出目标事件属于哪一轮；
 *   3. uiWorkspace.openSession() 切换会话；
 *   4. 若目标轮未载入，用 session.loadThrough(turnStartSeq) 翻历史；
 *   5. 等目标行挂载后 scrollIntoView 到 [data-chat-turn="N"]。
 *
 * 写成模块级 async function 而不是对象方法：build.mjs 的裸 await 自检按
 * `async function` 声明识别作用域，对象方法里的 await 会被误判成外层同步函数里
 * 的裸 await，导致构建被拦、产物永远是旧版。
 *
 * @param {string|null} anchorKey - readEvent 返回的精确 DOM 行 key，优先用它定位。
 * @returns {Promise<{ok: boolean, reason?: string, turn?: number, exact?: boolean}>}
 */
async function locateEvent(sessions, uiWorkspace, sessionId, seq, PKG, anchorKey) {
  const target = Number(seq)
  if (!Number.isFinite(target) || sessions === null || typeof sessions.using !== 'function') {
    return { ok: false, reason: 'no-session-service' }
  }
  let turnInfo = null
  let session = null
  try {
    await sessions.using(sessionId, { source: 'mainView', facets: { conversation: true } }, (reference) => {
      session = reference.binding.session
      if (session === null || typeof session !== 'object') return
      const face = typeof session.projections?.faceOf === 'function'
        ? session.projections.faceOf('turnOutline') : null
      const outline = face !== null && typeof face.getSnapshot === 'function' ? face.getSnapshot() : null
      turnInfo = findTurnForSeq(outline, target)
    })
  } catch (error) {
    console.warn(`[${PKG}] locateEvent: cannot read turn outline:`, error)
  }
  // 打开会话（无论定位是否成功，至少让用户看到那条会话）。
  if (uiWorkspace !== null && typeof uiWorkspace.openSession === 'function') uiWorkspace.openSession(sessionId)
  else if (typeof sessions.retain === 'function') {
    const reference = sessions.retain(sessionId, { source: 'mainView', facets: { conversation: true } })
    reference.release()
  }
  if (turnInfo === null) return { ok: false, reason: 'turn-outline-unavailable' }

  // 若该轮还没载入，先翻历史。loadThrough 是官方 turn-jump loader。
  if (session !== null && typeof session.loadThrough === 'function') {
    try {
      await session.loadThrough(turnInfo.seq)
    } catch (error) {
      console.warn(`[${PKG}] locateEvent: loadThrough failed:`, error)
    }
  }

  // 等目标行挂载：会话切换、分页都可能是异步 commit。多帧重试，超时就停。
  // 两层定位：先用 anchorKey 精确命中事件行；找不到再降级到该轮首行。
  const escaped = (value) => String(value).replace(/["\\]/g, '\\$&')
  const deadline = Date.now() + 6000
  for (;;) {
    const scoped = document.querySelector(`[data-conversation-session="${sessionId}"]`)
    if (scoped !== null) {
      const exactRow = anchorKey !== null && anchorKey !== undefined
        ? scoped.querySelector(`[data-chat-node-key="${escaped(anchorKey)}"]`) : null
      const fallbackRow = scoped.querySelector(`[data-chat-turn="${turnInfo.turn}"]`)
      const row = exactRow ?? fallbackRow
      if (row !== null) {
        if (typeof row.scrollIntoView === 'function') {
          row.scrollIntoView({ block: 'start', behavior: 'auto' })
        }
        return { ok: true, turn: turnInfo.turn, exact: exactRow !== null }
      }
    }
    if (Date.now() > deadline) return { ok: false, reason: 'row-not-mounted', turn: turnInfo.turn }
    await new Promise(resolve => setTimeout(resolve, 80))
  }
}

/**
 * 面板与宿主服务之间的胶水层。
 *
 * 单独抽出来是为了让「读什么、怎么读」集中一处：视图层只调这些方法，
 * 不直接碰宿主服务对象。
 * @param {object} ctx - 插件上下文。
 * @returns {object|null} 控制器；宿主服务大面积缺席时返回 null（插件整体不生效）。
 */
export function createController(ctx) {
  const sessions = safeGet(ctx, 'sessions')
  const workspaces = safeGet(ctx, 'workspaces')
  const uiWorkspace = safeGet(ctx, 'uiWorkspace')
  const locale = safeGet(ctx, 'locale')

  const setOpenRef = { current: null }
  const unsubs = []

  const archivedSet = () => {
    const snapshot = readSnapshot(workspaces?.list, {})
    const ids = Array.isArray(snapshot?.archivedSessionIds) ? snapshot.archivedSessionIds : []
    return new Set(ids.map((id) => String(id)))
  }

  return {
    bind(setOpen) {
      setOpenRef.current = setOpen
    },
    unbind() {
      setOpenRef.current = null
    },
    /**
     * 订阅会话列表与工作区列表的变化。
     * @param {() => void} rerender - 变化时的重画回调。
     * @returns {() => void} 退订。
     */
    subscribe(rerender) {
      const fire = () => { try { rerender() } catch (_) {} }
      unsubs.push(subscribeSnapshot(sessions?.list, fire))
      unsubs.push(subscribeSnapshot(workspaces?.list, fire))
      return () => {
        while (unsubs.length > 0) {
          const off = unsubs.pop()
          try { if (typeof off === 'function') off() } catch (_) {}
        }
      }
    },
    /**
     * 请求打开面板。
     * @returns {boolean} 真的交出去了才返回 true。
     *   调用方（侧栏按钮拦截）靠这个决定要不要拦掉宿主原本的行为 ——
     *   没交出去就必须返回 false，让宿主照常工作。
     */
    open() {
      const setOpen = setOpenRef.current
      if (typeof setOpen !== 'function') return false
      try {
        setOpen(true)
        return true
      } catch (error) {
        console.warn(`[${PKG}] open failed:`, error)
        return false
      }
    },
    getRows() {
      return normalizeRows(readSnapshot(sessions?.list, {}), archivedSet())
    },
    getWorkspaces() {
      const snapshot = readSnapshot(workspaces?.list, {})
      return Array.isArray(snapshot?.items) ? snapshot.items : []
    },
    searchContent(query, signal) {
      return searchContent(sessions, query, signal)
    },
    openSession(id) {
      try {
        if (uiWorkspace !== null && typeof uiWorkspace.openSession === 'function') {
          uiWorkspace.openSession(id)
          return
        }
        // 退路：没有 uiWorkspace 时退回宿主会话服务自己打开。
        if (sessions !== null && typeof sessions.retain === 'function') {
          const reference = sessions.retain(id, { source: 'mainView', facets: { conversation: true } })
          reference.release()
        }
      } catch (error) {
        console.warn(`[${PKG}] open session failed:`, error)
      }
    },
    locateEvent(sessionId, seq, anchorKey) {
      return locateEvent(sessions, uiWorkspace, sessionId, seq, PKG, anchorKey)
    },
    restoreArchived(id) {
      try {
        if (uiWorkspace !== null && typeof uiWorkspace.unarchiveSession === 'function') {
          Promise.resolve(uiWorkspace.unarchiveSession(id)).catch((error) => {
            console.warn(`[${PKG}] unarchive failed:`, error)
          })
        }
      } catch (error) {
        console.warn(`[${PKG}] unarchive threw:`, error)
      }
    },
    fallbackLabel() {
      return isChineseLocale(locale) ? '未分组' : 'Ungrouped'
    },
    isZh() {
      return isChineseLocale(locale)
    },
  }
}

/* ────────────────────── 插件入口 ────────────────────── */

/**
 * 模块加载器的 `require`，由 factory 在最外层注入。
 *
 * 为什么不能从 `apply(ctx, config)` 的第二个参数拿：那个位置是 **Cordis 传给插件的
 * 配置对象**，不是 require。宿主真正传 require 的地方是
 * `window.__ModuleLoader__.load({ factory: (require) => ... })` 的工厂参数，
 * 它只执行一次，之后就没了。
 *
 * 第一版把 `config` 当成 require 用，于是 `config('react')` 永远取不到东西，
 * 插件在真机上「装上了但什么都不做」，只在控制台留一句 React unavailable。
 * 这是最容易犯也最难发现的错：没有报错、没有崩溃，就是没效果。
 */
let moduleRequire = null

/**
 * 由 factory 调用，把 require 存下来供 `apply` 使用。
 * @param {function} requireFn - 模块加载器给的 require。
 * @returns {void}
 */
export function setModuleRequire(requireFn) {
  moduleRequire = typeof requireFn === 'function' ? requireFn : null
}

/**
 * 取 React。
 * @returns {object|null} React 命名空间，取不到返回 null。
 */
export function resolveReact() {
  if (moduleRequire !== null) {
    try {
      const value = moduleRequire('react')
      if (value !== null && typeof value === 'object') return value
    } catch (_) { /* 落到下面的兜底 */ }
  }
  // 兜底：如果宿主把它挂在全局（非标准，但留着不影响）。
  const global = globalThis?.React
  return global !== null && typeof global === 'object' ? global : null
}

/**
 * 插件 apply。
 *
 * 注意这里**不声明 ctx 级 inject**：客户端可选服务一旦写进 `load({inject})`，
 * 服务缺席就会让插件永久 pending。改成 apply 阶段 `safeGet` + 优雅降级。
 * @param {object} ctx - 插件上下文。
 */
export function apply(ctx) {
  // 最先打一条标记：能证明「apply 被宿主调用了」。
  // 放在 document 判断之前，因为如果连这条都没有，说明插件根本没加载。
  try { console.info('[dsh-npie-search] apply() entered') } catch (_) {}
  if (typeof document === 'undefined') return
  const React = resolveReact()
  if (React === null || React === undefined || typeof React.useState !== 'function') {
    console.warn(`[${PKG}] React unavailable; search panel disabled`)
    return
  }

  const disposeStyle = injectStyle()
  const disposeOverlay = installOverlay(ctx, React)

  // ctx.effect 也要先确认存在再调：可选链 `ctx?.effect(...)` 只防 ctx 为空，
  // 属性访问器本身抛错时照样炸（这是本工作区记录过的老坑）。
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => disposeStyle, `${PKG}: styles`)
    ctx.effect(() => disposeOverlay, `${PKG}: overlay`)
  } else {
    // 没有生命周期钩子就自己收尾，别把样式留在页面里。
    disposeStyle()
    disposeOverlay()
  }
}

/** 判据用的行为版本标记：改行为时一并改它。 */
export const BEHAVIOR_VERSION = 1
