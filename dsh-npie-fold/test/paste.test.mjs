/**
 * paste.test.mjs —— 「长文本粘贴 → 文件贴片」的纯函数与宿主写盘判据。
 *
 * 这一层的价值在于**把「什么算长」「路径怎么写成 @ 提及」「写到哪、写多大、什么时候清」
 * 钉死在可测的形态上**。真正「粘贴事件有没有被拦、引用有没有插进草稿」是浏览器行为，
 * 由 paste-probe.mjs 在真 Chrome 里验。
 *
 * 每条断言都配反向输入：只写正向的话，把阈值改成 0 或者把守卫删掉，判据一样全绿。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, utimesSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  COMPOSER_SELECTOR,
  CSS,
  HOVER_CLOSE_DELAY,
  HOVER_OPEN_DELAY,
  HOVER_SUPPRESS_CLASS,
  MARKER_SLOT,
  PASTE_API,
  PASTE_MIN_CHARS,
  PASTE_MIN_LINES,
  PREVIEW_CLASS,
  PREVIEW_WIDTH,
  QUOTE_BODY_MAX,
  SESSION_ATTR,
  attachPastedText,
  cardSessionOf,
  composerCardOf,
  countLines,
  createPastedFile,
  createSessionMarker,
  expandableQuoteBlock,
  formatMention,
  insertFileMention,
  insertQuoteChip,
  parseQuoteBlocks,
  pasteChipName,
  pasteLabel,
  pasteQuoteSummary,
  pastedTextAt,
  quoteBody,
  readDraftOf,
  rememberCardSession,
  rememberPastedText,
  replayPaste,
  resolveSessionFaces,
  resolveSessionInput,
  sessionIdFromFiber,
  shouldStorePaste,
  storePaste,
} from '../src/client.js'

import {
  PASTE_MAX_BYTES,
  PASTE_TTL_DAYS,
  applyPasteRoute,
  dshHome,
  isLoopbackRequest,
  pasteFileName,
  pasteRoot,
  prunePastes,
  writePaste,
} from '../index.js'

const longText = (lines) => Array.from({ length: lines }, (_, i) => `第 ${i + 1} 行`).join('\n')

/* ── 客户端：阈值 ───────────────────────────────────────────────────── */

test('countLines：末尾换行不算空行，空文本为 0', () => {
  assert.equal(countLines('a\nb\nc'), 3)
  assert.equal(countLines('a\nb\nc\n'), 3, '结尾换行不该多算一行')
  assert.equal(countLines('a\n\nb'), 3, '中间的空白行要算')
  assert.equal(countLines(''), 0)
  assert.equal(countLines(undefined), 0)
})

test('shouldStorePaste：字符数、行数两条门槛各自都能触发', () => {
  assert.equal(shouldStorePaste('x'.repeat(PASTE_MIN_CHARS - 1)), false)
  assert.equal(shouldStorePaste('x'.repeat(PASTE_MIN_CHARS)), true, '字符数到达阈值应接管')

  assert.equal(shouldStorePaste(longText(PASTE_MIN_LINES - 1)), false)
  assert.equal(shouldStorePaste(longText(PASTE_MIN_LINES)), true, '行数到达阈值应接管')
})

test('shouldStorePaste：空白内容永不接管', () => {
  assert.equal(shouldStorePaste('   \n\n\t  '), false)
  assert.equal(shouldStorePaste(''), false)
  assert.equal(shouldStorePaste(undefined), false)
  assert.equal(shouldStorePaste(12345), false)
})

/* ── 客户端：@ 提及格式 ─────────────────────────────────────────────── */

test('formatMention：无空白不加引号，有空白加引号', () => {
  assert.equal(formatMention('/a/b.md'), '@/a/b.md')
  assert.equal(formatMention('/a b/c.md'), '@"/a b/c.md"')
  // 制表符属于控制字符，宿主的语法表达不了 —— 必须返回空串（由调用方退回原生粘贴），
  // 而不是加个引号硬写进去：`@"a\tb"` 在词法里仍然是一个被截断的 token。
  assert.equal(formatMention('/a\tb.md'), '')
})

test('formatMention：语法表达不了的路径返回空串（调用方据此放弃接管）', () => {
  assert.equal(formatMention('/a"b.md'), '', '双引号无法表达')
  assert.equal(formatMention('/a\u0000b.md'), '', '控制字符无法表达')
  assert.equal(formatMention(''), '')
  assert.equal(formatMention(null), '')
})

test('pasteLabel：带上序号与行数，中英各一套', () => {
  const text = longText(480)
  assert.match(pasteLabel(2, text, true), /粘贴文本 #2/)
  assert.match(pasteLabel(2, text, true), /480 行/)
  assert.doesNotMatch(pasteLabel(2, text, false), /[\u4e00-\u9fa5]/)
  assert.match(pasteLabel(2, text, false), /480 lines/)
})

/* ── 客户端：附件贴片 ───────────────────────────────────────────────── */

test('pasteChipName / createPastedFile：原文造出 markdown 附件，文件名带行数', async () => {
  const text = longText(7)
  assert.equal(pasteChipName(2, text, true), '粘贴文本 2（7 行）.md')
  assert.equal(pasteChipName(2, text, false), 'pasted-text-2 (7 lines).md')
  const file = createPastedFile(text, 2, true)
  assert.equal(file.name, '粘贴文本 2（7 行）.md')
  assert.equal(file.type, 'text/markdown')
  assert.equal(await file.text(), text, '附件内容必须是原文，不能只留摘要')
})

test('attachPastedText：createDrafts → addAttachments，成功时不释放草稿', () => {
  const seen = []
  const released = []
  const added = []
  const conversation = {
    createDrafts: (sessionId, files, uploadImages) => {
      seen.push({ sessionId, name: files[0].name, uploadImages })
      return [{ id: 'draft-1' }]
    },
    releaseDraftAttachment: (id) => released.push(id),
  }
  const input = { addAttachments: (ids) => { added.push(...ids); return true } }

  assert.equal(attachPastedText(conversation, input, 's1', longText(12), 3, true), true)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].sessionId, 's1')
  assert.equal(seen[0].uploadImages, false, '文本不是图片，不能让它走 inline 图片上传')
  assert.match(seen[0].name, /粘贴文本 3（12 行）\.md/)
  assert.deepEqual(added, ['draft-1'])
  assert.deepEqual(released, [], '已进草稿的附件不该被释放')
})

test('attachPastedText：草稿拒收或控制器抛错时释放刚造的草稿', () => {
  const released = []
  const conversation = {
    createDrafts: () => [{ id: 'draft-x' }],
    releaseDraftAttachment: (id) => released.push(id),
  }
  assert.equal(attachPastedText(conversation, { addAttachments: () => false }, 's1', 'x', 1, true), false)
  assert.deepEqual(released, ['draft-x'], '拒收后必须释放，否则泄漏一个没人看得见的上传')

  released.length = 0
  const throwing = { createDrafts: () => { throw new Error('old host') } }
  assert.equal(attachPastedText(throwing, { addAttachments: () => true }, 's1', 'x', 1, true), false)
  assert.deepEqual(released, [])

  assert.equal(attachPastedText(null, { addAttachments: () => true }, 's1', 'x', 1, true), false)
  assert.equal(attachPastedText(conversation, {}, 's1', 'x', 1, true), false)
})

test('insertFileMention：成功插 file 贴片，路径写不出来的返回 false', () => {
  const refs = []
  const input = { addReferences: (items) => { refs.push(...items); return true } }
  assert.equal(insertFileMention(input, '/a b.md', 'chip'), true)
  assert.equal(refs.length, 1)
  assert.equal(refs[0].ref, '@"/a b.md"')
  assert.equal(refs[0].appearance, 'file')
  assert.equal(refs[0].label, 'chip')

  assert.equal(insertFileMention(input, '/a\tb.md', 'chip'), false)
  assert.equal(refs.length, 1, '写不出来的路径不能发出去')
  assert.equal(insertFileMention({}, '/a.md', 'chip'), false)
  assert.equal(insertFileMention({ addReferences: () => false }, '/a.md', 'chip'), false)
})

/* ── 客户端：会话定位 ───────────────────────────────────────────────── */

test('composerCardOf：从输入框内部节点向上找到卡片', () => {
  const card = { nodeType: 1, tag: 'card' }
  const editor = { nodeType: 1, closest: (sel) => (sel === COMPOSER_SELECTOR ? card : null) }
  assert.equal(composerCardOf(editor), card)
  // 文本节点没有 closest，要靠 parentElement 上溯。
  const textNode = { nodeType: 3, parentElement: editor }
  assert.equal(composerCardOf(textNode), card)
  // 卡片外的节点不能被误判成输入框。
  assert.equal(composerCardOf({ nodeType: 1, closest: () => null }), null)
  assert.equal(composerCardOf(null), null)
})

test('sessionIdFromFiber：沿 fiber.return 找最近的 sessionId，缺失安全返回空串', () => {
  const root = { memoizedProps: { sessionId: 'outer' }, return: null }
  const middle = { memoizedProps: {}, return: root }
  const leaf = { memoizedProps: { sessionId: 'sess-9' }, return: middle }
  assert.equal(sessionIdFromFiber({ ['__reactFiber$abc']: leaf }), 'sess-9')
  // 本层没有就看父层；跳过非字符串与空串。
  assert.equal(sessionIdFromFiber({ ['__reactFiber$abc']: middle }), 'outer')
  assert.equal(sessionIdFromFiber({ ['__reactFiber$abc']: { memoizedProps: { sessionId: '' }, return: null } }), '')
  assert.equal(sessionIdFromFiber({}), '')
  assert.equal(sessionIdFromFiber(null), '')
  assert.equal(sessionIdFromFiber({ ['__reactFiber$abc']: { memoizedProps: {}, return: null } }), '')
})

test('resolveSessionFaces：同一作用域里同时取控制器和输入门面', () => {
  const facade = { marker: 'facade' }
  const controller = { createDrafts: () => [], input: { for: () => facade } }
  const actx = { get: (name) => (name === 'conversation' ? controller : undefined) }
  const sessions = { scope: (id) => (id === 's1' ? actx : undefined) }
  const ctx = { get: (name) => (name === 'sessions' ? sessions : undefined) }
  const faces = resolveSessionFaces(ctx, 's1')
  assert.equal(faces.conversation, controller)
  assert.equal(faces.input, facade)
  assert.equal(resolveSessionInput(ctx, 's1'), facade)
  // 反向：会话不在作用域里 / 服务缺失，都必须返回 null 而不是抛。
  assert.equal(resolveSessionFaces(ctx, 'nope'), null)
  assert.equal(resolveSessionFaces({ get: () => undefined }, 's1'), null)
  assert.equal(resolveSessionFaces({}, 's1'), null)
})

test('resolveSessionFaces：会话作用域没有 conversation 时回落到根服务', () => {
  const facade = { marker: 'root-facade' }
  const rootController = { createDrafts: () => [], input: { for: () => facade } }
  const actx = { get: () => undefined }
  const sessions = { scope: () => actx }
  const ctx = {
    get: (name) => (name === 'sessions' ? sessions : name === 'conversation' ? rootController : undefined),
  }
  const faces = resolveSessionFaces(ctx, 's1')
  assert.equal(faces.conversation, rootController)
  assert.equal(faces.input, facade)
})

test('createSessionMarker：把 sessionId 写到卡片属性上，卸载时摘掉', () => {
  const effects = []
  globalThis.window = {
    React: {
      createElement: (type, props) => ({ type, props }),
      useRef: (initial) => ({ current: initial }),
      useEffect: (fn) => { effects.push(fn) },
    },
  }
  try {
    const Marker = createSessionMarker()
    assert.equal(typeof Marker, 'function', '有 React 时必须能造出组件')

    const attrs = new Map()
    const card = {
      getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
      setAttribute: (name, value) => { attrs.set(name, String(value)) },
      removeAttribute: (name) => { attrs.delete(name) },
    }
    const node = { closest: (sel) => (sel === COMPOSER_SELECTOR ? card : null) }
    const element = Marker({ sessionId: 'sess-42' })
    element.props.ref.current = node
    const cleanup = effects[0]()
    assert.equal(attrs.get(SESSION_ATTR), 'sess-42')
    cleanup()
    assert.equal(attrs.has(SESSION_ATTR), false, '卸载后必须摘掉，否则旧会话 id 会留在新卡片上')

    // 没有 sessionId 时不写（无会话的 hero 输入框就是这种情况）。
    attrs.clear()
    const bare = Marker({})
    bare.props.ref.current = node
    effects[1]()
    assert.equal(attrs.has(SESSION_ATTR), false)
  } finally {
    delete globalThis.window
  }
})

test('createSessionMarker：宿主没有 React 时返回 null，而不是抛错', () => {
  delete globalThis.window
  assert.equal(createSessionMarker(), null)
})

test('createSessionMarker：onSeat 把 sessionId 闭包进卡片监听，卸载时摘掉', () => {
  const effects = []
  globalThis.window = {
    React: {
      createElement: (type, props) => ({ type, props }),
      useRef: (initial) => ({ current: initial }),
      useEffect: (fn) => { effects.push(fn) },
    },
  }
  try {
    const seats = []
    const pasted = []
    const Marker = createSessionMarker((card, sessionId) => {
      seats.push({ card, sessionId })
      const listener = () => { pasted.push(sessionId) }
      card.addEventListener('paste', listener, true)
      return () => card.removeEventListener('paste', listener, true)
    })
    const attrs = new Map()
    const listeners = new Set()
    const card = {
      getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
      setAttribute: (name, value) => { attrs.set(name, String(value)) },
      removeAttribute: (name) => { attrs.delete(name) },
      addEventListener: (type, fn) => { if (type === 'paste') listeners.add(fn) },
      removeEventListener: (type, fn) => { if (type === 'paste') listeners.delete(fn) },
    }
    const node = { closest: (sel) => (sel === COMPOSER_SELECTOR ? card : null) }
    const element = Marker({ sessionId: 'sess-7' })
    element.props.ref.current = node
    const cleanup = effects[0]()

    assert.equal(seats.length, 1)
    assert.equal(seats[0].sessionId, 'sess-7')
    assert.equal(attrs.get(SESSION_ATTR), 'sess-7')
    assert.equal(listeners.size, 1, '卡片上必须挂一个捕获监听')
    for (const listener of listeners) listener()
    assert.deepEqual(pasted, ['sess-7'], '监听必须直接闭包 sessionId，不依赖卡片属性')

    cleanup()
    assert.equal(listeners.size, 0, '卸载后必须摘掉卡片监听')
  } finally {
    delete globalThis.window
  }
})

/* ── 客户端：与宿主往返 ─────────────────────────────────────────────── */

test('storePaste：成功取 path，失败一律 null（不抛）', async () => {
  const original = globalThis.fetch
  const okPath = '/Users/a/.dsh/dsh-npie-fold/pastes/paste-1.md'
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, path: okPath }) })
    assert.equal(await storePaste('s1', 'x'.repeat(1300)), okPath)

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: 'too-large' }) })
    assert.equal(await storePaste('s1', 'text'), null)

    globalThis.fetch = async () => ({ ok: false, json: async () => ({}) })
    assert.equal(await storePaste('s1', 'text'), null)

    globalThis.fetch = async () => { throw new Error('offline') }
    assert.equal(await storePaste('s1', 'text'), null)
  } finally {
    globalThis.fetch = original
  }
})

test('storePaste：请求打到约定的路由上', async () => {
  const original = globalThis.fetch
  let seen = null
  try {
    globalThis.fetch = async (url, init) => {
      seen = { url, body: JSON.parse(init.body) }
      return { ok: true, json: async () => ({ ok: true, path: '/x.md' }) }
    }
    await storePaste('s9', 'hello')
    assert.equal(seen.url, PASTE_API)
    assert.equal(seen.body.sessionId, 's9')
    assert.equal(seen.body.text, 'hello')
  } finally {
    globalThis.fetch = original
  }
})

test('replayPaste：还原时给事件打标记，避免被自己再拦一次', () => {
  const originalDocument = globalThis.document
  const originalClipboardEvent = globalThis.ClipboardEvent
  const originalDataTransfer = globalThis.DataTransfer
  let dispatched = null
  const editor = {
    // 模拟编辑器自己的粘贴处理器：认下这次粘贴（defaultPrevented = true）。
    dispatchEvent: (event) => { dispatched = event; event.defaultPrevented = true; return false },
    focus: () => {},
  }
  const card = { querySelector: () => editor }
  try {
    globalThis.document = { execCommand: () => false }
    globalThis.DataTransfer = class {
      constructor() { this.map = new Map() }
      setData(key, value) { this.map.set(key, value) }
      getData(key) { return this.map.get(key) || '' }
    }
    globalThis.ClipboardEvent = class {
      constructor(type, init) {
        this.type = type
        this.clipboardData = init.clipboardData
        this.defaultPrevented = false
      }
    }
    assert.equal(replayPaste(card, 'abc'), true, '编辑器认下这次还原即成功')
    assert.ok(dispatched, '应该派发了一个粘贴事件')
    assert.equal(dispatched.__npieFoldReplay, true, '没有标记就会无限递归拦截')
    assert.equal(dispatched.clipboardData.getData('text/plain'), 'abc')
  } finally {
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
    if (originalClipboardEvent === undefined) delete globalThis.ClipboardEvent
    else globalThis.ClipboardEvent = originalClipboardEvent
    if (originalDataTransfer === undefined) delete globalThis.DataTransfer
    else globalThis.DataTransfer = originalDataTransfer
  }
})

/* ── 宿主：目录与文件名 ─────────────────────────────────────────────── */

test('dshHome / pasteRoot：DSH_HOME 覆盖优先', () => {
  assert.equal(dshHome({}, '/Users/x'), '/Users/x/.dsh')
  assert.equal(dshHome({ DSH_HOME: '/tmp/dsh' }, '/Users/x'), '/tmp/dsh')
  assert.equal(dshHome({ DSH_HOME: '   ' }, '/Users/x'), '/Users/x/.dsh', '空白覆盖值视为未设置')
  assert.equal(pasteRoot({}, '/Users/x'), '/Users/x/.dsh/dsh-npie-fold/pastes')
})

test('pasteFileName：只有时间戳与随机后缀，不含任何请求字符串', () => {
  const now = new Date(2026, 10, 24, 17, 36, 12).getTime()
  const name = pasteFileName(now, 'a1b2c3')
  assert.equal(name, 'paste-20261124-173612-a1b2c3.md')
  // 反向：路径分隔符与上跳不可能出现在名字里（名字完全由宿主生成）。
  assert.doesNotMatch(name, /[\\/]|\.\./)
})

/* ── 宿主：写盘 ─────────────────────────────────────────────────────── */

const tempRoot = () => mkdtempSync(join(tmpdir(), `fold-paste-test-${process.pid}-`))

test('writePaste：写入原文，缺结尾换行时补一个', async () => {
  const root = tempRoot()
  const out = await writePaste(root, '第一行\n第二行')
  assert.equal(out.ok, true)
  assert.equal(readFileSync(out.path, 'utf8'), '第一行\n第二行\n')
  assert.equal(out.lines, 2)
  // 已经有结尾换行就不重复补。
  const again = await writePaste(root, 'a\n')
  assert.equal(readFileSync(again.path, 'utf8'), 'a\n')
})

test('writePaste：空内容与超限被拒，且不落文件', async () => {
  const root = tempRoot()
  assert.deepEqual(await writePaste(root, '   '), { ok: false, error: 'empty' })
  assert.deepEqual(await writePaste(root, 42), { ok: false, error: 'empty' })
  const tooLarge = await writePaste(root, 'x'.repeat(PASTE_MAX_BYTES + 1))
  assert.deepEqual(tooLarge, { ok: false, error: 'too-large' })
  assert.equal(readdirSync(root).length, 0)
})

test('writePaste：同名不覆盖（wx），冲突时换后缀重试', async () => {
  const root = tempRoot()
  const now = Date.now()
  const first = await writePaste(root, 'one', { now, random: 'abcdef' })
  const second = await writePaste(root, 'two', { now, random: 'abcdef' })
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.notEqual(first.path, second.path)
  assert.equal(readFileSync(first.path, 'utf8'), 'one\n', '先写的文件不能被覆盖')
  assert.equal(readFileSync(second.path, 'utf8'), 'two\n')
})

test('prunePastes：只清过期文件，别的不动', async () => {
  const root = tempRoot()
  const fresh = await writePaste(root, 'fresh', { now: Date.now() })
  const old = await writePaste(root, 'old', { now: Date.now() })
  // 把 old 的 mtime 推到 TTL 之外。
  const stale = (PASTE_TTL_DAYS + 1) * 24 * 60 * 60 * 1000
  utimesSync(old.path, new Date(Date.now() - stale), new Date(Date.now() - stale))

  const removed = await prunePastes(root)
  assert.equal(removed, 1)
  const left = readdirSync(root)
  assert.equal(left.length, 1)
  assert.equal(readFileSync(fresh.path, 'utf8'), 'fresh\n')
})

/* ── 宿主：请求围栏 ─────────────────────────────────────────────────── */

const req = (remoteAddress, host, extra = {}) => ({
  socket: { remoteAddress },
  headers: { host, ...extra },
})

test('isLoopbackRequest：回环地址放行', () => {
  assert.equal(isLoopbackRequest(req('127.0.0.1', 'localhost:5173')), true)
  assert.equal(isLoopbackRequest(req('127.0.0.5', '127.0.0.5:9000')), true)
  assert.equal(isLoopbackRequest(req('::1', '[::1]:5173')), true)
  assert.equal(isLoopbackRequest(req('::ffff:127.0.0.1', 'localhost:5173')), true)
})

test('isLoopbackRequest：局域网、跨站、Host 与 Origin 不符全部拒绝', () => {
  assert.equal(isLoopbackRequest(req('192.168.1.5', '192.168.1.5:5173')), false)
  assert.equal(isLoopbackRequest(req('127.0.0.1', 'evil.example.com')), false, 'Host 不是回环名')
  assert.equal(isLoopbackRequest(req('127.0.0.1', 'localhost:5173', { 'sec-fetch-site': 'cross-site' })), false)
  assert.equal(isLoopbackRequest(req('127.0.0.1', 'localhost:5173', { origin: 'http://evil.example.com' })), false)
  assert.equal(isLoopbackRequest(req('127.0.0.1', 'localhost:5173', { origin: 'http://localhost:5173' })), true)
  assert.equal(isLoopbackRequest(null), false)
})

/* ── 契约一致性 ─────────────────────────────────────────────────────── */

test('applyPasteRoute：POST 真的落盘并回路径，GET 被拒', async () => {
  const root = tempRoot()
  const routes = new Map()
  const ctx = {
    effect: (fn) => { fn() },
    webServer: {
      register: ({ path, handler }) => {
        routes.set(path, handler)
        return () => routes.delete(path)
      },
    },
  }
  applyPasteRoute(ctx, { root })
  assert.ok(routes.has(PASTE_API), '路由没注册上')

  const server = createServer((req, res) => {
    const handler = routes.get(PASTE_API)
    if (!handler) { res.writeHead(404); res.end(); return }
    void handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const posted = await fetch(`http://127.0.0.1:${port}${PASTE_API}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 's1', text: '第一行\n第二行' }),
    })
    const body = await posted.json()
    assert.equal(posted.status, 200)
    assert.equal(body.ok, true, JSON.stringify(body))
    assert.equal(body.lines, 2)
    assert.equal(readFileSync(body.path, 'utf8'), '第一行\n第二行\n', '落盘内容必须是原文')

    const got = await fetch(`http://127.0.0.1:${port}${PASTE_API}`)
    assert.equal(got.status, 405)

    const bad = await fetch(`http://127.0.0.1:${port}${PASTE_API}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    })
    const badBody = await bad.json()
    assert.equal(badBody.ok, false, '空内容不该被写成空文件')
    assert.equal(readdirSync(root).length, 1, '只有第一次那个文件')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('两端常量一致：路由、卡点选择器、标记属性', () => {
  assert.equal(PASTE_API, '/api/npie-fold/paste')
  assert.equal(COMPOSER_SELECTOR, '[data-composer-card]')
  assert.equal(SESSION_ATTR, 'data-npie-fold-session')
  // 标记必须挂在 session 作用域的插槽上，否则拿不到 sessionId。
  assert.equal(MARKER_SLOT, 'conversation.input.overlay')
})

test('悬停预览的两个类名与延迟：CSS / DOM / 判据同一口径', () => {
  assert.equal(PREVIEW_CLASS, 'npie-paste-preview')
  assert.equal(HOVER_SUPPRESS_CLASS, 'npie-quote-hover')
  // 延迟的意义：太短会被「鼠标扫过一行」误触发，太长又像没反应；收起要留出移进浮层的时间。
  assert.ok(HOVER_OPEN_DELAY > 0 && HOVER_OPEN_DELAY <= 300, `开启延迟不合理: ${HOVER_OPEN_DELAY}`)
  assert.ok(HOVER_CLOSE_DELAY > HOVER_OPEN_DELAY, '收起必须比开启更宽容，否则移进浮层前来不及')
  // 静态判据：压制宿主气泡的规则必须真的在样式表里，否则浮层会和原生 tooltip 叠着。
  assert.ok(CSS.includes(`body.${HOVER_SUPPRESS_CLASS} [data-quote-popover]`), '样式表里缺少压制宿主悬停气泡的规则')
  assert.ok(CSS.includes('display: none !important'), '压制必须是 !important，宿主的 tooltip 是内联/高优先级定位')
  // 宿主气泡是「卡片外壳 div > 内容 span」，只藏内容会留一个空壳，外壳也得一起藏。
  assert.ok(CSS.includes(`body.${HOVER_SUPPRESS_CLASS} div:has(> [data-quote-popover])`), '外壳没被藏掉，会剩一个空泡')
  // 反向对照：规矩不能写成全局隐藏，否则所有引用都失去原生提示。
  assert.ok(!/^\s*\[data-quote-popover\]\s*\{/mu.test(CSS), '不许全局隐藏宿主的引用气泡')
})

test('预览卡尺寸：固定宽度 + 低高度上限，不再跟着输入框拉满', () => {
  // 2026-12-09 用户要求放宽一档：上限随需求调整，但仍需留出视口边距。
  assert.ok(PREVIEW_WIDTH >= 260 && PREVIEW_WIDTH <= 420, `宽度上限不合理: ${PREVIEW_WIDTH}`)
  assert.ok(CSS.includes('max-height: min(44vh, 320px)'), '高度上限没落到样式表里')
  // 反向对照：旧的超大高度上限不能还留在样式里（改样式时最容易漏改一处）。
  assert.ok(!CSS.includes('min(60vh, 520px)'), '旧的超大高度上限仍在')
})

test('胶囊贴片样式：只锚宿主的语义属性，不依赖哈希类名', () => {
  for (const hook of ['[data-composer-quote]', '[data-quote-preview]', '[data-quote-preview-text]']) {
    assert.ok(CSS.includes(hook), `缺少样式锚点: ${hook}`)
  }
  assert.ok(CSS.includes('background: var(--dsw-alias-bg-layer-2'), '胶囊没有灰底贴片外观')
  assert.ok(CSS.includes('border-radius: 7px'), '胶囊没有圆角')
  assert.ok(CSS.includes('background: #0f9a9a'), '胶囊缺少实心小图标底色')
  // 反向对照：不许写成依赖宿主哈希类名的样式（宿主一升级就失效）。
  assert.ok(!CSS.includes('_80azRW_'), '样式里不许写死宿主哈希类名')
})

/* ── 引用胶囊：粘贴的首选形态 ────────────────────────────────────────── */

test('pasteQuoteSummary：胶囊上只有正文摘录，不带序号前缀，明细报字数行数', () => {
  const long = longText(40)
  const zh = pasteQuoteSummary(long, 2, true)
  // 用户明确要求：不要「粘贴文本 #1」这类前缀，胶囊上直接是正文开头。
  assert.ok(!/[#＃]\d/u.test(zh.label), `胶囊文案里不许出现序号，实际: ${zh.label}`)
  assert.ok(!zh.label.includes('粘贴文本'), `胶囊文案里不许出现「粘贴文本」，实际: ${zh.label}`)
  assert.ok(zh.label.includes('第 1 行'), `摘录要能认出是哪段，实际: ${zh.label}`)
  assert.ok(zh.label.endsWith('…'), '截断必须带省略号，否则看不出还有后文')
  assert.equal(zh.label.length, QUOTE_BODY_MAX + 1, '摘录 = 上限 + 省略号')
  // 可见文本只有 label：body 留空，避免同一个开头在胶囊上出现两次。
  assert.equal(zh.body, '', 'body 必须留空，摘录已经放在 label 里')
  assert.match(zh.detail, /共 \d+ 字 · 40 行/u)
  assert.match(zh.title, /粘贴/u)

  const en = pasteQuoteSummary(longText(3), 1, false)
  assert.match(en.detail, /chars · 3 lines$/u)
  // 反向：语言参数真的起作用，不是恒返回中文。
  assert.notEqual(zh.detail, en.detail)
})

test('pasteQuoteSummary：短文本不截断、不加省略号', () => {
  const summary = pasteQuoteSummary('帮我看看这段日志', 1, true)
  assert.equal(summary.label, '帮我看看这段日志')
  assert.ok(!summary.label.endsWith('…'))
})

test('quoteBody：超长截断并加省略号，短文本原样', () => {
  assert.equal(quoteBody('短内容'), '短内容')
  const long = quoteBody('a'.repeat(200))
  assert.equal(long.length, QUOTE_BODY_MAX + 1, '截断到上限 + 省略号')
  assert.ok(long.endsWith('…'))
  // 换行折成单空格，否则胶囊会被撑成多行。
  assert.equal(quoteBody('第一行\n第二行'), '第一行 第二行')
  assert.equal(quoteBody(''), '')
  assert.equal(quoteBody(undefined), '')
})

test('insertQuoteChip：调用宿主 insertQuote，拒插/抛错都返回 false', () => {
  const calls = []
  const input = {
    insertQuote: (text, summary) => { calls.push({ text, summary }); return true },
  }
  assert.equal(insertQuoteChip(input, longText(30), 3, true), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, longText(30), '正文必须原样交给宿主')
  // 摘要里的可见文本是正文摘录，不是「粘贴文本 #3」。
  assert.ok(calls[0].summary.label.includes('第 1 行'))
  assert.ok(!calls[0].summary.label.includes('#'))

  // 反向对照 1：宿主拒插（提交中 / 被 composer block 拦住）→ false，调用方要回退。
  assert.equal(insertQuoteChip({ insertQuote: () => false }, longText(30), 1, true), false)
  // 反向对照 2：老宿主没有这个方法。
  assert.equal(insertQuoteChip({}, longText(30), 1, true), false)
  assert.equal(insertQuoteChip(null, longText(30), 1, true), false)
  // 反向对照 3：抛错不能把粘贴链路炸掉。
  assert.equal(insertQuoteChip({ insertQuote: () => { throw new Error('disposed') } }, longText(30), 1, true), false)
  // 反向对照 4：空文本不插。
  assert.equal(insertQuoteChip({ insertQuote: () => true }, '   ', 1, true), false)
})

test('parseQuoteBlocks：按 > 前缀反解回原文，多块与空行都不串', () => {
  const quote = (text) => text.split('\n').map((line) => `> ${line}`).join('\n')
  const a = '第一段\n第二行'
  const b = '另一段'
  const draft = `${quote(a)}\n\n${quote(b)}`

  assert.deepEqual(parseQuoteBlocks(draft), [a, b])
  // 空行不是引用；纯文本行会切断引用块。
  assert.deepEqual(parseQuoteBlocks('普通文字\n> 引用\n普通文字'), ['引用'])
  assert.deepEqual(parseQuoteBlocks(''), [])
  assert.deepEqual(parseQuoteBlocks(undefined), [])
  // 反向：草稿里没有引用块时必须返回空数组，否则预览会拿到错位的正文。
  assert.deepEqual(parseQuoteBlocks('就是一段普通文字'), [])
})

test('expandableQuoteBlock：只有一块引用才允许展开替换整个草稿', () => {
  const quote = (text) => text.split('\n').map((line) => `> ${line}`).join('\n')
  assert.equal(expandableQuoteBlock(quote('只有这段')), 0)
  assert.equal(expandableQuoteBlock(`${quote('只有这段')}\n`), 0, '结尾换行不算别的内容')

  // 反向对照：草稿里还有别的内容时，setDraft 会把它们冲掉 → 必须拒绝。
  assert.equal(expandableQuoteBlock(`我还想写点别的\n\n${quote('只有这段')}`), -1)
  assert.equal(expandableQuoteBlock(`${quote('一段')}\n\n${quote('两段')}`), -1)
  assert.equal(expandableQuoteBlock(''), -1)
  assert.equal(expandableQuoteBlock('纯文本'), -1)
})

test('rememberPastedText / pastedTextAt：会话隔离、按位置取回', () => {
  rememberPastedText('s-a', '第一段')
  rememberPastedText('s-a', '第二段')
  rememberPastedText('s-b', '别的会话')
  assert.equal(pastedTextAt('s-a', 0), '第一段')
  assert.equal(pastedTextAt('s-a', 1), '第二段', '同一个会话按插入顺序追加，不覆盖前一条')
  assert.equal(pastedTextAt('s-b', 0), '别的会话', '两个会话不串味')
  // 反向对照：没登记过 / 越界 / 非法位置都不能编出内容。
  assert.equal(pastedTextAt('s-c', 0), '')
  assert.equal(pastedTextAt('s-a', 9), '')
  assert.equal(pastedTextAt('s-a', -1), '')
  assert.equal(pastedTextAt('', 0), '')
  // 空会话 id / 空文本不登记，避免污染「只有一个会话」这类判断。
  rememberPastedText('', '没有会话的文本')
  rememberPastedText('s-a', '')
  assert.equal(pastedTextAt('', 0), '')
  assert.equal(pastedTextAt('s-a', 2), '')
})

test('rememberCardSession / cardSessionOf：属性被摘下时预览仍能找到会话', () => {
  const card = {}
  assert.equal(cardSessionOf(card), '', '没记过时为空串')
  rememberCardSession(card, 's1')
  assert.equal(cardSessionOf(card), 's1')
  // 反向对照：换一张卡不共享。
  assert.equal(cardSessionOf({}), '')
  assert.equal(cardSessionOf(null), '')
  assert.equal(cardSessionOf('not-a-card'), '')
})

test('readDraftOf：拿到 input 与草稿投影，读不到时返回 null', () => {
  const conversation = {
    input: {
      for: () => ({
        state: { getSnapshot: () => ({ draft: '> 第一行' }) },
      }),
    },
  }
  const ctx = {
    get: (name) => (name === 'sessions'
      ? { scope: () => ({ get: (n) => (n === 'conversation' ? conversation : undefined) }) }
      : undefined),
  }
  const read = readDraftOf(ctx, 's1')
  assert.ok(read, '应当读到草稿')
  assert.equal(read.draft, '> 第一行')
  assert.equal(typeof read.input.state.getSnapshot, 'function')

  assert.equal(readDraftOf(ctx, ''), null, '没有会话 id 时不猜')
  assert.equal(readDraftOf({ get: () => undefined }, 's1'), null)
})

test('readDraftOf：state 读不出来时不抛，退化成空草稿', () => {
  const conversation = {
    input: { for: () => ({ state: { getSnapshot: () => { throw new Error('disposed') } } }) },
  }
  const ctx = {
    get: (name) => (name === 'sessions'
      ? { scope: () => ({ get: (n) => (n === 'conversation' ? conversation : undefined) }) }
      : undefined),
  }
  const read = readDraftOf(ctx, 's1')
  assert.ok(read)
  assert.equal(read.draft, '', '读不到就是空串，预览改走内存兜底')
})

