/**
 * dsh-npie-fold — 浏览器半区（由 build.mjs 生成，不要手改）。
 * source-sha1: 67b81d16943ea29f17a9ea53c155479abc892502
 *
 * 改行为请改 src/client.js，然后 node build.mjs。
 */
window.__ModuleLoader__.load({
  id: "dsh-npie-fold",
  // ★ 形参 `require` 必须收：dsh 0.3.0 起宿主不再把 React 挂到全局
  // （rc.1 实测 `window.React` = undefined，页面只剩 `__ModuleLoader__`），
  // 模块工厂的 `require('react')` 才是宿主预映射的那一份 React。旧外壳写成
  // `factory: () =>`，源里再读全局 React ⇒ 粘贴转文件整块静默失效。
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

/**
 * dsh-npie-fold — 浏览器半区（唯一事实源，client.js 由 build.mjs 生成）。
 *
 * 解决的事：dsh 对话流里的**用户消息气泡没有任何高度限制**。宿主
 * `dsh-client-ui-chat/src/client/chat/MessageItem.module.css` 的 `.userStack`
 * 只写了 `max-width`，没有 `max-height` / `line-clamp`；设置页的三个折叠项
 * （transcriptView / collapseTiming / foldedReplies）作用域全是「助手过程」，
 * 不覆盖用户消息。于是一条几千字的 prompt 会把整屏顶满，历史消息全被推走。
 *
 * 折叠侧只做一件事：**超过阈值的气泡限高 + 底部渐隐 + 一键展开**。
 *
 * 三条纪律：
 *   1. **不改宿主数据**。折叠是纯展示层，属性写在气泡 DOM 上；插件停用后
 *      宿主下次渲染即恢复原样，会话记录一个字节都没动过。
 *   2. **不改宿主类名**。CSS Modules 的类名带哈希（`.JoiKIa_sessionRow` 这类），
 *      版本一升就断。只认语义属性 `[data-message-bubble]`，那是宿主自己写在
 *      元素上的稳定锚点（UserContent.tsx:47）。
 *   3. **不接管 React 子树**。只在气泡的**父节点**末尾追加一个按钮，
 *      React 重渲染时若把它挤掉，观察器会补回来 —— 最坏情况只是按钮短暂消失，
 *      不会白屏、不会崩组件树。
 *
 * 为什么按钮放在气泡外面：折叠态给气泡加了 `overflow: hidden`，放里面会被一起裁掉。
 */

const PKG = 'dsh-npie-fold'

/** 少于此字符数不折叠。短消息折叠没有价值，反而多一次点击。 */
const FOLD_MIN_CHARS = 800

/** 折叠后保留的最大高度（px）。约 10 行正文，足够认出是哪条消息。 */
const FOLD_MAX_HEIGHT = 280

/** 折叠高度不超过视口高度的这个比例 —— 小窗口下固定高度会占满整屏。 */
const FOLD_VIEWPORT_RATIO = 0.32

/** 折叠下限：再小就只剩两三行，认不出是哪条消息。 */
const FOLD_MIN_HEIGHT = 180

/** 高度容差：正好卡在阈值附近的气泡不反复折叠 / 展开。 */
const FOLD_TOLERANCE = 24

/** 宿主的稳定锚点。不要换成类名。 */
const BUBBLE_SELECTOR = '[data-message-bubble]'

const FOLD_ATTR = 'data-npie-fold'
const OPEN_ATTR = 'data-npie-open'
const TOGGLE_ATTR = 'data-npie-fold-toggle'
const TOGGLE_CLASS = 'npie-fold-toggle'

/**
 * 本客户端入口要用到的 cordis 服务。
 *
 * ★ 必须声明 `slots`：cordis 4.2 的 Context 代理对**未声明**的服务属性直接抛
 * `cannot get property "slots" without inject`（0.3.0-rc.1 实测，整条客户端
 * 入口因此 failed）。以前没暴露是因为 `createSessionMarker()` 先返回 null，
 * `!marker || !ctx.slots` 短路掉了这次属性访问 —— 属于「修好 React 才露头」的
 * 潜伏缺陷。
 *
 * `sessions` / `conversation` / `locale` 故意**不**声明：它们都走
 * `ctx.get(name)` 机会性读取（缺了只降级，不该让整条 fiber pending）。
 */
const inject = ['slots']

/**
 * 折叠后保留的高度。
 * @param viewportHeight - 当前视口高度（px）。
 * @returns 夹在 [FOLD_MIN_HEIGHT, FOLD_MAX_HEIGHT] 之间、且不超过视口比例的值。
 */
function foldLimit(viewportHeight) {
  const byViewport = Math.round((Number(viewportHeight) || 900) * FOLD_VIEWPORT_RATIO)
  return Math.max(FOLD_MIN_HEIGHT, Math.min(FOLD_MAX_HEIGHT, byViewport))
}

/**
 * 是否应当折叠。
 *
 * 两个条件必须同时成立：字符数够多，**且**实际渲染高度真的超了。只看字符数会误伤
 * —— 一行 900 个字符的代码在宽列里可能只有 3 行，不需要折叠。
 *
 * @param chars - 气泡文本长度。
 * @param height - 未折叠时的 `scrollHeight`。
 * @param viewportHeight - 当前视口高度。
 * @returns 需要折叠时为 true。
 */
function shouldFold(chars, height, viewportHeight) {
  if (!(Number(chars) >= FOLD_MIN_CHARS)) return false
  return Number(height) > foldLimit(viewportHeight) + FOLD_TOLERANCE
}

/**
 * 字数的紧凑写法。
 * @param chars - 字符数。
 * @param zh - 是否中文界面。
 * @returns 例如 `3.2 千字` / `3.2k chars`。
 */
function formatChars(chars, zh) {
  const n = Math.max(0, Number(chars) || 0)
  if (n >= 10000) return zh ? `${(n / 10000).toFixed(1)} 万字` : `${(n / 1000).toFixed(0)}k chars`
  if (n >= 1000) return zh ? `${(n / 1000).toFixed(1)} 千字` : `${(n / 1000).toFixed(1)}k chars`
  return zh ? `${n} 字` : `${n} chars`
}

/**
 * 按钮文案。
 * @param open - 当前是否已展开。
 * @param chars - 字符数。
 * @param zh - 是否中文界面。
 * @returns 例如 `展开全文 · 共 3.2 千字`。
 */
function toggleLabel(open, chars, zh) {
  const size = formatChars(chars, zh)
  if (open) return zh ? '收起' : 'Collapse'
  return zh ? `展开全文 · 共 ${size}` : `Show all · ${size}`
}

/**
 * 气泡文本没有变化时不必重测。
 * @param el - 气泡元素。
 * @returns 用于去重的指纹（长度 + 首尾片段），避免整段文本进内存。
 */
function bubbleFingerprint(el) {
  const text = el && typeof el.textContent === 'string' ? el.textContent : ''
  if (text.length === 0) return '0::'
  return `${text.length}:${text.slice(0, 24)}:${text.slice(-24)}`
}

/**
 * 展开后的气泡在重建时要还原成展开态：用户点过「展开」就不该被一次重渲染打回折叠。
 * @param key - {@link bubbleFingerprint} 的结果。
 * @param limit - 记住的条数上限，超出时丢最早的。
 * @returns 一个只保留最近若干 key 的集合行为。
 */
function createOpenMemory(limit = 50) {
  const order = []
  const set = new Set()
  return {
    has(key) { return set.has(key) },
    add(key) {
      if (set.has(key)) return
      set.add(key)
      order.push(key)
      if (order.length > limit) set.delete(order.shift())
    },
    delete(key) { set.delete(key) },
    get size() { return set.size },
  }
}

/**
 * 语言标记是否中文。
 * @param lang - BCP-47 语言标记。
 * @returns `zh` / `zh-CN` / `zh-Hans` 这类为 true。
 */
function isChineseLang(lang) {
  return /^zh\b/i.test(String(lang || ''))
}

/**
 * 读宿主语言服务的当前值。
 *
 * 这是唯一不会骗人的来源：宿主自己按它选词典、也由它负责把 `<html lang>` 同步成
 * 当前语言。`<html lang>` 在启动早期可能还是模板里的 `en`，而界面已经是中文，
 * 所以不能把它当第一优先。
 *
 * @param ctx - 插件上下文。
 * @returns 当前 locale id（如 `zh` / `en`），读不到时为空串。
 */
function localeActive(ctx) {
  try {
    const service = ctx && typeof ctx.get === 'function' ? ctx.get('locale') : ctx && ctx.locale
    if (!service || typeof service.getSnapshot !== 'function') return ''
    const snapshot = service.getSnapshot()
    return snapshot && typeof snapshot.active === 'string' ? snapshot.active : ''
  } catch (_) { return '' }
}

/**
 * 判断界面语言。
 *
 * 优先级：宿主 locale 服务 → `<html lang>` → `navigator.language`。
 * 第一项是权威值；后两项是服务缺席时的降级，其中 html lang 可能滞后于真实界面。
 *
 * @param doc - 文档对象（判据注入用）。
 * @param nav - navigator 对象（判据注入用）。
 * @param locale - 宿主当前 locale id（判据注入用）。
 * @returns 界面为中文时 true。
 */
function detectChineseUi(
  doc = typeof document === 'undefined' ? null : document,
  nav = typeof navigator === 'undefined' ? null : navigator,
  locale = '',
) {
  if (locale) return isChineseLang(locale)
  const html = doc && doc.documentElement ? doc.documentElement.lang : ''
  if (html) return isChineseLang(html)
  return isChineseLang(nav && nav.language)
}

/* ══════════════════════════════════════════════════════════════════════════
 * 第二部分：长文本粘贴 → 引用胶囊（次选才落成文件）
 *
 * 要解决的事：把几千字直接粘进输入框，正文会原样进草稿、再原样进对话流，
 * 输入框被撑成半屏，发出去的气泡又把整屏顶满。
 *
 * 首选路径是宿主自己的引用节点（见「第二部分之二」）：正文进消息，输入框里只留
 * 一枚带摘要的胶囊。下面这些是**没有 `insertQuote` 的老宿主**用的两条退路：
 *
 *   1. `.md` 附件：`conversation.createDrafts(id, [file], false)` → `input.addAttachments([id])`。
 *      草稿栏出现真正的**文件 chip**，模型收到一行 handle 指过去。
 *   2. 落盘 + `@path` 提及：插件自己的 `~/.dsh/dsh-npie-fold/pastes/` + `addReferences`。
 *
 * 三条纪律：
 *   1. **绝不吞内容**。只有在门口确认能接管后才 `preventDefault()`；三条路都失败时
 *      一律 `replayPaste()` 把原始粘贴还原给编辑器。
 *   2. **不碰宿主数据**。兜底文件写在插件自己的目录下；附件由宿主的上传服务管理。
 *   3. **只认语义锚点**。卡片用 `[data-composer-card]`、胶囊用 `[data-composer-quote]`；
 *      会话 id 由注册进 `conversation.input.overlay`（session 作用域，宿主自动注入
 *      `sessionId` prop）的隐藏标记写到卡片属性上，不去猜 React 内部结构。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 超过这个字符数就落成文件。 */
const PASTE_MIN_CHARS = 1200

/** 或者超过这个行数（代码片段常常行多字少）。 */
const PASTE_MIN_LINES = 16

/** 宿主半区的写入接口（见 index.js 的 PASTE_API）。 */
const PASTE_API = '/api/npie-fold/paste'

/** 卡片上的会话标记属性，由插槽里的隐藏组件写入。 */
const SESSION_ATTR = 'data-npie-fold-session'

/** 宿主输入框卡片的语义锚点（InputBar.tsx）。 */
const COMPOSER_SELECTOR = '[data-composer-card]'

/** 承载标记的插槽：session 作用域、在卡片内部、hero 与常规输入框都会渲染。 */
const MARKER_SLOT = 'conversation.input.overlay'

/**
 * 备用标记插槽。
 *
 * 宿主只保证「session 作用域的插槽组件能拿到 sessionId」这一条通例，但具体哪个插槽
 * 在 hero 态也渲染，源码里是 `variant === 'composer'` 才渲染 dock。两处都挂 ——
 * 谁生效都一样，都不生效时下面的引用计数也不会把标记弄坏。
 */
const MARKER_SLOT_FALLBACK = 'conversation.composer.dock'

/**
 * 行数（末尾换行不算一行）。
 * @param text - 待测文本。
 * @returns 行数，空文本为 0。
 */
function countLines(text) {
  const value = typeof text === 'string' ? text : ''
  if (value === '') return 0
  const body = value.endsWith('\n') ? value.slice(0, -1) : value
  return body.split('\n').length
}

/**
 * 这次粘贴是否该落成文件贴片。
 * @param text - 剪贴板纯文本。
 * @returns 需要接管时为 true。
 */
function shouldStorePaste(text) {
  if (typeof text !== 'string' || text.trim() === '') return false
  if (text.length >= PASTE_MIN_CHARS) return true
  return countLines(text) >= PASTE_MIN_LINES
}

/**
 * 把路径写成宿主的 `@` 提及文本。
 *
 * 与 `dsh-file-reference/grammar` 的 `formatFileMention` 同一条规则：含空白就加引号，
 * 含控制字符或双引号则无法表达（返回空串，调用方据此放弃接管）。
 *
 * @param path - 绝对路径。
 * @returns 例如 `/a/b.md` → `@/a/b.md`、`/a b.md` → `@"/a b.md"`。
 */
function formatMention(path) {
  const value = typeof path === 'string' ? path : ''
  if (value === '') return ''
  if (/[\u0000-\u001f\u007f-\u009f"]/u.test(value)) return ''
  return /\s/u.test(value) ? `@"${value}"` : `@${value}`
}

/**
 * 附件贴片的显示文件名。
 *
 * 这个名字会出现两处：草稿附件栏里的 chip、以及模型收到的那行 handle
 * （名称 + 字节数 + 摘要 + 只读路径）。所以它要能说清「这是什么、多长」。
 *
 * @param index - 本会话里的第几次粘贴（从 1 起）。
 * @param text - 原始文本。
 * @param zh - 是否中文界面。
 * @returns 例如 `粘贴文本 1（480 行）.md`。
 */
function pasteChipName(index, text, zh) {
  const lines = countLines(text)
  return zh ? `粘贴文本 ${index}（${lines} 行）.md` : `pasted-text-${index} (${lines} lines).md`
}

/**
 * 用粘贴内容造一个浏览器文件对象。
 *
 * 这是「附件贴片」的原料：宿主拿到 `File` 就按普通附件处理 —— 后台校验、
 * 存进 harness home、草稿栏出现文件 chip，模型收到一行 handle 指过去。
 * 不依赖文件系统路径，所以浏览器里也能造。
 *
 * @param text - 原始文本。
 * @param index - 本会话里的第几次粘贴。
 * @param zh - 是否中文界面。
 * @returns `text/markdown` 的 File。
 */
function createPastedFile(text, index, zh) {
  return new File([text], pasteChipName(index, text, zh), { type: 'text/markdown' })
}

/**
 * 把文本附件插进指定会话的草稿，走宿主拖放文件用的同一条链路。
 *
 * `createDrafts` 会立刻启动后台上传，`addAttachments` 把草稿 id 放进输入状态，
 * 草稿栏随即出现文件 chip。任一步失败都要释放刚造的草稿，否则会泄漏一个
 * 永远不进草稿、也不会被用户看到的上传任务。
 *
 * @param conversation - `actx.get('conversation')` 返回的控制器。
 * @param input - 该会话的 `SessionInput` 门面。
 * @param sessionId - 会话 id。
 * @param text - 原始文本。
 * @param index - 本会话里的第几次粘贴。
 * @param zh - 是否中文界面。
 * @returns 附件已进草稿时为 true。
 */
function attachPastedText(conversation, input, sessionId, text, index, zh) {
  if (!conversation || typeof conversation.createDrafts !== 'function') return false
  if (!input || typeof input.addAttachments !== 'function') return false

  let drafts = []
  let accepted = false
  try {
    const file = createPastedFile(text, index, zh)
    // 文本不是图片，uploadImages 必须是 false；宿主对文件类型本就无条件上传。
    drafts = conversation.createDrafts(sessionId, [file], false) || []
    if (!Array.isArray(drafts) || drafts.length !== 1 || !drafts[0] || !drafts[0].id) return false
    accepted = input.addAttachments([drafts[0].id]) === true
    return accepted
  } catch (_) {
    return false
  } finally {
    if (!accepted && drafts.length > 0 && typeof conversation.releaseDraftAttachment === 'function') {
      for (const draft of drafts) {
        if (draft && draft.id) {
          try { conversation.releaseDraftAttachment(draft.id) } catch (_) { /* 释放失败也不能吞原文 */ }
        }
      }
    }
  }
}

/**
 * 文件贴片在输入框里显示的名字。
 * @param index - 本会话里的第几次粘贴（从 1 起）。
 * @param text - 原始文本。
 * @param zh - 是否中文界面。
 * @returns 例如 `粘贴文本 #2 · 480 行`。
 */
function pasteLabel(index, text, zh) {
  const lines = countLines(text)
  return zh ? `粘贴文本 #${index} · ${lines} 行` : `Pasted text #${index} · ${lines} lines`
}

/* ══════════════════════════════════════════════════════════════════════════
 * 第二部分之二：粘贴长文本 → 引用胶囊（默认路径）
 *
 * 要的效果：几万字贴进输入框，输入框里只多一枚**胶囊贴片**，正文全文随消息一起发出去，
 * 发送后气泡里是可折叠的引用块。
 *
 * 用的是宿主自己的原语 —— `SessionInput.insertQuote(text, summary)`
 * （`dsh-client-ui-conversation/src/client/contract/input.ts:194`）：
 *
 *   > Insert text as an atomic quote. The sent message carries it as a Markdown blockquote.
 *   > summary — readable display shown in the composer instead of `text`.
 *
 * 也就是说：**正文进消息、胶囊只负责显示摘要**，这正是「贴片」的语义。宿主渲染
 * `QuotePreview`（灰底胶囊 + 引用号 + 删除按钮 + 悬停摘要气泡），外观与用户想要的
 * 一致，且升降级由宿主维护。
 *
 * 为什么不自己画一个胶囊再想办法把正文塞进消息：草稿正文归宿主的 Lexical 编辑器所有，
 * 插件没法在提交瞬间替换它。**能让正文进消息、又不占屏幕的唯一原生载体就是引用节点**。
 * 文件附件是次选（正文变成磁盘文件，模型得先读），只在宿主没有 `insertQuote` 时使用。
 *
 * 我们额外加的一层：**点胶囊弹全文预览卡**（宿主只有悬停气泡），以及「展开到输入框
 * 编辑」——一次性把这一段搬回编辑器变成普通可编辑文本。
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * 引用胶囊的 DOM 锚点。
 *
 * `QuoteNode.createDOM` 给每个引用节点写 `data-composer-quote`（见
 * `input/editor/QuoteNode.tsx`）。这是宿主自己的语义属性，不是 CSS Modules 的哈希类名。
 */
const QUOTE_SELECTOR = '[data-composer-quote]'

/**
 * 胶囊上那行正文摘录的长度上限（字符）。
 *
 * 胶囊是行内元素、跟着文本走，摘录过长会把输入框那一行撑开。宿主自己的样式给了
 * `max-width: min(80%, 300px)` + 省略号，14 个中文字约 200px，正好落在可见范围内，
 * 既认得出是哪段，又不会把光标挤走。要看全文靠悬停预览。
 */
const QUOTE_BODY_MAX = 14

/** 预览浮层的类名：CSS 与 DOM 共用这一个真源。 */
const PREVIEW_CLASS = 'npie-paste-preview'

/**
 * 预览浮层的宽度上限（px）。
 *
 * 这张卡只干一件事：让人确认「刚才贴进来的是什么」。跟着输入框拉满整屏会把下面
 * 的对话全挡住；380px 一行约 30 个汉字，读得清又不喧宾夺主。窄窗口下按视口再收。
 */
const PREVIEW_WIDTH = 380

/**
 * 加在 `<body>` 上的压制标记。
 *
 * 宿主的 `QuotePreview` 用 `openDelayMs: 0` 的 tooltip 显示 `summary`；我们的浮层出来时
 * 两层会叠在一起把正文挡住。只在浮层存在期间给它加这个类，CSS 里一条
 * `body.${HOVER_SUPPRESS_CLASS} [data-quote-popover] { display: none }` 压住宿主那层。
 */
const HOVER_SUPPRESS_CLASS = 'npie-quote-hover'

/** 悬停多久才弹浮层（毫秒）。太短会被「扫过一行」误触发，太长又像没反应。 */
const HOVER_OPEN_DELAY = 140

/** 鼠标离开后多久收起（毫秒）。留一点时间让用户把鼠标移进浮层继续滚动。 */
const HOVER_CLOSE_DELAY = 240

/**
 * 把换行与连续空白压成单个空格（只用于胶囊上那一行摘录）。
 * @param text - 原文。
 * @returns 单行文本；入参非字符串时为空串。
 */
function flattenText(text) {
  return String(text === undefined || text === null ? '' : text).replace(/\s+/gu, ' ').trim()
}

/**
 * 胶囊上那行正文摘录。
 * @param text - 原文。
 * @param max - 截断长度。
 * @returns 例如 `第 1 行：报错日志…`。
 */
function quoteBody(text, max = QUOTE_BODY_MAX) {
  const flat = flattenText(text)
  if (flat === '') return ''
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * 引用胶囊的摘要。
 *
 * 宿主 `QuotePreview` 的渲染规则（`dsh-web-frontend` 的 `QuotePreview` 里 `source` 那个
 * span）：摘要存在时可见文本 = `label` + 一个空格 + `body`。所以**要把「正文前十几个字」
 * 放在 `label` 里**，`body` 留空 —— 否则同一个开头会在胶囊上出现两次。
 *
 * 不加「粘贴文本 #N」这类前缀：胶囊上只有正文本身，和用户熟悉的粘贴效果一致。
 * 序号不再承担任何作用（原文靠草稿投影 + 内存数组按位置取）。
 *
 * @param text - 原文。
 * @param _index - 本会话里的第几次粘贴。保留参数是为了调用点与判据签名稳定，不再进文案。
 * @param zh - 是否中文界面。
 * @returns `{ label, title, detail, body }`。
 */
function pasteQuoteSummary(text, _index, zh) {
  const chars = String(text === undefined || text === null ? '' : text).length
  const lines = countLines(text)
  return {
    label: quoteBody(text, QUOTE_BODY_MAX),
    title: zh ? '粘贴的长文本' : 'Pasted text',
    detail: zh ? `共 ${chars} 字 · ${lines} 行` : `${chars} chars · ${lines} lines`,
    body: '',
  }
}

/**
 * 把长文本插成引用胶囊。
 *
 * 宿主在三种情况下会拒插并返回 false：编辑器已释放、输入状态不在 `plain`
 * （正在提交 / 被 composer block 拦住）、文本为空。任何一种都要让调用方回退，
 * 不能把内容吞掉。
 *
 * @param input - 该会话的 `SessionInput` 门面。
 * @param text - 原文。
 * @param index - 本会话里的第几次粘贴。
 * @param zh - 是否中文界面。
 * @returns 胶囊已插进草稿时为 true。
 */
function insertQuoteChip(input, text, index, zh) {
  if (!input || typeof input.insertQuote !== 'function') return false
  if (typeof text !== 'string' || text.trim() === '') return false
  try {
    return input.insertQuote(text, pasteQuoteSummary(text, index, zh)) === true
  } catch (_) { return false }
}

/**
 * 从草稿投影里切出所有引用块。
 *
 * 宿主的 `formatQuoteText` 给引用的每一行加 `> `，所以反向按行切：连续的 `>` 行是一块，
 * 去掉前缀就是原文。相邻两块引用之间若没有普通行，会被并成一块 —— 粘贴场景里
 * 一段长文本本来就只有一块，这个合并无副作用。
 *
 * @param draft - `input.state.getSnapshot().draft`（剪贴板投影）。
 * @returns 每块引用的原文，按出现顺序。
 */
function parseQuoteBlocks(draft) {
  const lines = String(draft === undefined || draft === null ? '' : draft).split('\n')
  const blocks = []
  let current = null
  for (const line of lines) {
    if (line.charAt(0) === '>') {
      if (current === null) {
        current = []
        blocks.push(current)
      }
      current.push(line.slice(1).replace(/^ /u, ''))
      continue
    }
    current = null
  }
  return blocks.map((body) => body.join('\n'))
}

/**
 * 草稿能不能安全地「展开成可编辑纯文本」。
 *
 * 展开用的是 `setDraft`，它替换**整个**草稿。所以只有草稿里除这一块引用外没有别的内容时
 * 才允许 —— 否则会把用户另外打的字、另外贴的附件一起冲掉。
 *
 * @param draft - 剪贴板投影。
 * @returns 唯一那块引用的下标；不安全时 -1。
 */
function expandableQuoteBlock(draft) {
  const value = String(draft === undefined || draft === null ? '' : draft)
  if (value.trim() === '') return -1
  if (parseQuoteBlocks(value).length !== 1) return -1
  const rest = value.split('\n').filter((line) => line.charAt(0) !== '>' && line.trim() !== '')
  return rest.length === 0 ? 0 : -1
}

/**
 * 粘贴原文的内存副本，供「草稿投影读不到原文」时兜底。
 *
 * 主路径是从草稿投影里反解（不占内存、重启也在）；这份副本只在投影被宿主改写、
 * 或者同一块引用里被用户补了字导致反解不完整时兜底。键是会话 id、值是**按插入顺序
 * 排列的原文数组** —— 胶囊上不再有 `#N` 可以回读，位置是唯一可靠的对应关系。
 */
const pastedTexts = new Map()

/**
 * 输入框卡片 → 会话 id。
 *
 * 预览浮层要靠会话 id 去读草稿投影，而卡片上的 `data-npie-fold-session` 是**标记组件**
 * 写的：标记卸载（切 tab、插槽重排）会把它摘掉，这时预览就会「点了没反应」。
 * 粘贴时我们已经解析出了 id，存在这里，等于给预览留了一条不依赖 DOM 属性的路。
 */
const cardSessions = new WeakMap()

/**
 * 记下这张卡片属于哪个会话。
 * @param card - 输入框卡片。
 * @param sessionId - 会话 id。
 */
function rememberCardSession(card, sessionId) {
  if (!card || typeof card !== 'object' || !sessionId) return
  try { cardSessions.set(card, String(sessionId)) } catch (_) { /* 非对象键，忽略 */ }
}

/**
 * 取回卡片对应的会话 id。
 * @param card - 输入框卡片。
 * @returns 会话 id；没记过时为空串。
 */
function cardSessionOf(card) {
  if (!card || typeof card !== 'object') return ''
  try { return cardSessions.get(card) || '' } catch (_) { return '' }
}

/**
 * 登记一次粘贴的原文。
 * @param sessionId - 会话 id。
 * @param text - 原文。
 */
function rememberPastedText(sessionId, text) {
  const key = String(sessionId || '')
  if (key === '' || typeof text !== 'string' || text === '') return
  const list = pastedTexts.get(key)
  if (list) list.push(text)
  else pastedTexts.set(key, [text])
}

/**
 * 按位置取回登记过的原文。
 * @param sessionId - 会话 id。
 * @param position - 胶囊在该卡片里的顺序（从 0 起）。
 * @returns 原文；没登记过时为空串。
 */
function pastedTextAt(sessionId, position) {
  const list = pastedTexts.get(String(sessionId || ''))
  if (!list) return ''
  const index = Number(position)
  if (!Number.isInteger(index) || index < 0) return ''
  return list[index] || ''
}

/**
 * 从事件目标找到它所属的输入框卡片。
 * @param target - 事件目标。
 * @returns 卡片元素，或 null。
 */
function composerCardOf(target) {
  const node = target && target.nodeType === 1 ? target : target && target.parentElement
  if (!node || typeof node.closest !== 'function') return null
  return node.closest(COMPOSER_SELECTOR)
}

/**
 * 从 React fiber 链上找最近的 `sessionId` prop。
 *
 * 这是标记组件完全没挂上时的**最后兜底**，不是主路径。宿主把 `sessionId` 作为
 * 输入条组件的普通 prop 往下传，DOM 节点的 fiber 链上一定有一层带着它；这里只读、
 * 不调用任何 React API，也不改宿主状态。属性/Fiber 都读不到时返回空串。
 *
 * @param node - 输入框卡片（或卡片内任意 DOM 节点）。
 * @returns 最近的 sessionId，或空串。
 */
function sessionIdFromFiber(node) {
  if (!node || typeof node !== 'object') return ''
  let fiber
  try {
    for (const key of Object.keys(node)) {
      if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) {
        fiber = node[key]
        break
      }
    }
  } catch (_) { return '' }
  // 深度上限防止异常 fiber 环把主线程挂住；输入条的 sessionId 通常在 3~8 层内。
  for (let depth = 0; fiber && depth < 40; depth += 1) {
    const props = fiber.memoizedProps || fiber.pendingProps
    if (props && typeof props.sessionId === 'string' && props.sessionId !== '') return props.sessionId
    fiber = fiber.return
  }
  return ''
}

/**
 * 还原一次被拦下的粘贴。
 *
 * 这是「不吞内容」的兜底：构造一个带 `text/plain` 的粘贴事件重新派发给编辑器，
 * 编辑器自己的粘贴处理器会当作正常粘贴处理。构造失败时退到 `insertText`。
 *
 * @param card - 输入框卡片。
 * @param text - 原始文本。
 * @returns 是否成功交给编辑器。
 */
function replayPaste(card, text) {
  if (!card || typeof text !== 'string') return false
  const editor = card.querySelector('[contenteditable="true"], textarea')
  if (!editor) return false
  try {
    const transfer = new DataTransfer()
    transfer.setData('text/plain', text)
    const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
    // 这个事件会再次经过我们自己的 document 捕获监听 —— 打标记，别拦自己还原的内容。
    event.__npieFoldReplay = true
    editor.dispatchEvent(event)
    if (event.defaultPrevented) return true
  } catch (_) { /* 构造不了就走下一条 */ }
  try {
    if (typeof editor.focus === 'function') editor.focus({ preventScroll: true })
    return document.execCommand('insertText', false, text)
  } catch (_) { return false }
}

/**
 * 请宿主把文本落盘。
 * @param sessionId - 会话 id（只用于文件名溯源，宿主不信任它做路径拼接）。
 * @param text - 原始文本。
 * @returns 绝对路径；失败时 null。
 */
async function storePaste(sessionId, text) {
  try {
    const response = await fetch(PASTE_API, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: String(sessionId || ''), text }),
    })
    if (!response.ok) return null
    const data = await response.json()
    if (!data || data.ok !== true || typeof data.path !== 'string' || data.path === '') return null
    return data.path
  } catch (_) { return null }
}

/**
 * 把磁盘路径作为 file 外观的 `@` 提及插进草稿（`storePaste` 失败兜底用）。
 *
 * @param input - 该会话的 `SessionInput` 门面。
 * @param path - 宿主半区返回的绝对路径。
 * @param label - 贴片显示名。
 * @returns 插入成功时为 true。
 */
function insertFileMention(input, path, label) {
  const mention = formatMention(path)
  if (mention === '' || !input || typeof input.addReferences !== 'function') return false
  try {
    return input.addReferences([{
      source: 'reference',
      ref: mention,
      label,
      appearance: 'file',
      clipboardText: mention,
    }]) === true
  } catch (_) { return false }
}

/**
 * 由会话 id 同时取到该会话的控制器与输入框门面（宿主公开接口）。
 *
 * 两条能力来自同一个会话作用域：控制器造附件草稿，门面把草稿 id 接进输入状态。
 * 分开取两次没必要，也更容易在中间态里拿到不匹配的一对。
 *
 * @param ctx - 插件上下文。
 * @param sessionId - 会话 id。
 * @returns `{ conversation, input }`，或 null。
 */
function resolveSessionFaces(ctx, sessionId) {
  try {
    const sessions = typeof ctx?.get === 'function' ? ctx.get('sessions') : ctx?.sessions
    if (!sessions || typeof sessions.scope !== 'function') return null
    const actx = sessions.scope(sessionId)
    if (!actx || typeof actx.get !== 'function') return null

    // 会话作用域里通常能取到控制器；个别版本只把 conversation 暴露在根作用域。
    // 两个来源都试，优先带 createDrafts 的那个，避免「输入门面在、附件方法不在」。
    const root = typeof ctx.get === 'function' ? ctx.get('conversation') : ctx.conversation
    const scoped = actx.get('conversation')
    const usable = (candidate) => candidate
      && candidate.input
      && typeof candidate.input.for === 'function'
    const conversation = [scoped, root].find((candidate) => usable(candidate)
      && typeof candidate.createDrafts === 'function')
      || [scoped, root].find(usable)
    if (!conversation) return null

    const input = conversation.input.for(actx)
    if (!input) return null
    return { conversation, input }
  } catch (_) { return null }
}

/**
 * 只取输入门面（`resolveSessionFaces` 的兼容写法）。
 * @param ctx - 插件上下文。
 * @param sessionId - 会话 id。
 * @returns `SessionInput`，或 null。
 */
function resolveSessionInput(ctx, sessionId) {
  const faces = resolveSessionFaces(ctx, sessionId)
  return faces ? faces.input : null
}

/**
 * 取宿主的 React。
 *
 * 三条来源，按宿主版本的可靠度排：
 *  1. 模块工厂的 `require('react')` —— dsh 0.3.0 起**只有这条可用**：rc.1 实测
 *     `window.React` 是 undefined，页面全局只剩 `__ModuleLoader__`，宿主改成
 *     让插件从模块工厂拿预映射的 React（同 profile 的 hub/reader 都是这么取）。
 *     旧外壳 `factory: () =>` 拿不到 require，源里又只读全局 ⇒ 标记组件恒 null，
 *     「长文本粘贴转文件」整块静默失效（折叠本身不受影响，所以没人报错）。
 *  2. 全局 `React`（0.2.x 的宿主挂过它）。
 *  3. `window.React`。
 *
 * 都没有就放弃接管（折叠不受影响）。
 *
 * @returns React 命名空间，或 null。
 */
function resolveReact() {
  try {
    /* eslint-disable-next-line no-undef -- 模块工厂形参；在其它加载路径下不存在 */
    if (typeof require === 'function') {
      /* eslint-disable-next-line no-undef */
      const viaModule = require('react')
      if (viaModule && typeof viaModule.createElement === 'function') return viaModule
    }
  } catch (_) { /* 没有 require，或宿主没预映射 react */ }
  try {
    if (typeof React !== 'undefined' && React && typeof React.createElement === 'function') return React
  } catch (_) { /* 未声明 */ }
  const onWindow = typeof window === 'undefined' ? undefined : window.React
  return onWindow && typeof onWindow.createElement === 'function' ? onWindow : null
}

/**
 * 一个卡片上挂着几个标记组件。
 *
 * 同一个组件可能同时注册到两个插槽（见 {@link MARKER_SLOT_FALLBACK}），一个卡片上就会
 * 有两个实例。任一个卸载都只会把自己的计数减掉 —— 计数归零才摘属性，否则「dock 先卸载、
 * overlay 还在」会把标记误删，后续粘贴就静默不接管了。
 */
const markerMounts = new WeakMap()

/**
 * 会话标记组件。
 *
 * 它回答两个问题：「这个输入框属于哪个会话」，以及「能不能直接在这个卡片上拦粘贴」。
 * 插槽在 session 作用域里，宿主自动把 `sessionId` 注入 props；组件把 id 写到最近的
 * 卡片属性上，同时（若调用方给了 `onSeat`）在卡片上挂一个捕获阶段监听。
 *
 * 为什么不能只写属性：文档级监听要靠属性反查会话，而属性可能因为标记组件晚挂载、
 * 宿主重渲染换节点、两个插槽实例互相清理而短暂缺失。卡片级监听把 `sessionId` 直接
 * 闭包进来，属性在不在都能工作；属性仍保留，供文档级监听兜底。
 *
 * 节点本身 `hidden`，不参与布局。
 *
 * @param onSeat - 可选：标记挂到卡片后调用，返回一个卸载函数。
 * @returns React 组件；宿主没有全局 React 时返回 null。
 */
function createSessionMarker(onSeat) {
  const React = resolveReact()
  if (!React || typeof React.useRef !== 'function' || typeof React.useEffect !== 'function') return null
  const ce = React.createElement
  return function SessionMarker(props) {
    const sessionId = props && props.sessionId
    const ref = React.useRef(null)
    React.useEffect(() => {
      const node = ref.current
      if (!node || !sessionId) return undefined
      const card = node.closest(COMPOSER_SELECTOR)
      if (!card) return undefined
      markerMounts.set(card, (markerMounts.get(card) || 0) + 1)
      card.setAttribute(SESSION_ATTR, String(sessionId))
      const detach = typeof onSeat === 'function' ? onSeat(card, String(sessionId)) : undefined
      return () => {
        if (typeof detach === 'function') {
          try { detach() } catch (_) { /* 节点已被宿主移除 */ }
        }
        const left = (markerMounts.get(card) || 1) - 1
        if (left > 0) {
          markerMounts.set(card, left)
          return
        }
        markerMounts.delete(card)
        if (card.getAttribute(SESSION_ATTR) === String(sessionId)) card.removeAttribute(SESSION_ATTR)
      }
    }, [sessionId])
    return ce('span', { ref, hidden: true, 'data-npie-fold-marker': '' })
  }
}

/**
 * 安装长文本粘贴接管。
 * @param ctx - 插件上下文。
 * @returns 清理函数。
 */
function installPasteIntake(ctx) {
  if (typeof document === 'undefined') return () => {}
  const seq = new Map()
  const zhNow = () => detectChineseUi(undefined, undefined, localeActive(ctx))

  /**
   * 真正的粘贴处理。文档级监听和卡片级监听都走这里，靠 `defaultPrevented`
   * 保证同一事件只处理一次。
   *
   * @param event - 粘贴事件。
   * @param card - 输入框卡片（可能由卡片监听直接给，也可能由事件目标反查）。
   * @param knownSessionId - 卡片监听闭包里的会话 id；没有时再读属性。
   */
  const handlePaste = (event, card, knownSessionId) => {
    if (event.defaultPrevented) return
    // 自己还原出去的粘贴（见 replayPaste），别再拦一次。
    if (event.__npieFoldReplay === true) return
    const data = event.clipboardData
    if (!data) return
    // 剪贴板里带文件时交给宿主自己的 intake（图片、拖入的文件都走那条路）。
    try {
      if (data.types && Array.prototype.indexOf.call(data.types, 'Files') >= 0) return
    } catch (_) { /* types 读不到就按纯文本处理 */ }
    let text = ''
    try { text = data.getData('text/plain') } catch (_) { return }
    if (!shouldStorePaste(text)) return
    if (!card) return

    const sessionId = knownSessionId || card.getAttribute(SESSION_ATTR) || sessionIdFromFiber(card)
    if (!sessionId) return
    // 顺手把「这张卡属于哪个会话」记在内存里：预览时属性可能已被标记组件摘掉，
    // 这份映射是最后一条不依赖 DOM 的路。
    rememberCardSession(card, sessionId)
    const faces = resolveSessionFaces(ctx, sessionId)
    if (!faces) return
    const { conversation, input } = faces
    const canQuote = typeof input.insertQuote === 'function'
    const canAttach = typeof conversation.createDrafts === 'function'
      && typeof input.addAttachments === 'function'
    const canMention = typeof input.addReferences === 'function'
    if (!canQuote && !canAttach && !canMention) return
    // 编辑器正忙（提交中、被 composer block 拦住）时不接管：那时插不进去。
    if (typeof input.canInsertReferences === 'function' && !input.canInsertReferences()) return

    // 到这里才敢拦：至少一条插草稿的路已经确认存在。
    event.preventDefault()
    event.stopPropagation()

    const index = (seq.get(sessionId) || 0) + 1
    const zh = zhNow()
    const label = pasteLabel(index, text, zh)
    const release = () => { replayPaste(card, text) }
    const done = () => { seq.set(sessionId, index) }

    // 首选：引用胶囊。正文随消息发出去，输入框里只占一枚贴片。
    if (canQuote && insertQuoteChip(input, text, index, zh)) {
      rememberPastedText(sessionId, text)
      done()
      return
    }

    // 次选：真正的附件 chip（与宿主拖放文件同一条链路）。
    if (canAttach && attachPastedText(conversation, input, sessionId, text, index, zh)) {
      done()
      return
    }

    // 兜底：控制器太老或草稿拒收附件时，落盘后插 `@path` 文件引用。
    if (!canMention) { release(); return }
    storePaste(sessionId, text).then((path) => {
      if (!path) { release(); return }
      if (!insertFileMention(input, path, label)) { release(); return }
      done()
    }, release)
  }

  const onPaste = (event) => {
    if (event.defaultPrevented || event.__npieFoldReplay === true) return
    const card = composerCardOf(event.target)
    if (!card) return
    handlePaste(event, card, card.getAttribute(SESSION_ATTR))
  }

  document.addEventListener('paste', onPaste, true)

  // 卡片级监听：sessionId 由插槽 props 闭包进来，不依赖属性是否还在。
  const seatListeners = new Map()
  const attachSeat = (card, sessionId) => {
    const listener = (event) => { handlePaste(event, card, sessionId) }
    const listeners = seatListeners.get(card) || new Set()
    listeners.add(listener)
    seatListeners.set(card, listeners)
    card.addEventListener('paste', listener, true)
    return () => {
      card.removeEventListener('paste', listener, true)
      const current = seatListeners.get(card)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) seatListeners.delete(card)
    }
  }

  const disposers = []
  let marker = null
  let retries = 0
  let timer = 0
  let disposed = false

  /**
   * 注册标记组件。宿主服务和 React 可能比插件晚一拍就绪，失败时短暂重试，
   * 而不是一次失败就永久放弃 —— 这是「粘贴偶发不生效」最隐蔽的来源。
   */
  const registerMarkers = () => {
    if (disposed) return
    if (!marker) marker = createSessionMarker(attachSeat)
    if (!marker || !ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') {
      if (retries >= 20) {
        console.warn('[dsh-npie-fold] 没有可用的插槽或 React：长文本粘贴不会转文件（折叠不受影响）')
        return
      }
      retries += 1
      timer = window.setTimeout(registerMarkers, 250)
      return
    }
    let registered = 0
    for (const slot of [MARKER_SLOT, MARKER_SLOT_FALLBACK]) {
      try {
        const dispose = ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot,
          id: `${PKG}-session-marker-${slot}`,
          order: 9000,
        }, marker))
        if (typeof dispose === 'function') disposers.push(dispose)
        registered += 1
      } catch (_) { /* 该版本没有这个插槽就跳过，另一个插槽仍可能生效 */ }
    }
    if (registered === 0 && retries < 20) {
      retries += 1
      timer = window.setTimeout(registerMarkers, 250)
    } else if (registered === 0) {
      console.warn('[dsh-npie-fold] 两个标记插槽都注册失败：长文本粘贴不会转文件（折叠不受影响）')
    }
  }
  registerMarkers()

  return () => {
    disposed = true
    if (timer) window.clearTimeout(timer)
    document.removeEventListener('paste', onPaste, true)
    for (const [card, listeners] of seatListeners) {
      for (const listener of listeners) card.removeEventListener('paste', listener, true)
    }
    seatListeners.clear()
    for (const dispose of disposers) {
      try { dispose() } catch (_) { /* 已随插件树销毁 */ }
    }
    document.querySelectorAll(`[${SESSION_ATTR}]`).forEach((node) => node.removeAttribute(SESSION_ATTR))
  }
}

/**
 * 读一个会话当前的草稿投影。
 *
 * 这是预览卡的正文来源：引用块的原文就在投影里（`> ` 前缀可以反解），所以不需要
 * 额外持久化 —— App 重启后草稿恢复，胶囊照样能点开。
 *
 * @param ctx - 插件上下文。
 * @param sessionId - 会话 id。
 * @returns `{ input, draft }`；读不到时为 null。
 */
function readDraftOf(ctx, sessionId) {
  if (!sessionId) return null
  const input = resolveSessionInput(ctx, sessionId)
  if (!input) return null
  let draft = ''
  try {
    const store = input.state
    const snapshot = store && typeof store.getSnapshot === 'function' ? store.getSnapshot() : null
    if (snapshot && typeof snapshot.draft === 'string') draft = snapshot.draft
  } catch (_) { /* 状态读不到就先当作空草稿，下面的兜底 Map 还能救一次 */ }
  return { input, draft }
}

/**
 * 安装「看胶囊全文」浮层。
 *
 * 宿主自带的 `QuotePreview` 悬停时只弹一个小气泡，里面是 `summary` 的 `title` /
 * `detail` / `body` —— 装不下几千字，也滚不动。这里在胶囊上补一层**悬停预览**：
 * 鼠标停住就浮出全文卡（可滚动、可选中），点一下则把卡钉住，方便点「展开到输入框编辑」。
 *
 * 四条纪律：
 *   1. **不改宿主 DOM 结构**。浮层挂在 `document.body` 上，不塞进 React 的子树；
 *      宿主下一次重渲染也不会把它连根拔掉。
 *   2. **不抢宿主的默认动作**。胶囊的删除按钮（`button`）直接放行；点击也不
 *      `preventDefault`，光标该落哪还落哪。
 *   3. **读不到原文就不弹**。回退给宿主的悬停气泡，不给用户看半张空卡 ——
 *      所以「压制宿主气泡」必须能在 open 失败时撤回。
 *   4. **悬停不等于钉住**。悬停层随鼠标离开收起；点击打开的层要等点别处 / Esc 才收。
 *
 * @param ctx - 插件上下文。
 * @returns 清理函数。
 */
function installQuotePreview(ctx) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
  const zhNow = () => detectChineseUi(undefined, undefined, localeActive(ctx))

  let layer = null
  let anchorCard = null
  let current = null
  let activeChip = null
  let hoverChip = null
  let pinned = false
  let openTimer = 0
  let closeTimer = 0
  let frame = 0

  /** 压制宿主那层悬停小气泡：我们的浮层看得见全部内容，两层叠着反而挡住文字。 */
  const suppressHover = () => {
    try { document.body.classList.add(HOVER_SUPPRESS_CLASS) } catch (_) { /* 无 body */ }
  }

  /** 撤掉压制标记：我们自己看不到内容时，得把原生气泡还给用户。 */
  const releaseHover = () => {
    try { document.body.classList.remove(HOVER_SUPPRESS_CLASS) } catch (_) { /* 无 body */ }
  }

  const clearTimers = () => {
    if (openTimer) { clearTimeout(openTimer); openTimer = 0 }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0 }
  }

  /** 只摘掉浮层节点，保留 pinned / hoverChip 等交互状态（重建时要接着用）。 */
  const dropLayer = () => {
    if (layer && layer.parentNode) layer.parentNode.removeChild(layer)
    layer = null
    current = null
  }

  const close = () => {
    clearTimers()
    dropLayer()
    anchorCard = null
    activeChip = null
    hoverChip = null
    pinned = false
    releaseHover()
  }

  /** 鼠标离开后延迟收起；期间移进浮层会被取消。钉住的层不因移开而收。 */
  const scheduleClose = () => {
    // 浮层还没弹、鼠标就走了：撤掉 pending 与压制，别让宿主气泡一直被按着。
    if (openTimer) {
      clearTimeout(openTimer)
      openTimer = 0
      hoverChip = null
      if (!layer) releaseHover()
      return
    }
    if (pinned || closeTimer) return
    closeTimer = setTimeout(() => { closeTimer = 0; close() }, HOVER_CLOSE_DELAY)
  }

  /**
   * 把浮层摆到胶囊正上方，并保证不越出视口。
   *
   * `bottom` 而不是 `top`：输入框永远贴着视口底部，用 bottom 锚定，窗口缩放、消息流
   * 滚动都不会让它跑偏（top 要跟着重算整条链路）。
   *
   * 水平方向**贴着胶囊的左边缘**，不是在整个输入框里居中 —— 卡小之后居中最容易
   * 和胶囊「断开」，看着像两张无关的东西。
   *
   * @param card - 输入框卡片（胶囊量不到尺寸时的退路）。
   * @param chip - 胶囊元素。
   */
  const place = (card, chip) => {
    if (!layer) return
    const viewportW = window.innerWidth || 1200
    const viewportH = window.innerHeight || 900
    // 窄窗口（或分屏）时按视口收，但保底 260px，再窄就换行读还不如让浏览器横向挤。
    const width = Math.max(260, Math.min(viewportW - 24, PREVIEW_WIDTH))
    let rect = null
    try {
      if (chip && typeof chip.getBoundingClientRect === 'function') rect = chip.getBoundingClientRect()
    } catch (_) { rect = null }
    if (!rect || rect.width <= 0) {
      try {
        rect = card && typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null
      } catch (_) { rect = null }
    }
    const maxLeft = Math.max(12, viewportW - width - 12)
    const left = rect ? Math.min(Math.max(12, rect.left), maxLeft) : Math.round((viewportW - width) / 2)
    const bottom = rect ? Math.max(12, viewportH - rect.top + 8) : 96
    layer.style.width = `${Math.round(width)}px`
    layer.style.left = `${Math.round(left)}px`
    layer.style.bottom = `${Math.round(bottom)}px`
  }

  /**
   * 造浮层内容。
   * @param card - 输入框卡片。
   * @param payload - `{ text, input, draft, zh, chip }`。
   */
  const render = (card, payload) => {
    const { text, input, draft, zh, chip } = payload
    const chars = text.length
    const lines = countLines(text)
    // 只摘节点，不重置交互状态：悬停/钉住由调用方维持。
    dropLayer()

    const root = document.createElement('div')
    root.className = PREVIEW_CLASS
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', zh ? '粘贴内容预览' : 'Pasted text preview')

    const head = document.createElement('div')
    head.className = 'npie-paste-preview-head'
    const title = document.createElement('span')
    title.className = 'npie-paste-preview-title'
    title.textContent = zh ? '粘贴的长文本' : 'Pasted text'
    const meta = document.createElement('span')
    meta.className = 'npie-paste-preview-meta'
    meta.textContent = zh ? `共 ${chars} 字 · ${lines} 行` : `${chars} chars · ${lines} lines`
    const closeButton = document.createElement('button')
    closeButton.type = 'button'
    closeButton.className = 'npie-paste-preview-close'
    closeButton.setAttribute('aria-label', zh ? '关闭' : 'Close')
    closeButton.textContent = '×'

    const body = document.createElement('pre')
    body.className = 'npie-paste-preview-body'
    // textContent 而不是 innerHTML：粘贴来的内容可能含标签，绝不能当 HTML 解析。
    body.textContent = text

    const foot = document.createElement('div')
    foot.className = 'npie-paste-preview-foot'
    const hint = document.createElement('span')
    hint.className = 'npie-paste-preview-hint'
    const expand = document.createElement('button')
    expand.type = 'button'
    expand.className = 'npie-paste-preview-expand'
    expand.textContent = zh ? '展开到输入框编辑' : 'Expand to edit'

    const canExpand = expandableQuoteBlock(draft) === 0
      && !!input && typeof input.setDraft === 'function'
    expand.disabled = !canExpand
    hint.textContent = canExpand
      ? (zh ? '展开后胶囊变回纯文本，可直接改' : 'The chip becomes plain editable text')
      : (zh ? '输入框里还有别的内容，清空后再展开' : 'Clear the other composer content first')

    head.append(title, meta, closeButton)
    foot.append(hint, expand)
    root.append(head, body, foot)
    document.body.appendChild(root)

    layer = root
    anchorCard = card
    current = { text, input }

    // 鼠标移进浮层：取消「离开胶囊就收」的定时器，这样用户能在里面滚动、选中、复制。
    root.addEventListener('pointerenter', () => {
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0 }
    })
    root.addEventListener('pointerleave', () => { scheduleClose() })

    closeButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      close()
    })
    // 浮层内部的点击不需要额外 stopPropagation：document 捕获阶段已经用
    // `layer.contains(target)` 放过它们，宿主自己的监听照常收到（否则会抢走失焦逻辑）。
    expand.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (expand.disabled || !current) return
      try {
        current.input.setDraft(current.text)
      } catch (_) { /* 编辑器已释放，浮层关掉即可，草稿一个字没动 */ }
      close()
    })

    place(card, chip)
  }

  /**
   * 打开某枚胶囊的预览。
   * @param card - 输入框卡片。
   * @param chip - 胶囊元素。
   * @returns 是否真的弹出了浮层。
   */
  const open = (card, chip) => {
    // 四层候选：卡片属性（标记组件写的）→ 卡片 fiber → 胶囊 fiber（更靠近输入条）
    // → 粘贴时记下的映射（属性被摘掉也不怕）。任一层能拿到就不至于「点了没反应」。
    const sessionId = card.getAttribute(SESSION_ATTR)
      || sessionIdFromFiber(card)
      || sessionIdFromFiber(chip)
      || cardSessionOf(card)
    const faces = sessionId ? readDraftOf(ctx, sessionId) : null
    const input = faces ? faces.input : null
    const draft = faces ? faces.draft : ''
    const chips = Array.prototype.slice.call(card.querySelectorAll(QUOTE_SELECTOR))
    const position = chips.indexOf(chip)
    // 投影是权威来源（App 重启后草稿恢复，照样能点开）；内存数组按位置兜底
    // 「投影被宿主改写 / 同一块引用里被补了字」的情况。
    const blocks = parseQuoteBlocks(draft)
    let text = position >= 0 ? blocks[position] || '' : ''
    if (text === '') text = position >= 0 ? pastedTextAt(sessionId, position) : ''
    if (text === '') return false
    activeChip = chip
    render(card, { text, input, draft, zh: zhNow(), chip })
    return true
  }

  const onClick = (event) => {
    const target = event.target
    if (!target || target.nodeType !== 1) return
    if (layer && layer.contains(target)) return
    const chip = typeof target.closest === 'function' ? target.closest(QUOTE_SELECTOR) : null
    if (!chip) {
      if (layer) close()
      return
    }
    // 胶囊自己的删除按钮：交给宿主，顺便收起浮层。
    if (typeof target.closest === 'function' && target.closest('button')) {
      close()
      return
    }
    const card = chip.closest(COMPOSER_SELECTOR)
    if (!card) return
    // 已经开着同一张卡：只需钉住，不必重建（重建会让内容闪一下）。
    if (layer && activeChip === chip) {
      pinned = true
      hoverChip = chip
      return
    }
    clearTimers()
    suppressHover()
    try {
      if (open(card, chip)) {
        pinned = true
        hoverChip = chip
      } else close()
    } catch (_) { close() }
  }

  /**
   * 悬停进胶囊：延迟一点再弹（扫过一行不该弹），并从这一刻起压制宿主的小气泡 ——
   * 宿主那层是 `openDelayMs: 0`，不提前压制会先闪一下再被我们的大卡盖住。
   */
  const onPointerOver = (event) => {
    const target = event.target
    if (!target || target.nodeType !== 1) return
    if (layer && layer.contains(target)) {
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0 }
      return
    }
    const chip = typeof target.closest === 'function' ? target.closest(QUOTE_SELECTOR) : null
    if (!chip) return
    if (typeof target.closest === 'function' && target.closest('button')) return
    const card = chip.closest(COMPOSER_SELECTOR)
    if (!card) return
    if (pinned && layer) {
      // 钉住的卡上再悬停同一个胶囊：什么也不做；悬停到别的胶囊：让位给新的。
      if (activeChip === chip) return
      pinned = false
    }
    if (hoverChip === chip && (layer || openTimer)) {
      // 回到同一枚胶囊上：之前排的「离开就收」必须撤回，否则移开又移回来还是会被收掉。
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0 }
      return
    }
    hoverChip = chip
    clearTimers()
    suppressHover()
    openTimer = setTimeout(() => {
      openTimer = 0
      try {
        if (!open(card, chip)) releaseHover()
      } catch (_) { releaseHover() }
    }, HOVER_OPEN_DELAY)
  }

  const onPointerOut = (event) => {
    const target = event.target
    if (!target || target.nodeType !== 1) return
    if (layer && layer.contains(target)) return
    const chip = typeof target.closest === 'function' ? target.closest(QUOTE_SELECTOR) : null
    if (!chip || chip !== hoverChip) return
    const related = event.relatedTarget
    // 直接移进浮层：由浮层自己的 pointerenter 接管，这里不要排关闭。
    if (related && related.nodeType === 1 && layer && layer.contains(related)) return
    scheduleClose()
  }

  const onKeyDown = (event) => {
    if (!layer) return
    if (event.key === 'Escape' || event.key === 'Enter') {
      // Esc 只收浮层；Enter 是发送，草稿马上清空，浮层没有意义了。
      if (event.key === 'Escape') {
        event.stopPropagation()
        event.preventDefault()
      }
      close()
    }
  }

  /** 视口变化后重新贴住胶囊；`scroll` 用 capture 抓任意滚动容器（消息流、草稿栏）。 */
  const onViewportChange = () => {
    if (!layer || !anchorCard || frame) return
    const schedule = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (fn) => setTimeout(fn, 16)
    frame = schedule(() => {
      frame = 0
      if (layer && anchorCard) place(anchorCard, activeChip || hoverChip)
    })
  }

  document.addEventListener('click', onClick, true)
  document.addEventListener('pointerover', onPointerOver, true)
  document.addEventListener('pointerout', onPointerOut, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)

  return () => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('pointerover', onPointerOver, true)
    document.removeEventListener('pointerout', onPointerOut, true)
    document.removeEventListener('keydown', onKeyDown, true)
    document.removeEventListener('scroll', onViewportChange, true)
    window.removeEventListener('resize', onViewportChange)
    close()
  }
}

/** 样式表。只用宿主已有的 CSS 变量，深浅主题与壁纸都跟随。 */
const CSS = `
[data-message-bubble][data-npie-fold] {
  /* max-height 作用于内容盒（宿主气泡是 content-box + 12px 上下内边距），
     所以折叠后的实际高度 = 这个值 + 内边距。不要去改 box-sizing —— 那会连带
     改变宿主气泡的宽度计算，换行位置跟着变，等于动了别人的布局。 */
  max-height: var(--npie-fold-height, 280px);
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 48px), rgba(0,0,0,0.28));
  mask-image: linear-gradient(to bottom, #000 calc(100% - 48px), rgba(0,0,0,0.28));
}
[data-message-bubble][data-npie-fold][data-npie-open] {
  max-height: none;
  overflow: visible;
  -webkit-mask-image: none;
  mask-image: none;
}
.${TOGGLE_CLASS} {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  padding: 3px 9px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12));
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.72));
  color: var(--dsw-alias-label-secondary, rgba(0,0,0,0.6));
  font-size: 12px;
  line-height: 18px;
  font-family: inherit;
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease, border-color 120ms ease;
}
.${TOGGLE_CLASS}:hover {
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.86));
  background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.06));
}
.${TOGGLE_CLASS}:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #2eaE6e);
  outline-offset: 1px;
}
.${TOGGLE_CLASS} .npie-fold-caret {
  font-size: 10px;
  opacity: .7;
  transition: transform 120ms ease;
}
/* caret 在按钮里，按钮是气泡的兄弟节点 —— 用按钮自己的 aria-expanded 判断，
   写成 [data-npie-open] .npie-fold-caret 永远匹配不到。 */
.${TOGGLE_CLASS}[aria-expanded="true"] .npie-fold-caret {
  transform: rotate(180deg);
}

/* ── 粘贴内容预览浮层 ───────────────────────────────────────────────────
   挂在 body 上、fixed 定位：宿主重渲染不会把它带走，也不参与输入框的布局。
   颜色全部走宿主的变量，缺变量时退回半透明中性色，深浅主题与壁纸都跟得上。 */
/* 浮层开着时压住宿主原生的引用悬停气泡：它只有 title/detail/前十几个字，
   和我们这张能滚动的全文卡叠在一起只会挡住文字。
   宿主的气泡是「div 卡片外壳 > span[data-quote-popover]」，只藏内容会留下一个空壳，
   所以连直接父级一起藏（:has() 不被支持时这条整条失效，上一行仍然兜住内容）。 */
body.${HOVER_SUPPRESS_CLASS} [data-quote-popover] {
  display: none !important;
}
body.${HOVER_SUPPRESS_CLASS} div:has(> [data-quote-popover]) {
  display: none !important;
}
/* ── 长文本胶囊：从宿主默认的「一行蓝字」改成灰底圆角贴片 ────────────────
   锚点只用宿主 primitives 写在 DOM 上的语义属性：
   [data-composer-quote]（Lexical 节点）、[data-quote-preview]（胶囊外壳）、
   [data-quote-preview-text]（摘要文本）。不碰宿主打包出来的哈希类名 ——
   宿主重新构建换了哈希，样式也不会失联（此处刻意不写出那个哈希前缀）。

   宿主默认是 color: business-primary + 透明底 + 16px 引号图标，看起来就是一段
   还没发出去的超链接；改成灰底圆角 + 主色文字 + 实心小图标，才像一枚贴片。 */
[data-composer-quote] {
  cursor: pointer;
  margin: 0 1px;
  vertical-align: middle;
}
[data-composer-quote] [data-quote-preview] {
  box-sizing: border-box;
  gap: 6px;
  padding: 2px 9px 2px 2px;
  border-radius: 7px;
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.05));
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.86));
}
[data-composer-quote] [data-quote-preview]:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.09));
}
/* 文本回主色：宿主把整枚胶囊刷成了链接蓝，贴片不该像超链接。 */
[data-composer-quote] [data-quote-preview-text] {
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.86));
  font-size: 13px;
}
/* 图标：宿主的字形是 currentColor，垫一块实心圆角方块就成了「文件贴片」的图标；
   悬停时宿主自己会把引号换成 ×，删除入口原样保留。 */
[data-composer-quote] [data-quote-preview] > button,
[data-composer-quote] [data-quote-preview] > span[aria-hidden="true"] {
  box-sizing: border-box;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: #0f9a9a;
  color: #fff;
}
[data-composer-quote] [data-quote-preview] > button > svg,
[data-composer-quote] [data-quote-preview] > span[aria-hidden="true"] > svg {
  width: 11px;
  height: 11px;
}
.${PREVIEW_CLASS} {
  position: fixed;
  z-index: 80;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  /* 「看一眼贴了什么」的卡，不是第二个编辑器：44vh / 320px 封顶，剩下的靠滚动。 */
  max-height: min(44vh, 320px);
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12));
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, #fff);
  box-shadow: 0 8px 24px rgba(0,0,0,0.14);
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.88));
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  overflow: hidden;
}
.${PREVIEW_CLASS}-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.08));
}
.${PREVIEW_CLASS}-title {
  font-weight: 600;
}
.${PREVIEW_CLASS}-meta {
  flex: 1;
  color: var(--dsw-alias-label-secondary, rgba(0,0,0,0.55));
  font-size: 12px;
}
.${PREVIEW_CLASS}-close {
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, rgba(0,0,0,0.55));
  font: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.${PREVIEW_CLASS}-close:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.06));
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.88));
}
.${PREVIEW_CLASS}-body {
  flex: 1 1 auto;
  min-height: 56px;
  margin: 0;
  padding: 8px 12px;
  overflow: auto;
  /* 滚到尽头不要把窗口/消息流一起带滚 —— 否则悬停层会跟着跑掉。 */
  overscroll-behavior: contain;
  scrollbar-width: thin;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
  font-size: 12px;
  line-height: 1.55;
  /* pre 默认不继承，这里显式跟随主题色 */
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.88));
  background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.02));
  user-select: text;
}
.${PREVIEW_CLASS}-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 6px 8px 6px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.08));
}
.${PREVIEW_CLASS}-hint {
  flex: 1;
  min-width: 0;
  color: var(--dsw-alias-label-secondary, rgba(0,0,0,0.55));
  font-size: 12px;
}
.${PREVIEW_CLASS}-expand {
  flex: none;
  padding: 5px 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12));
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.72));
  color: var(--dsw-alias-label-primary, rgba(0,0,0,0.86));
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.${PREVIEW_CLASS}-expand:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.06));
}
.${PREVIEW_CLASS}-expand:disabled {
  opacity: .45;
  cursor: default;
}
`;

/**
 * 浏览器半区入口。
 * @param ctx - 宿主插件上下文（只用 `ctx.effect` 做清理）。
 * @returns 无。
 */
function apply(ctx) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return

  // 语言必须在渲染 / 点击 / 粘贴发生时现读：宿主 locale 服务可能比插件晚就绪，
  // 在 apply 时算一次会把英文（或中文）永久钉死在按钮上。
  const zhNow = () => detectChineseUi(undefined, undefined, localeActive(ctx))

  const openMemory = createOpenMemory()

  const disposeStyle = () => {
    const style = document.createElement('style')
    style.setAttribute('data-plugin', PKG)
    style.textContent = CSS
    document.head.appendChild(style)
    return () => style.remove()
  }

  const disposeObserver = () => {
    const viewportHeight = () => window.innerHeight || 900

    /**
     * 移除折叠态，量出真实高度。
     * 必须先摘属性再读 scrollHeight：带着 max-height 量到的永远是上限本身。
     * @param el - 气泡元素。
     * @returns 未折叠时的高度（px）。
     */
    const measure = (el) => {
      const hadFold = el.hasAttribute(FOLD_ATTR)
      if (hadFold) el.removeAttribute(FOLD_ATTR)
      const height = el.scrollHeight
      if (hadFold) el.setAttribute(FOLD_ATTR, '')
      return height
    }

    /**
     * 给一个气泡补按钮（已存在则跳过）。
     * @param el - 气泡元素。
     * @param chars - 文本长度。
     * @returns 按钮元素。
     */
    const ensureToggle = (el, chars) => {
      const row = el.parentElement
      if (!row) return null
      const existing = row.querySelector(`:scope > [${TOGGLE_ATTR}]`)
      if (existing) return existing
      const button = document.createElement('button')
      button.type = 'button'
      button.className = TOGGLE_CLASS
      button.setAttribute(TOGGLE_ATTR, '')
      button.setAttribute('aria-expanded', 'false')
      const caret = document.createElement('span')
      caret.className = 'npie-fold-caret'
      caret.textContent = '▾'
      button.append(document.createTextNode(toggleLabel(false, chars, zhNow())), caret)
      row.append(button)
      return button
    }

    /**
     * 同步按钮状态与文案。已有按钮也要走这里：语言切换、字数变化、
     * 展开态变化都不能靠「按钮已存在」就跳过。
     * @param button - 按钮元素。
     * @param open - 当前是否展开。
     * @param chars - 字符数。
     */
    const syncToggle = (button, open, chars) => {
      if (!button) return
      button.setAttribute('aria-expanded', String(open))
      if (button.firstChild) button.firstChild.nodeValue = toggleLabel(open, chars, zhNow())
    }

    /**
     * 处理单个气泡：测量、贴属性、补按钮、还原展开态。
     * @param el - 气泡元素。
     * @returns 无。
     */
    const scanOne = (el) => {
      const fingerprint = bubbleFingerprint(el)
      if (el.getAttribute('data-npie-seen') === fingerprint) {
        // 文本没变也要同步按钮：重渲染可能把它挤掉，语言也可能已经切换。
        if (el.hasAttribute(FOLD_ATTR)) {
          const button = ensureToggle(el, el.textContent.length)
          syncToggle(button, el.hasAttribute(OPEN_ATTR), el.textContent.length)
        }
        return
      }
      el.setAttribute('data-npie-seen', fingerprint)

      const chars = (el.textContent || '').length
      const height = measure(el)
      if (!shouldFold(chars, height, viewportHeight())) {
        el.removeAttribute(FOLD_ATTR)
        el.removeAttribute(OPEN_ATTR)
        const row = el.parentElement
        const stale = row && row.querySelector(`:scope > [${TOGGLE_ATTR}]`)
        if (stale) stale.remove()
        return
      }

      el.style.setProperty('--npie-fold-height', `${foldLimit(viewportHeight())}px`)
      el.setAttribute(FOLD_ATTR, '')
      const open = openMemory.has(fingerprint)
      el.toggleAttribute(OPEN_ATTR, open)
      syncToggle(ensureToggle(el, chars), open, chars)
    }

    /**
     * 全量扫描当前对话流。
     * @param root - 扫描起点。
     * @returns 本次处理的气泡数。
     */
    const scan = (root) => {
      const scope = root && root.querySelectorAll ? root : document
      const bubbles = scope.querySelectorAll(BUBBLE_SELECTOR)
      bubbles.forEach(scanOne)
      if (scope.matches && scope.matches(BUBBLE_SELECTOR)) scanOne(scope)
      return bubbles.length
    }

    /** 点击委托：按钮自己切换状态，不碰宿主任何事件。 */
    const onClick = (event) => {
      const target = event.target
      const button = target && target.closest ? target.closest(`[${TOGGLE_ATTR}]`) : null
      if (!button) return
      const el = button.previousElementSibling
      if (!el || !el.matches || !el.matches(BUBBLE_SELECTOR)) return
      event.preventDefault()
      event.stopPropagation()
      const open = !el.hasAttribute(OPEN_ATTR)
      el.toggleAttribute(OPEN_ATTR, open)
      const fingerprint = bubbleFingerprint(el)
      if (open) openMemory.add(fingerprint)
      else openMemory.delete(fingerprint)
      syncToggle(button, open, (el.textContent || '').length)
    }

    document.addEventListener('click', onClick, true)

    let timer = 0
    let pending = null
    const schedule = (root) => {
      pending = root || pending || document
      if (timer) return
      timer = window.setTimeout(() => {
        timer = 0
        const scope = pending
        pending = null
        try { scan(scope) } catch (_) { /* 单次扫描失败不应当打断整个对话流 */ }
      }, 80)
    }

    let disposeLocale
    try {
      const locale = typeof ctx?.get === 'function' ? ctx.get('locale') : ctx?.locale
      if (locale && typeof locale.subscribe === 'function') {
        disposeLocale = locale.subscribe(() => schedule(document))
      }
    } catch (_) { /* 没有 locale 服务就只靠 html lang / navigator 降级 */ }

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue
          if (node.matches?.(BUBBLE_SELECTOR)) { schedule(node); return }
          if (node.querySelector?.(BUBBLE_SELECTOR)) { schedule(node); return }
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    schedule(document)

    const onResize = () => schedule(document)
    window.addEventListener('resize', onResize)

    return () => {
      observer.disconnect()
      if (typeof disposeLocale === 'function') {
        try { disposeLocale() } catch (_) { /* 语言服务已随插件树销毁 */ }
      }
      window.removeEventListener('resize', onResize)
      document.removeEventListener('click', onClick, true)
      if (timer) window.clearTimeout(timer)
      document.querySelectorAll(`[${TOGGLE_ATTR}]`).forEach((node) => node.remove())
      document.querySelectorAll(`${BUBBLE_SELECTOR}[${FOLD_ATTR}], ${BUBBLE_SELECTOR}[${OPEN_ATTR}]`)
        .forEach((node) => {
          node.removeAttribute(FOLD_ATTR)
          node.removeAttribute(OPEN_ATTR)
          node.removeAttribute('data-npie-seen')
          node.style.removeProperty('--npie-fold-height')
        })
    }
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(disposeStyle, 'dsh-npie-fold: styles')
    ctx.effect(disposeObserver, 'dsh-npie-fold: observer')
    ctx.effect(() => installPasteIntake(ctx), 'dsh-npie-fold: paste intake')
    ctx.effect(() => installQuotePreview(ctx), 'dsh-npie-fold: quote preview')
  } else {
    disposeStyle()
    disposeObserver()
    installPasteIntake(ctx)
    installQuotePreview(ctx)
  }
}

/** 供宿主半区与判据读取的版本标记，改行为时一并改它。 */
const FOLD_BEHAVIOR_VERSION = 5

    Object.assign(exports, { PKG, FOLD_MIN_CHARS, FOLD_MAX_HEIGHT, FOLD_VIEWPORT_RATIO, FOLD_MIN_HEIGHT, FOLD_TOLERANCE, BUBBLE_SELECTOR, FOLD_ATTR, OPEN_ATTR, TOGGLE_ATTR, TOGGLE_CLASS, inject, foldLimit, shouldFold, formatChars, toggleLabel, bubbleFingerprint, createOpenMemory, isChineseLang, localeActive, detectChineseUi, PASTE_MIN_CHARS, PASTE_MIN_LINES, PASTE_API, SESSION_ATTR, COMPOSER_SELECTOR, MARKER_SLOT, MARKER_SLOT_FALLBACK, countLines, shouldStorePaste, formatMention, pasteChipName, createPastedFile, attachPastedText, pasteLabel, QUOTE_SELECTOR, QUOTE_BODY_MAX, PREVIEW_CLASS, PREVIEW_WIDTH, HOVER_SUPPRESS_CLASS, HOVER_OPEN_DELAY, HOVER_CLOSE_DELAY, flattenText, quoteBody, pasteQuoteSummary, insertQuoteChip, parseQuoteBlocks, expandableQuoteBlock, rememberCardSession, cardSessionOf, rememberPastedText, pastedTextAt, composerCardOf, sessionIdFromFiber, replayPaste, storePaste, insertFileMention, resolveSessionFaces, resolveSessionInput, resolveReact, createSessionMarker, installPasteIntake, readDraftOf, installQuotePreview, CSS, apply, FOLD_BEHAVIOR_VERSION });

    return module.exports;
  }
});
