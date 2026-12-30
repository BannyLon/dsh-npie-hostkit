/**
 * dsh-npie-search — 浏览器半区（由 build.mjs 生成，不要手改）。
 * source-sha1: 17b70a59db8fb8f5fcee3ee9d9f6cb3674ce494d
 *
 * 改行为请改 src/*.js，然后 node build.mjs。
 */
window.__ModuleLoader__.load({
  id: "dsh-npie-search",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

/**
 * dsh-npie-search —— 纯函数核心。
 *
 * 这一层只做「数据进、结果出」，一行 DOM 都不碰，所以能在 node 里直接跑判据。
 * 真正去搜、去渲染、去抢快捷键的是 client.js。
 *
 * 为什么单独拆出来：搜索这件事最容易出的错不是「画错了」，是「算错了」——
 * 排序错了、去重漏了、归档的混进来了、键盘选中项跳到列表外面去了。
 * 这些全都能在纯函数上验，而验证成本比在真机里点一百次低一个数量级。
 */

/** 分类标签。顺序即 Tab 键的切换顺序。 */
const TABS = ['all', 'sessions', 'workspaces', 'archived']

/** 空查询时展示的最近会话条数。 */
const RECENT_LIMIT = 10

/** 每个分组默认最多显示几条（超出显示「查看全部」）。 */
const GROUP_LIMIT = 8

/** 命中片段在结果行里最多保留的字符数。太长会把整行撑爆。 */
const SNIPPET_MAX_CHARS = 120

/** 未归入任何工作区的会话共用这个分组键。 */
const UNGROUPED_KEY = '__ungrouped__'

/**
 * 时间过滤档位。值是可保留的天数；`any` 表示不过滤。
 *
 * 为什么按「距今天数」而不是自然日边界：搜索面板要回答的是「最近一周的会话」，
 * 用滚动窗口比「本周从周一开始」更符合直觉，也让判据不依赖时区。
 */
const TIME_RANGES = Object.freeze({
  any: 0,
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
  year: 365,
})

/** 时间过滤档位的中文/英文文案。 */
function timeRangeLabels(zh) {
  return zh
    ? { any: '全部时间', today: '今天', week: '7 天', month: '30 天', quarter: '90 天', year: '1 年' }
    : { any: 'Any time', today: 'Today', week: '7 days', month: '30 days', quarter: '90 days', year: '1 year' }
}

/**
 * 判断一条会话是否落在时间范围内。
 * @param {number} updatedAt - 会话最近活动时间。
 * @param {string} range - TIME_RANGES 的键。
 * @param {number} now - 当前时间戳（注入便于判据固定时间）。
 * @returns {boolean} 是否保留。
 */
function inTimeRange(updatedAt, range, now) {
  const days = TIME_RANGES[range]
  if (days === undefined || days === 0) return true
  const value = Number(updatedAt)
  if (!Number.isFinite(value) || value <= 0) return false
  const elapsed = Number(now) - value
  if (!Number.isFinite(elapsed) || elapsed < 0) return true // 未来时间当作最新
  return elapsed <= days * 86_400_000
}

/* ────────────────────────── 文本归一化 ────────────────────────── */

/**
 * 归一化：全半角统一（NFKC）、去变音符号、转小写。
 *
 * 为什么不是简单 toLowerCase：DSH 的会话标题里混着中英日、全角括号、带声调字母，
 * 不做 NFKC 的话「（」和「(」匹配不上，用户会觉得搜索"漏了"。
 *
 * 为什么变音要单独走一趟 NFD：`é` 有预组合写法（U+00E9）和分解写法（e + U+0301）
 * 两种。NFKC 只统一宽度与兼容字符，**不会**把 U+00E9 拆开 —— 只靠它去掉组合符，
 * 搜「cafe」就搜不到「café」。先 NFD 拆开、再删组合符、最后 NFC 收回，两种写法都能命中。
 * @param {unknown} value - 任意输入。
 * @returns {string} 归一化后的文本；非字符串一律空串。
 */
function normalizeText(value) {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .normalize('NFC')
    .toLowerCase()
}

/**
 * 归一化后长度是否与原文一致 —— 决定能不能安全地做高亮。
 *
 * NFKC 会把「㍱」折成「hPa」这种长度变化，一旦长度变了，归一化文本上的位置
 * 就没法映射回原文字符，硬标会标错地方。这时宁可不标，也不能标错。
 *
 * 注意：去变音**不会**让它变false —— `café` 与 `cafe` 都是 4 个字符，位置一一对应。
 * @param {string} original - 原文。
 * @returns {boolean} true 表示位置可以一一对应。
 */
function lengthPreserving(original) {
  if (typeof original !== 'string') return false
  // 只按「UTF-16 长度是否相等」判断：合法输入下归一化若不改长度，位置必然对齐。
  return normalizeText(original).length === original.length
}

/* ────────────────────────── 单条匹配 ────────────────────────── */

/** 匹配档位分值。数字越大越靠前；0 表示不匹配。 */
const TIER_PREFIX = 4
const TIER_SUBSTRING = 3
const TIER_SUBSEQUENCE = 2

/**
 * 把一个查询词在文本里定位成若干区间。
 * @param {string} term - 已归一化的单个查询词。
 * @param {string} haystack - 已归一化的目标文本。
 * @param {string} originalText - 目标原文（保留大小写，用于 camelCase 拆词）。
 * @returns {{ tier: number, ranges: Array<[number, number]> }} 档位与命中区间（左闭右开）。
 */
function locateTerm(term, haystack, originalText, preparedParts) {
  if (term === '' || haystack === '') return { tier: 0, ranges: [] }

  if (haystack.startsWith(term)) return { tier: TIER_PREFIX, ranges: [[0, term.length]] }

  const at = haystack.indexOf(term)
  if (at >= 0) return { tier: TIER_SUBSTRING, ranges: [[at, at + term.length]] }

  // 子序列：查询词的每个字符按序出现即可。这样「bny」能命中「BannyLon」。
  const subsequence = (() => {
    const ranges = []
    let cursor = 0
    for (const char of term) {
      const found = haystack.indexOf(char, cursor)
      if (found < 0) return null
      ranges.push([found, found + 1])
      cursor = found + 1
    }
    return ranges
  })()

  // 代码符号子词：`my` 命中 `my_var`，`bar` 命中 `foo.bar`。
  // 档位比普通子序列高一点（TIER_SUBSEQUENCE + 1），因为它是有语义的词匹配，
  // 而不是零散字符命中 —— 这样搜 `my` 时 `my_var` 排在 `many` 前面。
  let symbolRanges = null
  // 性能：符号拆分由 matchText 预计算一次后传入，同一文本的多个查询词共用，
  // 不再每个词都重新 splitSymbol + normalizeText 整个文本。
  // 没传入时才自己算 —— 保持 locateTerm 单独调用的行为完全不变。
  let parts = preparedParts
  if (parts === undefined) {
    // 用原文拆词才能看到 camelCase 的大小写边界；归一化后的 haystack 已经全小写。
    // 前提是归一化不改变长度，否则区间无法映射。
    const symbolSource = originalText !== undefined && normalizeText(originalText).length === originalText.length
      ? originalText
      : haystack
    parts = splitSymbol(symbolSource).map((p) => ({ ...p, normalized: normalizeText(p.text) }))
  }
  for (const part of parts) {
    const normalizedPart = part.normalized
    if (normalizedPart === term) {
      symbolRanges = [[part.start, part.end]]
      break
    }
    // 子词以查询词开头也算（搜 `ba` 命中 `bar`）
    if (normalizedPart.startsWith(term) && normalizedPart.length > term.length) {
      symbolRanges = [[part.start, part.start + term.length]]
      break
    }
  }

  if (symbolRanges !== null) return { tier: TIER_SUBSEQUENCE + 1, ranges: symbolRanges }
  if (subsequence !== null) return { tier: TIER_SUBSEQUENCE, ranges: subsequence }
  return { tier: 0, ranges: [] }
}

/**
 * 把一个代码符号拆成可检索的子词，带它们在原文的区间。
 *
 * 为什么需要：`snake_case`、`camelCase`、`foo.bar`、`c++` 这些写法里，
 * 用户搜 `my` 应该命中 `my_var`，搜 `bar` 应该命中 `foo.bar`。
 * 直接按空白切词会把它们当成一整串，搜不到。
 *
 * 拆词规则（都保留区间用于高亮）：
 *   - `_` / `-` / `.` / `::` 作为分隔符；
 *   - camelCase 的大小写边界；
 *   - 数字与字母边界（`sha256` → `sha` / `256`）。
 *
 * 原词本身也会返回（tier 由 locateTerm 判定），这样搜 `my_var` 精确命中仍排最前。
 * @param {string} word - 归一化后的单个词。
 * @returns {Array<{ text: string, start: number, end: number }>} 子词及区间。
 */
function splitSymbol(word) {
  if (typeof word !== 'string' || word === '') return []
  const parts = []
  let start = 0

  const push = (from, to) => {
    if (to <= from) return
    const text = word.slice(from, to)
    if (text !== '') parts.push({ text, start: from, end: to })
  }

  for (let i = 0; i < word.length; i += 1) {
    const ch = word[i]
    // 分隔符：_ - . : / \ 都切
    if (ch === '_' || ch === '-' || ch === '.' || ch === ':' || ch === '/' || ch === '\\') {
      push(start, i)
      start = i + 1
      continue
    }
    const prev = i > 0 ? word[i - 1] : ''
    const isLowerToUpper = prev !== '' && /[a-z]/u.test(prev) && /[A-Z]/u.test(ch)
    const isLetterToDigit = prev !== '' && /[a-z]/u.test(prev) && /[0-9]/u.test(ch)
    if (isLowerToUpper || isLetterToDigit) {
      push(start, i)
      start = i
    }
  }
  push(start, word.length)

  // 原词一定在（保持精确匹配优先），子词去重后追加
  const seen = new Set([word])
  const out = [{ text: word, start: 0, end: word.length }]
  for (const part of parts) {
    if (part.text.length < 2 || seen.has(part.text)) continue
    seen.add(part.text)
    out.push(part)
  }
  return out
}

/**
 * 把查询串解析成三类条件：精确短语、正则、普通词。
 *
 * 语法：
 *   "foo bar"      必须连续出现（对空格/变音归一化后匹配）
 *   /re.*gex/i     正则；flag 只接受 i、s，避免 g 带来 lastIndex 状态
 *   plain          普通词，沿用现有的符号分词
 *
 * 为什么正则单独在**原文**上跑：归一化会抹掉大小写与全半角，
 * 而写正则的人通常就是要区分大小写的。
 *
 * @param {string} query - 原始查询。
 * @returns {{ phrases: string[], regexes: RegExp[], words: string[] }} 解析结果。
 */
function parseSearchQuery(query) {
  const phrases = []
  const regexes = []
  const words = []
  if (typeof query !== 'string' || query.trim() === '') return { phrases, regexes, words }

  const pattern = /"([^"]+)"|\/((?:\\.|[^/])+)\/([a-z]*)|(\S+)/giu
  let match
  while ((match = pattern.exec(query)) !== null) {
    if (match[1] !== undefined) {
      phrases.push(match[1])
      continue
    }
    if (match[2] !== undefined) {
      const flags = [...new Set((match[3] ?? '').replace(/[^is]/gu, ''))].join('')
      try {
        regexes.push(new RegExp(match[2], flags))
      } catch (_) {
        // 非法正则不能让整个搜索崩掉，降级成普通词
        words.push(match[0])
      }
      continue
    }
    if (match[4] !== undefined) words.push(match[4])
  }
  return { phrases, regexes, words }
}

/**
 * 把多个区间合并成不重叠的有序区间，供渲染层一次性包 <mark>。
 * @param {Array<[number, number]>} ranges - 可能重叠、乱序的区间。
 * @returns {Array<[number, number]>} 合并后的区间。
 */
function mergeRanges(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) return []
  const sorted = [...ranges]
    .filter((r) => Array.isArray(r) && r.length === 2 && r[1] > r[0])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out = []
  for (const [start, end] of sorted) {
    const last = out[out.length - 1]
    if (last !== undefined && start <= last[1]) {
      if (end > last[1]) last[1] = end
      continue
    }
    out.push([start, end])
  }
  return out
}

/**
 * 一次性算出「这段文本命中了哪些词、各是什么档位、要标哪里」。
 *
 * 语义：查询按空白切词，**每个词都必须命中**（与宿主 searches 的口径一致），
 * 总分取各词档位之和 —— 命中词越多、越靠前，排得越前。
 * @param {string} query - 用户原始输入。
 * @param {string} text - 目标文本（标题、工作区名等）。
 * @returns {{ score: number, ranges: Array<[number, number]> }} 分数与高亮区间。
 */
function matchText(query, text) {
  const { phrases, regexes, words } = parseSearchQuery(query)
  if (phrases.length === 0 && regexes.length === 0 && words.length === 0) {
    return { score: 0, ranges: [] }
  }
  if (typeof text !== 'string' || text === '') return { score: 0, ranges: [] }

  const haystack = normalizeText(text)
  // 归一化改了长度就放弃高亮，但分数照算 —— 结果找得到，只是不标黄。
  // 直接用已算好的 haystack.length 判断，省掉 lengthPreserving 内部那次重复的 normalizeText。
  const highlightable = haystack.length === text.length

  // 符号拆分对同一文本只需一次，多个查询词共用（原来每个词都重拆一遍）。
  const symbolSource = highlightable ? text : haystack
  const preparedParts = splitSymbol(symbolSource).map((part) => ({ ...part, normalized: normalizeText(part.text) }))

  let score = 0
  const ranges = []

  // ① 精确短语：对归一化文本做连续子串匹配，命中给最高档。
  for (const phrase of phrases) {
    const needle = normalizeText(phrase)
    if (needle === '') continue
    const at = haystack.indexOf(needle)
    if (at < 0) return { score: 0, ranges: [] }
    score += TIER_PREFIX + 1
    if (highlightable) ranges.push([at, at + needle.length])
  }

  // ② 正则：在**原文**上跑，因为写正则的人通常就是要区分大小写。
  for (const regex of regexes) {
    const at = text.search(regex)
    if (at < 0) return { score: 0, ranges: [] }
    score += TIER_PREFIX + 1
    // lastIndex 状态清掉，避免同一个正则对象多次 search 结果不同
    regex.lastIndex = 0
    const matched = text.slice(at).match(regex)
    if (highlightable && matched !== null && matched[0] !== '') {
      ranges.push([at, at + matched[0].length])
    }
  }

  // ③ 普通词：沿用现有的符号分词 + 子序列匹配
  for (const word of words) {
    const term = normalizeText(word)
    if (term === '') continue
    const hit = locateTerm(term, haystack, text, preparedParts)
    if (hit.tier === 0) return { score: 0, ranges: [] }
    score += hit.tier
    if (highlightable) ranges.push(...hit.ranges)
  }

  return { score, ranges: mergeRanges(ranges) }
}

/* ────────────────────────── 摘要净化与片段截取 ────────────────────────── */

/**
 * 注入记忆块的固定标记。
 *
 * dsh-npie-recall 会在每条 user/message 前拼接 `<npie_facts>…</npie_facts>`，
 * 里面固定含「[偏好·12-06] … BannyLon/dsh-npie-hostkit …」等持久化事实。
 * 宿主 0.4.1 的 FTS5 把整条消息（含模板）写进索引且无法区分正文与注入内容，
 * 于是搜任何在这些事实里出现过的词都会命中大量「用户从没提过」的会话。
 *
 * 这个正则只针对**宿主返回的摘要窗口**（不读全文、不额外 IPC）：
 *   · 实测 `dsh-npie-hostkit` 的 220 条命中摘要：42/42 注入命中为真，178/178 真实命中为假；
 *   · 全库 127,489 条文档：1,584/1,584 注入块覆盖，33 条（0.026%）真实文档误伤
 *     —— 均为读取 recall 源码/审查报告时引用了这些字样。
 * 两种记忆模板都要认：旧版 `[偏好·12-06]`、新版 `[偏好 · 12-06 · m…]` 与
 * 窗口截到一半的 `_facts count="8">`。代价是用户手贴同格式文本会被一并滤掉。
 */
const INJECTED_MEMORY_MARK = /\[(?:偏好|事实|决策)\s*·|_facts\s+count=|NPIE 记忆层/iu

/** 判断一段摘要是否来自注入记忆块（而非用户/助手的真实发言）。 */
function isInjectedMemory(snippet) {
  return typeof snippet === 'string' && INJECTED_MEMORY_MARK.test(snippet)
}

/**
 * 把宿主检索结果收敛成「会话 id → 真实摘要」。
 *
 * 三条约束一次处理完：id 非空、摘要非空、非注入记忆；同一会话只保留第一条有效摘要。
 * 会话级与事件级共用同一个判定，避免两处口径漂移。
 * @param {unknown} items - 宿主/远端返回的命中数组。
 * @param {Map<string, string>} snippets - 待填充的映射。
 * @returns {Map<string, string>} 同一个映射。
 */
function collectSnippets(items, snippets = new Map()) {
  for (const item of (Array.isArray(items) ? items : [])) {
    if (item === null || typeof item !== 'object') continue
    const id = String(item.sessionId ?? '')
    const snippet = typeof item.snippet === 'string' ? item.snippet : ''
    if (id === '' || snippet === '' || snippets.has(id) || isInjectedMemory(snippet)) continue
    snippets.set(id, snippet)
  }
  return snippets
}

/**
 * 过滤事件级检索里的注入记忆块，并重算对外展示的命中数。
 * @param {unknown} result - searchEvents 的返回值。
 * @returns {{ events: Array<object>, total: number }} 净化后的事件与命中数。
 */
function cleanEventResult(result) {
  const events = (Array.isArray(result?.items) ? result.items : [])
    .filter((ev) => ev !== null && typeof ev === 'object' && !isInjectedMemory(String(ev.snippet ?? '')))
  return { events, total: events.length }
}

/**
 * 把长片段裁到命中词附近，避免整行被撑爆。
 *
 * 焦点前置到窗口前 1/3（与宿主 makeSnippet 同口径）：结果行是
 * `nowrap + text-overflow: ellipsis`，首行只显示约 60–70 字；
 * 旧实现把焦点放在 1/2（第 60 字），关键词恰好被裁在右侧省略号外。
 * @param {string} snippet - 宿主给的摘要原文。
 * @param {string} query - 用户输入。
 * @param {number} maxChars - 最多保留多少字符。
 * @returns {{ text: string, ranges: Array<[number, number]> }} 裁剪后的文本与区间。
 */
/**
 * 保长归一化：逐 UTF-16 码元折叠，长度变化的字符（如 `…`→`...`、`㍱`→`hPa`）
 * 原样保留，保证位置与原文严格一一对应。
 *
 * 宿主 FTS 摘要普遍以 `…` 开头，NFKC 会把它拉长 2 个字符，令整串归一化的长度
 * 与原文不等 —— matchText 因此放弃高亮，clipSnippet 也找不到关键词锚点。
 */
function alignedLower(text) {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch >= '\ud800' && ch <= '\udbff' && i + 1 < text.length
        && text[i + 1] >= '\udc00' && text[i + 1] <= '\udfff') {
      out += ch + text[++i]
      continue
    }
    const folded = normalizeText(ch)
    out += folded.length === 1 ? folded : ch
  }
  return out
}

/** 在保长归一化文本上找查询词的**字面**位置（不做子序列拆分）。 */
function literalRanges(query, text) {
  const hay = alignedLower(text)
  const { phrases, words } = parseSearchQuery(query)
  const ranges = []
  for (const term of [...phrases, ...words]) {
    const needle = alignedLower(term)
    if (needle === '') continue
    const at = hay.indexOf(needle)
    if (at >= 0) ranges.push([at, at + needle.length])
  }
  return mergeRanges(ranges)
}

function clipSnippet(snippet, query, maxChars = SNIPPET_MAX_CHARS) {
  if (typeof snippet !== 'string' || snippet === '') return { text: '', ranges: [] }
  const match = matchText(query, snippet)
  // 宿主摘要含 `…` 时 matchText 会给空 ranges；用字面位置补齐，关键词照样可见可高亮。
  const allRanges = match.ranges.length > 0 ? match.ranges : literalRanges(query, snippet)
  if (snippet.length <= maxChars) return { text: snippet, ranges: allRanges }

  // 锚点取关键词字面位置：matchText 的子序列起点可能落在更早的无关字符上，
  // 把关键词推到窗口右侧省略号外（真机实测 120 字窗口里落在第 81 字）。
  const focus = allRanges.length > 0 ? allRanges[0][0] : 0
  const lead = Math.max(0, Math.floor(maxChars / 3) - 1)
  let start = Math.max(0, focus - lead)
  const end = Math.min(snippet.length, start + maxChars)
  start = Math.max(0, end - maxChars)

  const text = snippet.slice(start, end)
  const ranges = mergeRanges(allRanges
    .filter(([s, e]) => e > start && s < end)
    .map(([s, e]) => [Math.max(0, s - start), Math.min(text.length, e - start)]))
  return { text, ranges }
}

/**
 * 正文相关性：只数**可见摘要窗口内**查询词出现的次数，封顶 8。
 *
 * 基线 +3（命中即有效），每多一次完整词命中 +1。不按会话更新时间或文档长度
 * 打分 —— 宿主 FTS 的 `document_length ASC` 会让短注入模板天然压过真实对话。
 * @param {string} query - 用户输入。
 * @param {string} clippedText - 已裁剪的摘要文本。
 * @returns {number} 3..8 的正文分。
 */
function contentRelevance(query, clippedText) {
  if (typeof clippedText !== 'string' || clippedText === '') return 0
  const { phrases, words } = parseSearchQuery(query)
  const hay = normalizeText(clippedText)
  let hits = 0
  for (const term of [...phrases, ...words]) {
    const needle = normalizeText(term)
    if (needle === '') continue
    let at = hay.indexOf(needle)
    while (at >= 0 && hits < 5) {
      hits += 1
      at = hay.indexOf(needle, at + needle.length)
    }
    if (hits >= 5) break
  }
  return 3 + hits
}

/* ────────────────────────── 工作区分组 ────────────────────────── */

/** 搜索历史最多保留条数。 */
const SEARCH_HISTORY_LIMIT = 20

/** localStorage 里存搜索历史的 key。 */
const SEARCH_HISTORY_KEY = 'dsh.npie-search.history.v1'

/**
 * 把一条查询加入历史（纯函数）。
 * @param {string[]} history - 现有历史。
 * @param {string} query - 新查询。
 * @param {number} limit - 上限。
 * @returns {string[]} 新历史，最新的在最前。
 */
function pushSearchHistory(history, query, limit = SEARCH_HISTORY_LIMIT) {
  const q = typeof query === 'string' ? query.trim() : ''
  if (q === '') return Array.isArray(history) ? history : []
  const base = Array.isArray(history) ? history.filter((x) => typeof x === 'string' && x !== q) : []
  return [q, ...base].slice(0, limit)
}

/**
 * 把结果导出成 Markdown（纯函数，便于判据）。
 * @param {{ groups: Array<object> }} results - computeResults 的输出。
 * @returns {string} Markdown 文本。
 */
function exportResultsMarkdown(results) {
  const groups = results?.groups ?? []
  const lines = ['# 会话搜索结果', '']
  for (const group of groups) {
    if (group.label !== '') lines.push(`## ${group.label} (${group.count})`, '')
    for (const item of group.items ?? []) {
      const title = String(item.displayTitle ?? item.title ?? '').replace(/[\r\n]/gu, ' ')
      lines.push(`- ${title}`)
      if (item.snippet !== '') lines.push(`  - ${String(item.snippet).replace(/[\r\n]/gu, ' ')}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * 从摘要片段里识别编程语言。
 *
 * 为什么用特征而不是靠文件后缀：宿主给的 snippet 只有正文文本，没有语言字段。
 * 这里用「关键词 + 标点组合」的保守判断 —— 宁可不标，也不要标错。
 *
 * @param {string} snippet - 摘要原文。
 * @returns {string} 语言名；识别不出返回空串。
 */
function detectLanguage(snippet) {
  if (typeof snippet !== 'string' || snippet === '') return ''
  const s = snippet
  const signals = [
    ['TypeScript', /\b(?:interface|type)\s+\w+[?]?\s*[:=]|\bas\s+const\b|\bextends\s+\w+/u],
    ['JavaScript', /\b(?:const|let|var)\s+\w+\s*=|=>|\bfunction\s+\w*\(/u],
    ['Python', /\b(?:def|class)\s+\w+\s*\(|\bimport\s+\w+|\bfrom\s+\w+\s+import\b|\bself\./u],
    ['Go', /\bfunc\s+(?:\(\w+\s+\*?\w+\)\s*)?\w+\s*\(|\bpackage\s+\w+/u],
    ['Rust', /\bfn\s+\w+\s*\(|\blet\s+mut\b|\bimpl\s+\w+|\buse\s+std::/u],
    ['Shell', /\b(?:npm|pnpm|git|sudo|cd|curl|echo)\s+|^\$\s|&&/u],
    ['JSON', /^\s*[\{\[][\s\S]*["\w][\s\S]*[:][\s\S]*[\}\]]\s*$/u],
    ['SQL', /\b(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE)\b/iu],
    ['CSS', /[.#][\w-]+\s*\{|\b(?:margin|padding|color|display)\s*:/u],
  ]
  for (const [name, re] of signals) {
    if (re.test(s)) return name
  }
  return ''
}

/**
 * 拖拽判定：只有「处于按下状态」且「左键仍按住」时才允许移动窗口。
 *
 * 为什么必须同时查 buttons：只靠一个 active 标志不够 ——
 * 一旦 pointerup 因为 pointer-capture 目标不对而丢失，active 会卡在 true，
 * 之后鼠标只是移过把手区就又开始拖。buttons 是浏览器给的当前按键状态，
 * 松开一定是 0，能兜住这种丢事件的情况。
 *
 * @param {boolean} active - 是否收到了 pointerdown。
 * @param {number} buttons - PointerEvent.buttons 位掩码，左键为 1。
 * @returns {boolean} 是否应当移动窗口。
 */
function shouldDrag(active, buttons) {
  return active === true && (Number(buttons) & 1) === 1
}

/**
 * 建立 会话 → 工作区 的归属表。
 *
 * 一个会话理论上只属于一个工作区；万一宿主数据里出现重复归属，
 * 以**先出现的**为准（与宿主 `workspaceLabels` 的口径一致）。
 * @param {Array<{ workspaceId: string, title: string, sessionIds: readonly string[] }>} workspaces - 工作区列表。
 * @returns {Map<string, { id: string, title: string }>} 会话 id 到工作区的映射。
 */
function buildOwnership(workspaces) {
  const owner = new Map()
  if (!Array.isArray(workspaces)) return owner
  for (const workspace of workspaces) {
    if (workspace === null || typeof workspace !== 'object') continue
    const id = String(workspace.workspaceId ?? '')
    const title = typeof workspace.title === 'string' ? workspace.title : ''
    const members = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
    for (const sessionId of members) {
      const key = String(sessionId)
      if (!owner.has(key)) owner.set(key, { id, title })
    }
  }
  return owner
}

/* ────────────────────────── 主流程 ────────────────────────── */

/**
 * 把宿主会话列表 + 工作区 + 全文命中整理成面板要的结果。
 *
 * 三条纪律：
 *   1. 归档会话只在 archived 分类出现（宿主拒绝直接打开它们，混进「全部」就是死链）。
 *   2. 空会话（刚建还没说话的）不出现 —— 它们没有标题，出现只是噪音。
 *   3. 同一个会话在组内只出现一次；全文命中把摘要贴回同一条，而不是另起一行。
 * @param {object} input - 输入。
 * @param {Array<object>} input.rows - 会话行，见 normalizeRow 的输出。
 * @param {Array} input.workspaces - 工作区列表（宿主原始结构）。
 * @param {string} input.query - 用户输入。
 * @param {string} input.tab - 分类，取值见 TABS。
 * @param {Map<string,string>} input.snippets - 会话 id 到全文命中摘要。
 * @param {string} input.timeRange - 时间过滤档位，见 TIME_RANGES；默认不过滤。
 * @param {number} input.now - 当前时间戳（注入，便于判据固定时间）。
 * @param {number} input.groupLimit - 每组最多几条。
 * @param {number} input.recentLimit - 空查询时最多几条。
 * @param {(id: string, title: string) => string} input.fallbackLabel - 无工作区时的兜底标签。
 * @returns {{ groups: Array<object>, flat: boolean, total: number, hasMore: boolean, empty: boolean }}
 */
function computeResults(input) {
  const {
    rows: rawRows = [],
    workspaces: rawWorkspaces = [],
    query = '',
    tab = 'all',
    snippets: rawSnippets = new Map(),
    timeRange = 'any',
    now = Date.now(),
    groupLimit = GROUP_LIMIT,
    recentLimit = RECENT_LIMIT,
    fallbackLabel = () => '',
  } = input ?? {}

  // 宿主快照在冷启动、断连、迁移期间可能给出 null/非数组；这里一律当空，
  // 让它安静地显示「没有结果」，而不是把整个面板炸掉。
  const rows = Array.isArray(rawRows) ? rawRows : []
  const workspaces = Array.isArray(rawWorkspaces) ? rawWorkspaces : []
  const snippets = rawSnippets instanceof Map ? rawSnippets : new Map()

  const owner = buildOwnership(workspaces)
  const trimmed = String(query ?? '').trim()
  const wantArchived = tab === 'archived'

  // ① 归属 + 归档过滤。归档会话只进 archived，其它分类一律看不到。
  const candidates = []
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    if (row.blank) continue
    const archived = row.archived === true
    if (archived !== wantArchived) continue
    // 时间过滤放在打分之前：先砍掉范围外的，省掉对它们的检索与排序。
    if (!inTimeRange(row.updatedAt, timeRange, now)) continue
    const workspace = owner.get(String(row.id))
    candidates.push({
      row,
      workspaceId: workspace === undefined ? UNGROUPED_KEY : workspace.id,
      workspaceTitle: workspace === undefined ? fallbackLabel(row.id, row.title) : workspace.title,
    })
  }

  // ② 打分。空查询不筛，只按最近活动排序。
  const scored = []
  for (const candidate of candidates) {
    const title = typeof candidate.row.title === 'string' ? candidate.row.title : ''
    const snippet = snippets.get(String(candidate.row.id))

    if (trimmed === '') {
      scored.push({ ...candidate, title, snippet, score: 0, titleRanges: [], total: 0 })
      continue
    }

    const titleMatch = matchText(trimmed, title)
    const workspaceMatch = matchText(trimmed, candidate.workspaceTitle)
    const contentHit = typeof snippet === 'string' && snippet !== '' && !isInjectedMemory(snippet)
    if (titleMatch.score === 0 && workspaceMatch.score === 0 && !contentHit) continue
    // 正文按可见窗口内的完整词命中次数给分（3..8），不再一律 +3 靠日期排；
    // 同时把 clipSnippet 的结果留着给渲染用，全文路径不重复跑 matchText。
    const clipped = contentHit ? clipSnippet(snippet, trimmed) : { text: '', ranges: [] }
    const contentScore = contentRelevance(trimmed, clipped.text)
    scored.push({
      ...candidate,
      title,
      snippet,
      clipped,
      score: titleMatch.score,
      titleRanges: titleMatch.ranges,
      total: titleMatch.score * 10 + workspaceMatch.score * 2 + (contentHit ? contentScore : 0),
    })
  }

  // ③ 排序：先相关度，再最近活动，最后用 id 兜底保证结果稳定可复现。
  scored.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total
    const at = Number(a.row.updatedAt ?? 0)
    const bt = Number(b.row.updatedAt ?? 0)
    if (bt !== at) return bt - at
    return String(a.row.id) < String(b.row.id) ? -1 : 1
  })

  const total = scored.length
  const capped = trimmed === '' ? scored.slice(0, recentLimit) : scored

  // ④ 扁平分类不分组；其余按工作区聚合。
  const flat = tab === 'sessions'
  const buckets = new Map()
  const order = []
  for (const item of capped) {
    const key = flat ? '__flat__' : item.workspaceId
    if (!buckets.has(key)) {
      buckets.set(key, [])
      order.push(key)
    }
    buckets.get(key).push(item)
  }

  const groups = []
  let hasMore = false
  for (const key of order) {
    const members = buckets.get(key)
    const shown = members.slice(0, groupLimit)
    if (members.length > groupLimit) hasMore = true
    groups.push({
      key,
      label: flat ? '' : (key === UNGROUPED_KEY ? fallbackLabel('', '') : members[0].workspaceTitle),
      count: members.length,
      items: shown.map((item) => {
        const clipped = item.clipped ?? { text: '', ranges: [] }
        return {
          id: String(item.row.id),
          title: item.title,
          displayTitle: typeof item.row.displayTitle === 'string' && item.row.displayTitle !== ''
            ? item.row.displayTitle
            : (item.title === '' ? String(item.row.id) : item.title),
          workspace: item.workspaceTitle,
          updatedAt: Number(item.row.updatedAt ?? 0),
          running: item.row.running === true,
          archived: item.row.archived === true,
          titleRanges: item.titleRanges,
          total: item.total,
          snippet: clipped.text,
          snippetRanges: clipped.ranges,
          language: detectLanguage(clipped.text),
        }
      }),
    })
  }

  // ⑤ 分组间也按「最好的那条」排序，避免强命中被塞到很后面。
  // 排序键直接挂在 item 上，避免对每个分组做 scored.find 的 O(N²) 扫描。
  if (!flat) {
    groups.sort((a, b) => {
      const ai = a.items[0] ?? null
      const bi = b.items[0] ?? null
      if (ai === null || bi === null) return 0
      if (bi.total !== ai.total) return bi.total - ai.total
      return bi.updatedAt - ai.updatedAt
    })
  }

  return {
    groups,
    flat,
    total,
    hasMore,
    empty: groups.every((group) => group.items.length === 0),
  }
}

/**
 * 把结果摊平成一条序列 —— 键盘上下移动走的就是这个顺序。
 * @param {{ groups: Array<{ items: Array<object> }> }} results - computeResults 的输出。
 * @returns {Array<object>} 按显示顺序排列的结果项。
 */
function flattenResults(results) {
  if (results === null || typeof results !== 'object') return []
  const groups = Array.isArray(results.groups) ? results.groups : []
  return groups.flatMap((group) => (Array.isArray(group.items) ? group.items : []))
}

/* ────────────────────────── 键盘导航 ────────────────────────── */

/**
 * 上下键移动选中项。
 *
 * 到边界就停住，不循环 —— 结果动辄十几条，循环会让人转两圈都回不到第一项。
 * @param {number} index - 当前选中下标（-1 表示还没选）。
 * @param {number} delta - +1 向下，-1 向上。
 * @param {number} length - 结果总数。
 * @returns {number} 新的选中下标，空列表返回 -1。
 */
function moveSelection(index, delta, length) {
  if (!Number.isFinite(length) || length <= 0) return -1
  if (!Number.isFinite(index) || index < 0) return delta > 0 ? 0 : length - 1
  const next = index + delta
  if (next < 0) return 0
  if (next >= length) return length - 1
  return next
}

/**
 * 切换分类标签。
 * @param {string} tab - 当前分类。
 * @param {number} delta - +1 向右，-1 向左。
 * @param {readonly string[]} tabs - 全部分类。
 * @returns {string} 新分类；分类表为空时原样返回。
 */
function shiftTab(tab, delta, tabs = TABS) {
  const list = Array.isArray(tabs) && tabs.length > 0 ? tabs : TABS
  const at = list.indexOf(tab)
  if (at < 0) return list[0]
  const next = (at + delta + list.length) % list.length
  return list[next]
}

/* ────────────────────────── 时间显示 ────────────────────────── */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * 相对时间。搜索结果只有「新旧」这一个信息维度，相对时间比绝对时间更快读懂。
 * @param {number} updatedAt - 最近活动时间戳。
 * @param {number} now - 当前时间戳。
 * @param {boolean} zh - 是否中文界面。
 * @returns {string} 如「刚刚 / 5 分钟前 / 3 天前 / 2 个月前」。
 */
function formatRelativeTime(updatedAt, now, zh) {
  const value = Number(updatedAt)
  if (!Number.isFinite(value) || value <= 0) return ''
  const diff = Math.max(0, Number(now) - value)

  if (diff < MINUTE) return zh ? '刚刚' : 'just now'
  if (diff < HOUR) {
    const n = Math.floor(diff / MINUTE)
    return zh ? `${n} 分钟前` : `${n}m ago`
  }
  if (diff < DAY) {
    const n = Math.floor(diff / HOUR)
    return zh ? `${n} 小时前` : `${n}h ago`
  }
  const days = Math.floor(diff / DAY)
  if (days < 30) return zh ? `${days} 天前` : `${days}d ago`
  const months = Math.floor(days / 30)
  if (months < 12) return zh ? `${months} 个月前` : `${months}mo ago`
  const years = Math.floor(months / 12)
  return zh ? `${years} 年前` : `${years}y ago`
}

/* ────────────────────────── 分类文案 ────────────────────────── */

/**
 * 分类标签的本地化名称。
 * @param {boolean} zh - 是否中文。
 * @returns {Record<string, string>} 分类到文案的映射。
 */
function tabLabels(zh) {
  return zh
    ? { all: '全部', sessions: '会话', workspaces: '工作区', archived: '归档' }
    : { all: 'All', sessions: 'Sessions', workspaces: 'Workspaces', archived: 'Archived' }
}

/**
 * 从 turnOutline 投影（[{turn, seq, prompt, response}]）里，找出目标 seq 所属的轮次。
 *
 * 权威依据：官方 turnOutline 每条的 seq 是 `turn/start` 事件序号，条目按 seq 升序；
 * 一轮的范围是 [本条 seq, 下一条 seq)。目标事件必然落在这个区间内，
 * 所以「seq ≤ 目标 seq 的最后一条」就是它所属的轮次。
 *
 * @param {readonly {turn: number, seq: number}[]} outline - turnOutline 投影快照。
 * @param {number} seq - 目标事件序号。
 * @returns {{turn: number, seq: number} | null} 命中的轮次（turn + turn/start seq），无匹配返回 null。
 */
function findTurnForSeq(outline, seq) {
  if (!Array.isArray(outline) || !Number.isFinite(seq)) return null
  let found = null
  for (const entry of outline) {
    if (entry === null || typeof entry !== 'object') continue
    const start = Number(entry.seq)
    const turn = Number(entry.turn)
    if (!Number.isFinite(start) || !Number.isInteger(turn)) continue
    if (start > seq) break
    found = { turn, seq: start }
  }
  return found
}

/**
 * dsh-npie-search —— 视图层。
 *
 * 只负责「把 core.js 算好的结果画出来」，不做搜索、不做判断。
 * 这样界面改得再花，也不会动到已经验过的匹配与排序。
 *
 * 两个约束决定了这个文件的形状：
 *
 *   1. **没有 JSX。** 插件的浏览器半区是宿主加载器直接 eval 的单文件，中间没有
 *      Babel/SWC 那一层，写 JSX 只会得到一个语法错误。所以一律 `h(tag, props, ...)`。
 *   2. **React 是运行时注入的。** 不能在模块顶层 `import` —— 拼接后的单文件里
 *      模块顶层会在 React 拿到之前执行完。改成 `createSearchPanel(React)` 工厂，
 *      hooks 在组件内部闭包捕获。
 *
 * 样式三条纪律（照本工作区 AGENTS 的插件规则）：
 *   1. 颜色全走 `--dsw-*` 令牌，深浅色自动跟随，不硬编码色值。
 *   2. 类名统一 `npie-search-` 前缀，不往宿主泄漏一个字。
 *   3. 可访问性三件套齐全：focus-visible 轮廓、aria 语义、reduced-motion 降级。
 */


/** 宿主数据订阅的兜底。 */
const EMPTY_ROWS = []
const EMPTY_WORKSPACES = []
const EMPTY_SNIPPETS = new Map()

/** 焦点陷阱的选择器：面板里所有可聚焦元素。 */
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'

/* ────────────────────── 样式 ────────────────────── */

/** 全量样式文本。只注入一次，插件卸载时移除。 */
const STYLE_TEXT = `
/* 字号系统：4 档（工具型 UI 的密集布局要求），避免散落的中间档 */
:root {
  --npie-fs-input: 17px;
  --npie-fs-title: 14px;
  --npie-fs-body: 12px;
  --npie-fs-meta: 11px;
}
.npie-search-mask {
  position: fixed;
  inset: 0;
  z-index: 2400;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-block-start: min(14vh, 120px);
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #000) 42%, transparent);
  animation: npie-search-fade 120ms ease-out;
}
.npie-search-panel {
  /* 面板必须不透明：NPIE 主题下 --dsw-alias-bg-overlay 是半透明的，
     透出后面的聊天内容，整块底色发灰，文字跟着看不清。
     这里给一套不透明的实色 + 固定高对比文字，彻底不依赖主题令牌的透明度。 */
  --npie-panel-bg: #ffffff;
  --npie-panel-surface: #f4f4f8;
  --npie-panel-fg: #18181f;
  --npie-panel-fg-2: #4a4a5c;
  --npie-panel-fg-3: #6f6f82;
  /* 控件底/hover 层从面板自己的色阶派生，不再读 --dsw-alias-bg-layer-*：
     后者跟随 dsh 宿主主题，和上面这组固定实色不同步，深色外观下会出现
     「面板浅底 + 控件深底」的错配。派生色随面板色阶一起切换深浅。 */
  --npie-panel-hover: color-mix(in srgb, var(--npie-panel-fg) 8%, transparent);
  --npie-panel-layer: color-mix(in srgb, var(--npie-panel-fg) 5%, var(--npie-panel-bg));
  display: flex;
  flex-direction: column;
  width: min(720px, calc(100vw - 32px));
  max-height: min(74vh, 660px);
  overflow: hidden;
  border-radius: 20px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--npie-panel-bg);
  box-shadow:
    0 1px 0 0 color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 6%, transparent) inset,
    0 2px 8px -2px color-mix(in srgb, var(--dsw-alias-label-primary, #000) 12%, transparent),
    0 32px 80px -20px color-mix(in srgb, var(--dsw-alias-label-primary, #000) 34%, transparent);
  animation: npie-search-rise 160ms cubic-bezier(0.2, 0.9, 0.3, 1);
}
/* 深色判定要走三条路，任一命中就用深色高对比色：
   1) 系统深色（prefers-color-scheme）
   2) dsh 全局外观深色（html[data-dsh-theme=dark]）——
      用户在 dsh 通用设置里选的「深色」，记在这个属性上。
   3) NPIE 配色深色变体（html[data-npie-variant=dark]）——
      决定品牌色明暗，与 (2) 正交；两者之一为 dark 面板都该用深色。
   曾经只判 (1)(3)：当外观是深色、而 NPIE 变体是默认 light 时，
   (3) 不命中，面板停在浅色实色，和深色宿主错配，文字跟着看不清。 */
@media (prefers-color-scheme: dark) {
  .npie-search-panel {
    --npie-panel-bg: #1c1c24;
    --npie-panel-surface: #262630;
    --npie-panel-fg: #f5f5fa;
    --npie-panel-fg-2: #d0d0dd;
    --npie-panel-fg-3: #a8a8ba;
  }
}
html[data-dsh-theme="dark"] .npie-search-panel,
html[data-npie-variant="dark"] .npie-search-panel {
  --npie-panel-bg: #1c1c24;
  --npie-panel-surface: #262630;
  --npie-panel-fg: #f5f5fa;
  --npie-panel-fg-2: #d0d0dd;
  --npie-panel-fg-3: #a8a8ba;
}
.npie-search-head {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 20px 16px;
}
.npie-search-head:active { cursor: default; }
/* 搜索行：交通灯下方单独一行 */
.npie-search-head > .npie-search-traffic { margin-bottom: 2px; }
.npie-search-searchrow {
  display: flex;
  align-items: center;
  gap: 12px;
  cursor: default;
}
.npie-search-titlebar {
  display: flex;
  align-items: center;
  align-self: stretch;
  min-height: 26px;
  margin: -14px -20px 4px;
  padding: 8px 20px 6px;
  box-sizing: border-box;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--npie-panel-surface);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.npie-search-titlebar:active { cursor: grabbing; }
.npie-search-traffic {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
  padding: 4px;
  border-radius: 8px;
}
.npie-search-traffic > span,
.npie-search-traffic > button {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px rgba(0,0,0,.08);
}
.npie-search-dot-red { background: #ff5f57; }
.npie-search-dot-btn {
  border: none;
  padding: 0;
  cursor: pointer;
}
.npie-search-dot-btn:hover { filter: brightness(.92); }
.npie-search-dot-btn:active { transform: scale(.9); }
.npie-search-dot-yellow { background: #febc2e; }
.npie-search-dot-green { background: #28c840; }
.npie-search-history {
  position: absolute;
  top: calc(100% + 4px);
  left: 16px;
  right: 16px;
  z-index: 20;
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--npie-panel-layer);
  box-shadow: 0 8px 24px rgba(0,0,0,.12);
}
.npie-search-history-title {
  display: flex; align-items: center; justify-content: space-between;
  padding: 6px 8px 4px;
  color: var(--npie-panel-fg-3);
  font-size: var(--npie-fs-meta);
}
.npie-search-history-clear {
  border: none; background: none; cursor: pointer;
  color: var(--npie-panel-fg-2); font: inherit; font-size: var(--npie-fs-meta);
  padding: 2px 4px; border-radius: 4px;
}
.npie-search-history-clear:hover { background: var(--npie-panel-hover); }
.npie-search-history-row {
  display: flex; align-items: center; gap: 8px;
  width: 100%; text-align: start;
  padding: 7px 8px; border: none; border-radius: 6px;
  background: transparent; color: var(--npie-panel-fg);
  font: inherit; font-size: var(--npie-fs-body); cursor: pointer;
}
.npie-search-history-row:hover { background: var(--npie-panel-hover); }
.npie-search-history-icon {
  flex: none; color: var(--npie-panel-fg-3);
}
.npie-search-glyph {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 10px;
  color: var(--dsw-alias-brand-primary, #0a7);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #0a7) 12%, transparent);
  font: inherit;
  cursor: pointer;
  transition: background .15s;
}
.npie-search-glyph:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary, #0a7) 22%, transparent); }
.npie-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  font-family: inherit;
  font-size: var(--npie-fs-input);
  line-height: 26px;
  color: var(--npie-panel-fg);
}
.npie-search-input::placeholder {
  color: var(--npie-panel-fg-3);
  opacity: .9;
}
.npie-search-clear {
  flex: none;
  border: none;
  background: transparent;
  padding: 4px 6px;
  border-radius: 6px;
  font-family: inherit;
  font-size: var(--npie-fs-body);
  line-height: 16px;
  color: var(--npie-panel-fg-2);
  cursor: pointer;
}
.npie-search-clear:hover {
  background: var(--npie-panel-hover);
  color: var(--npie-panel-fg);
}
.npie-search-clear:focus-visible,
.npie-search-tab:focus-visible,
.npie-search-row:focus-visible,
.npie-search-more:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, currentColor);
  outline-offset: -2px;
  border-radius: 6px;
}
.npie-search-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 20px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.npie-search-tab {
  border: none;
  background: transparent;
  padding: 7px 14px;
  border-radius: 999px;
  font-family: inherit;
  font-size: var(--npie-fs-body);
  line-height: 18px;
  color: var(--npie-panel-fg-2);
  cursor: pointer;
  transition: background .15s, color .15s, transform .15s;
}
.npie-search-tab[aria-selected="true"] {
  /* 选中态背景是品牌色，文字强制白色 ——
     NPIE 主题作者 v11 踩过同一个坑：品牌底 + label-primary 同色系字 = 对比度低。
     这里采用同样的修复，保证选中项在任何主题下都清晰。 */
  color: #fff;
  font-weight: 700;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #0a7) 85%, #000);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #0a7) 50%, transparent);
  box-shadow: 0 2px 8px -3px color-mix(in srgb, var(--dsw-alias-brand-primary, #0a7) 40%, transparent);
}
.npie-search-tab:hover:not([aria-selected="true"]) {
  background: var(--npie-panel-hover);
  color: var(--npie-panel-fg);
  transform: translateY(-1px);
}
.npie-search-tab:active { transform: translateY(0); }
.npie-search-time-select {
  margin-inline-start: auto;
  align-self: center;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--npie-panel-layer);
  color: var(--npie-panel-fg-2);
  font-family: inherit;
  font-size: var(--npie-fs-body);
  line-height: 18px;
  padding: 6px 12px;
  cursor: pointer;
  transition: border-color .15s, color .15s;
}
.npie-search-time-select:hover { border-color: var(--dsw-alias-brand-primary, currentColor); color: var(--npie-panel-fg); }
.npie-search-time-select:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, currentColor);
  outline-offset: 1px;
}
.npie-search-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px 12px 14px;
  scrollbar-width: thin;
}
.npie-search-group-label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 12px 6px;
  font-size: var(--npie-fs-body);
  line-height: 16px;
  font-weight: 700;
  color: var(--npie-panel-fg-2);
}
.npie-search-count {
  font-weight: 400;
  color: var(--npie-panel-fg-3);
}
.npie-search-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  text-align: start;
  border: 1px solid transparent;
  /* hover / active 用不透明实色，且**不做背景过渡** ——
     给 background-color 加 transition 会让鼠标移开时旧行背景慢慢淡出，
     像拖一条尾巴（用户明确反馈讨厌）。瞬时切换反而干脆利落。 */
  background-color: var(--npie-panel-bg);
  padding: 11px 14px;
  border-radius: 12px;
  font-family: inherit;
  color: var(--npie-panel-fg);
  cursor: pointer;
}
.npie-search-row:hover {
  background-color: var(--npie-panel-surface);
}
/* 注意：不要给 :active 设背景 —— 那是鼠标按下态，会和 hover 叠加出更深的块，
   而且用户已明确反馈过任何「额外背景」都很碍眼。 */
.npie-search-row[data-active="true"] {
  /* 键盘选中态：只加一圈细边框，不设背景、不插品牌色竖条 ——
     鼠标移上来时 onMouseMove 也会把 active 设到该行，移开后 active 残留；
     只要 active 带任何背景或色块，那行就会一直亮着。 */
  border-color: var(--npie-panel-fg-3);
}
/* 归档态：只降文字强调，不整行降透明。
   整行 opacity 会连标题/时间一起压暗，浅色下对比度掉到 4.5:1 以下；
   用主题感知的 fg-3 表达"次要"，既保留视觉层级又保证可读。
   归档语义另有 aria-label（"已归档，回车恢复"）承载，不靠颜色单独传达。 */
.npie-search-row[data-archived="true"] .npie-search-title,
.npie-search-row[data-archived="true"] .npie-search-time,
.npie-search-row[data-archived="true"] .npie-search-snippet {
  color: var(--npie-panel-fg-3);
}
.npie-search-row-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.npie-search-title {
  flex: 1;
  min-width: 0;
  font-size: var(--npie-fs-title);
  line-height: 20px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.npie-search-time {
  flex: none;
  font-size: var(--npie-fs-body);
  line-height: 18px;
  color: var(--npie-panel-fg-3);
}
.npie-search-snippet {
  font-size: var(--npie-fs-body);
  line-height: 18px;
  color: var(--npie-panel-fg-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.npie-search-lang {
  display: inline-block;
  margin-inline-end: 7px;
  padding: 1px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, currentColor) 14%, transparent);
  color: var(--dsw-alias-brand-primary, currentColor);
  font-size: var(--npie-fs-meta);
  line-height: 15px;
  vertical-align: baseline;
  font-weight: 600;
}
.npie-search-event-btn {
  margin-inline-start: 6px;
  padding: 1px 7px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: 4px;
  background: var(--npie-panel-hover);
  color: var(--npie-panel-fg);
  font-family: inherit;
  font-size: var(--npie-fs-body);
  line-height: 16px;
  cursor: pointer;
  opacity: .85;
  transition: opacity .12s;
}
.npie-search-row:hover .npie-search-event-btn,
.npie-search-row[data-active='true'] .npie-search-event-btn,
.npie-search-event-btn:focus-visible { opacity: 1; }
/* 触屏没有 hover，按钮不能靠 hover 才显形 —— 否则入口对触屏用户等于不存在。 */
@media (hover: none) {
  .npie-search-event-btn { opacity: 1; }
}
.npie-search-event-box {
  margin: 2px 8px 8px;
  padding: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--npie-panel-layer);
  font-size: var(--npie-fs-body);
}
.npie-search-event-count {
  color: var(--npie-panel-fg);
  font-weight: 600;
  margin-bottom: 6px;
}
.npie-search-event-hint { color: var(--npie-panel-fg-2); margin-bottom: 6px; }
.npie-search-event-row {
  display: flex; gap: 8px; width: 100%; text-align: start;
  border: none; background: transparent; color: inherit;
  font: inherit; padding: 4px 2px; cursor: pointer; border-radius: 4px;
}
.npie-search-event-row:hover { background: var(--npie-panel-hover); }
.npie-search-event-seq { color: var(--dsw-alias-brand-primary, currentColor); font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.npie-search-event-type { color: var(--npie-panel-fg-2); flex: 0 0 auto; }
.npie-search-event-text { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.npie-search-event-context {
  margin-top: 6px; padding-top: 6px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-brand-primary, currentColor);
  font-size: var(--npie-fs-meta);
}
.npie-search-mark {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #0a7) 16%, transparent);
  color: var(--dsw-alias-brand-primary, #0a7);
  font-weight: 600;
  padding: 0 2px;
  border-radius: 4px;
}
.npie-search-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary, currentColor);
}
.npie-search-more {
  display: block;
  width: 100%;
  border: none;
  background: transparent;
  padding: 8px 10px;
  border-radius: 8px;
  text-align: start;
  font-family: inherit;
  font-size: var(--npie-fs-body);
  line-height: 18px;
  color: var(--dsw-alias-brand-primary, currentColor);
  cursor: pointer;
}
.npie-search-more:hover {
  background: var(--npie-panel-hover);
}
.npie-search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 44px 16px 52px;
  text-align: center;
}
.npie-search-empty-art { opacity: .9; }
.npie-search-empty-text {
  font-size: var(--npie-fs-body);
  color: var(--npie-panel-fg-2);
}
.npie-search-tip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  padding: 12px 20px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--npie-panel-layer);
  font-size: var(--npie-fs-meta);
  line-height: 16px;
  color: var(--npie-panel-fg-3);
}
.npie-search-key {
  display: inline-block;
  min-width: 18px;
  padding: 2px 5px;
  border-radius: 5px;
  border: 1px solid var(--dsw-alias-border-l2, currentColor);
  background: var(--npie-panel-layer);
  text-align: center;
  font-size: var(--npie-fs-meta);
  line-height: 14px;
}
.npie-search-tail {
  margin-inline-start: auto;
}
.npie-search-export {
  border: 1px solid var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--npie-panel-fg-2);
  border-radius: 6px;
  font-family: inherit;
  font-size: var(--npie-fs-meta);
  line-height: 16px;
  padding: 2px 8px;
  cursor: pointer;
}
.npie-search-export:hover {
  background: var(--npie-panel-hover);
  color: var(--npie-panel-fg);
}
@media (prefers-reduced-motion: reduce) {
  .npie-search-mask, .npie-search-panel { animation: none; }
  .npie-search-tab, .npie-search-row,
  .npie-search-glyph, .npie-search-export { transition: none; }
  .npie-search-tab:hover, .npie-search-row:hover { transform: none; }
}
@keyframes npie-search-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes npie-search-rise {
  from { opacity: 0; transform: translateY(-8px) scale(0.985); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .npie-search-mask, .npie-search-panel { animation: none; }
}
`

/* ────────────────────── 高亮 ────────────────────── */

/**
 * 把文本按区间包上 <mark>。
 * @param {function} h - createElement。
 * @param {string} text - 原文本。
 * @param {Array<[number, number]>} ranges - 已合并的区间。
 * @returns {Array} React 子节点。
 */
function highlight(h, text, ranges) {
  if (typeof text !== 'string' || text === '') return []
  if (!Array.isArray(ranges) || ranges.length === 0) return [text]

  const nodes = []
  let cursor = 0
  ranges.forEach(([start, end], index) => {
    const safeStart = Math.max(cursor, Math.min(text.length, start))
    const safeEnd = Math.max(safeStart, Math.min(text.length, end))
    if (safeStart > cursor) nodes.push(text.slice(cursor, safeStart))
    if (safeEnd > safeStart) {
      nodes.push(h('mark', { className: 'npie-search-mark', key: `m${index}` }, text.slice(safeStart, safeEnd)))
    }
    cursor = safeEnd
  })
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

/* ────────────────────── 组件工厂 ────────────────────── */

/**
 * 用给定的 React 造出面板组件。
 *
 * 为什么要工厂而不是模块级组件：单文件 bundle 里模块顶层先于 React 注入执行，
 * 顶层解构 hooks 会拿到 undefined。工厂让 hooks 在组件内部闭包捕获。
 * @param {object} React - React 命名空间（只需 hooks 与 createElement）。
 * @returns {function} 面板组件。
 */
function createSearchPanel(React) {
  const {
    createElement: h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  } = React

  if (typeof h !== 'function' || typeof useState !== 'function') {
    throw new Error('npie-search: React namespace lacks createElement/useState')
  }

  /**
   * 搜索面板。
   * @param {object} props - 见下方解构。
   * @returns {object|null} 面板元素。
   */
  return function SearchPanel(props) {
    const {
      open,
      onClose,
      onOpenSession,
      onLocateEvent,
      onRestoreArchived,
      getRows,
      getWorkspaces,
      searchContent: searchContentFn,
      getFallbackLabel,
      isZh,
      now,
    } = props

    const [query, setQuery] = useState('')
    const [tab, setTab] = useState('all')
    const [timeRange, setTimeRange] = useState('any')
    const [history, setHistory] = useState([])
    const [historyOpen, setHistoryOpen] = useState(false)
    const [active, setActive] = useState(-1)
    const [snippets, setSnippets] = useState(EMPTY_SNIPPETS)
    const [expandedGroups, setExpandedGroups] = useState(() => new Set())
    const [pending, setPending] = useState(false)
    const [, setTick] = useState(0)
    // 事件级检索：展开某个会话，在里面搜具体事件并定位到某一轮。
    const [eventSearch, setEventSearch] = useState(null) // { sessionId, query, events, loading, error, selected }

    const panelRef = useRef(null)
    const dragRef = useRef({ active: false, x: 0, y: 0, ox: 0, oy: 0 })
    const inputRef = useRef(null)
    const historyBlurTimerRef = useRef(null)
    const bodyRef = useRef(null)
    const returnFocusRef = useRef(null)

    const zh = typeof isZh === 'function' ? isZh() : false
    const labels = tabLabels(zh)
    const currentNow = typeof now === 'function' ? now() : Date.now()

    // 每 30 秒重画一次，「3 分钟前」不会长期停在旧值上。
    useEffect(() => {
      if (!open) return undefined
      const timer = window.setInterval(() => setTick((value) => value + 1), 30_000)
      return () => window.clearInterval(timer)
    }, [open])

    // 每次打开：清空状态、记住打开前的焦点、把焦点放进输入框。
    useEffect(() => {
      if (!open) return undefined
      setQuery('')
      setTab('all')
      setTimeRange('any')
      setActive(-1)
      try {
        const raw = globalThis?.localStorage?.getItem(SEARCH_HISTORY_KEY)
        const parsed = raw === null || raw === undefined ? [] : JSON.parse(raw)
        setHistory(Array.isArray(parsed) ? parsed : [])
      } catch (_) { setHistory([]) }
      setSnippets(EMPTY_SNIPPETS)
      setExpandedGroups(new Set())
      setPending(false)
      returnFocusRef.current = typeof document === 'undefined' ? null : document.activeElement
      const timer = window.setTimeout(() => {
        try { inputRef.current?.focus({ preventScroll: true }) } catch (_) { /* 元素已卸载 */ }
      }, 0)
      return () => {
        window.clearTimeout(timer)
        const previous = returnFocusRef.current
        returnFocusRef.current = null
        // 焦点还给打开它的那个按钮 —— 键盘用户不至于被扔回页面顶部。
        if (previous !== null && previous.isConnected && typeof previous.focus === 'function') {
          try { previous.focus({ preventScroll: true }) } catch (_) { /* 已不可聚焦 */ }
        }
      }
    }, [open])

    // 全文检索：防抖 + 可取消。输入变化立刻中止上一轮，避免旧结果盖新结果。
    useEffect(() => {
      if (!open) return undefined
      const trimmed = query.trim()
      if (trimmed === '' || typeof searchContentFn !== 'function') {
        setSnippets(EMPTY_SNIPPETS)
        setPending(false)
        return undefined
      }
      const controller = new AbortController()
      setPending(true)
      // 120ms：够拦住快速打字，又不会让人觉得"卡了一下"。
      // 本地标题匹配不受这个防抖影响（computeResults 用 query 直接算），
      // 用户每敲一个键就能看到标题命中结果，全文摘要随后补上。
      const timer = window.setTimeout(() => {
        Promise.resolve(searchContentFn(trimmed, controller.signal))
          .then((result) => {
            if (controller.signal.aborted) return
            setSnippets(result instanceof Map ? result : EMPTY_SNIPPETS)
            setPending(false)
            // 检索真的发出并回来了，才算一次有效搜索，记入历史。
            setHistory((current) => {
              const next = pushSearchHistory(current, trimmed)
              try { globalThis?.localStorage?.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next)) } catch (_) {}
              return next
            })
          })
          .catch(() => {
            if (controller.signal.aborted) return
            // 全文检索失败不该让面板空掉：本地标题匹配照常显示。
            setSnippets(EMPTY_SNIPPETS)
            setPending(false)
          })
      }, 120)
      return () => {
        window.clearTimeout(timer)
        controller.abort()
      }
    }, [open, query, searchContentFn])

    const rows = useMemo(() => {
      if (!open) return EMPTY_ROWS
      const value = typeof getRows === 'function' ? getRows() : EMPTY_ROWS
      return Array.isArray(value) ? value : EMPTY_ROWS
    }, [open, getRows, query, tab, snippets])

    const workspaces = useMemo(() => {
      if (!open) return EMPTY_WORKSPACES
      const value = typeof getWorkspaces === 'function' ? getWorkspaces() : EMPTY_WORKSPACES
      return Array.isArray(value) ? value : EMPTY_WORKSPACES
    }, [open, getWorkspaces, query, tab, snippets])

    const results = useMemo(() => computeResults({
      rows,
      workspaces,
      query,
      tab,
      snippets,
      timeRange,
      now: currentNow,
      // 分组上限交给渲染层（因为要点「查看全部」展开），这里先拿全量。
      groupLimit: Number.MAX_SAFE_INTEGER,
      recentLimit: RECENT_LIMIT,
      fallbackLabel: typeof getFallbackLabel === 'function' ? getFallbackLabel : () => '',
    }), [rows, workspaces, query, tab, snippets, timeRange, currentNow, getFallbackLabel])

    /**
     * 实际渲染出来的分组与行。
     *
     * 必须是这一份、而不是 computeResults 的全量：键盘上下移动的下标要和界面上
     * 看得见的行一一对应。用全量算下标、却只渲染一部分，按方向键就会跳到
     * 「看不见的行」上，界面看起来像卡住了。
     */
    const visibleGroups = useMemo(() => results.groups.map((group) => {
      const expanded = expandedGroups.has(group.key)
      const shown = expanded ? group.items : group.items.slice(0, GROUP_LIMIT)
      return { group, shown, hidden: group.items.length - shown.length }
    }), [results.groups, expandedGroups])

    /** 按渲染顺序摊平 —— 键盘移动与回车打开都走这个顺序。 */
    const visible = useMemo(() => visibleGroups.flatMap((entry) => entry.shown), [visibleGroups])

    // 结果变了，选中项维持在同一位置；结果变少时夹回合法范围。
    useLayoutEffect(() => {
      setActive((current) => {
        if (visible.length === 0) return -1
        if (current < 0) return -1
        return Math.min(current, visible.length - 1)
      })
    }, [visible.length])

    // 选中项滚进视野。
    useEffect(() => {
      if (active < 0 || bodyRef.current === null) return
      const node = bodyRef.current.querySelector(`[data-index="${active}"]`)
      if (node === null) return
      try { node.scrollIntoView({ block: 'nearest' }) } catch (_) { /* 老浏览器 */ }
    }, [active])

    const close = useCallback(() => {
      if (typeof onClose === 'function') onClose()
    }, [onClose])

    const openItem = useCallback((item) => {
      if (item === null || item === undefined) return
      if (item.archived === true) {
        // 归档会话打不开（宿主会拒绝），这里改成「恢复它」。
        if (typeof onRestoreArchived === 'function') onRestoreArchived(item.id)
        close()
        return
      }
      if (typeof onOpenSession === 'function') onOpenSession(item.id)
      close()
    }, [close, onOpenSession, onRestoreArchived])

    /**
     * 拖拽：按住标题栏（交通灯区）移动整个面板。
     * 用 pointer events + 直接改 DOM transform，避免拖动时每帧重渲染。
     */
    const onDragStart = useCallback((event) => {
      // 只响应主键（左键）按下
      if (event.button !== 0) return
      const d = dragRef.current
      d.active = true
      d.x = event.clientX
      d.y = event.clientY
      const panel = panelRef.current
      if (panel !== null) {
        const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(panel.style.transform ?? '')
        d.ox = m ? Number(m[1]) : 0
        d.oy = m ? Number(m[2]) : 0
        panel.style.transition = 'none'
      }
      // pointer capture 必须设在把手自己身上。
      // 之前设在 panel 上，pointerup 被劫持到 panel，把手收不到，
      // active 卡在 true —— 鼠标只是移过就变成在拖。
      // 合成事件或某些环境没有活动指针，capture 会抛 NotFoundError ——
      // 捕获失败不影响拖动本身（move 事件仍会冒泡到把手），忽略即可。
      try { event.currentTarget?.setPointerCapture?.(event.pointerId) } catch (_) {}
    }, [])
    const onDragMove = useCallback((event) => {
      const d = dragRef.current
      // 松开左键立刻停：buttons 为 0 时强制归位，防住丢 pointerup 的情况。
      if (!shouldDrag(d.active, event.buttons)) {
        d.active = false
        return
      }
      const panel = panelRef.current
      if (panel === null) return
      const nx = d.ox + event.clientX - d.x
      const ny = d.oy + event.clientY - d.y
      panel.style.transform = `translate(${nx}px, ${ny}px)`
    }, [])
    const onDragEnd = useCallback(() => {
      // 松开即停，无条件归位。capture 会在 pointerup 后由浏览器自动释放。
      dragRef.current.active = false
      const panel = panelRef.current
      if (panel !== null) panel.style.transition = ''
    }, [])

    /** 远端句柄：宿主 Remote 服务 dsh-npie-searchx 挂到全局。 */
    const getRemote = useCallback(() => {
      const api = globalThis?.__npieSearchX
      return api !== null && api !== undefined && api.ready === true ? api : null
    }, [])

    /**
     * 在某个会话内搜事件（含工具输出）。
     * 远端不可用时给出明确提示，而不是静默失败。
     */
    const runEventSearch = useCallback((sessionId, q) => {
      const api = getRemote()
      if (api === null) {
        setEventSearch({ sessionId, query: q, events: [], total: 0, loading: false, error: zh ? '事件检索服务未就绪' : 'Event search unavailable' })
        return
      }
      setEventSearch({ sessionId, query: q, events: [], total: 0, loading: true, error: null })
      Promise.resolve().then(() => api.searchEvents({ sessionId, query: q, limit: 60 }))
        .then((result) => {
          // 剔除注入记忆块造成的假命中，并按净化后的可见事件重算「命中 N 处」。
          // total 的口径是「本次拉取窗口内剔除污点后的命中数」，不再把注入模板算进去。
          const { events, total } = cleanEventResult(result)
          setEventSearch({
            sessionId, query: q, events, total, loading: false, error: null,
          })
        })
        .catch((error) => {
          setEventSearch({
            sessionId, query: q, events: [], total: 0, loading: false,
            error: String(error && error.message || error),
          })
        })
    }, [getRemote, zh])

    /**
     * 读取某条事件的完整信息：上下文填进 eventSearch.selected，
     * 并返回宿计算好的 anchorKey（精确 DOM 行的 node key）供定位使用。
     * readEvent 失败时静默返回 null，主流程降级到轮首定位。
     * @returns {Promise<string|null>} anchorKey。
     */
    const inspectEvent = useCallback((sessionId, seq) => {
      const api = getRemote()
      if (api === null || typeof api.readEvent !== 'function') return Promise.resolve(null)
      return Promise.resolve().then(() => api.readEvent({ sessionId, seq, before: 2, after: 2 }))
        .then((window) => {
          if (window === null || window === undefined) return null
          setEventSearch((current) => current !== null && current.sessionId === sessionId
            ? { ...current, selected: window } : current)
          return typeof window.anchorKey === 'string' ? window.anchorKey : null
        })
        .catch(() => null)
    }, [getRemote])

    /**
     * 点某条事件：真正定位到事件所属的那一行。
     *
     * 不再写无人消费的 globalThis.__npieSearchJump；改为调控制器 locateEvent：
     * 借 binding 读 turnOutline 投影算出所属轮 → 打开会话 → loadThrough 翻页 →
     * 等目标行挂载后 scrollIntoView。任一步失败都只做到「打开会话」为止。
     */
    const openEvent = useCallback((sessionId, seq) => {
      // 先读事件拿到精确行 key，再定位；读不到也能靠 turnOutline 定位到轮首。
      Promise.resolve(inspectEvent(sessionId, seq)).then((anchorKey) => {
        if (typeof onLocateEvent === 'function') {
          Promise.resolve(onLocateEvent(sessionId, seq, anchorKey)).catch((error) => {
            console.warn('[npie-search] locateEvent failed, fallback to open:', error)
            if (typeof onOpenSession === 'function') onOpenSession(sessionId)
          })
        } else if (typeof onOpenSession === 'function') {
          onOpenSession(sessionId)
        }
      })
      close()
    }, [inspectEvent, onLocateEvent, onOpenSession, close])

    const switchTab = useCallback((delta) => {
      setTab((current) => shiftTab(current, delta, TABS))
      setActive(-1)
    }, [])

    /**
     * 键盘总入口。
     * 为什么挂在面板上而不是 window：只有面板打开时才该接管这些键；
     * 挂 window 会在面板关着的时候也吃掉上下键。
     */
    const onKeyDown = useCallback((event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        // 有输入先清空，再按一次才关 —— 手滑不会一下把整个面板关掉。
        if (query !== '') { setQuery(''); setActive(-1); return }
        close()
        return
      }

      // Tab 在面板内部循环：面板是 aria-modal，焦点不该跑到背后的应用里。
      if (event.key === 'Tab' && panelRef.current !== null) {
        const nodes = [...panelRef.current.querySelectorAll(FOCUSABLE)]
        if (nodes.length === 0) return
        const first = nodes[0]
        const last = nodes[nodes.length - 1]
        const current = document.activeElement
        if (event.shiftKey && (current === first || !panelRef.current.contains(current))) {
          event.preventDefault()
          last.focus()
          return
        }
        if (!event.shiftKey && current === last) {
          event.preventDefault()
          first.focus()
        }
        return
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((current) => moveSelection(current, 1, visible.length))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((current) => moveSelection(current, -1, visible.length))
        return
      }
      if (event.key === 'ArrowRight' && !event.altKey && !event.metaKey) {
        // 输入框里按左右键是移动光标，不能抢。
        if (event.target === inputRef.current) return
        event.preventDefault()
        switchTab(1)
        return
      }
      if (event.key === 'ArrowLeft' && !event.altKey && !event.metaKey) {
        if (event.target === inputRef.current) return
        event.preventDefault()
        switchTab(-1)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        // ⌘↵ / Ctrl+↵ 换下一个分类；其余回车就是打开选中项。
        if (event.metaKey || event.ctrlKey) {
          switchTab(1)
          return
        }
        if (active >= 0 && visible[active] !== undefined) openItem(visible[active])
      }
    }, [active, close, openItem, query, switchTab, visible])

    if (!open) return null

    const total = results.total
    let index = -1

    const emptyText = pending
      ? (zh ? '正在搜索…' : 'Searching…')
      : query.trim() === ''
        ? (tab === 'archived'
          ? (zh ? '没有归档会话' : 'No archived sessions')
          : (zh ? '还没有会话' : 'No sessions yet'))
        : (zh ? '没有匹配的会话' : 'No matching sessions')

    const groups = visibleGroups.map(({ group, shown, hidden }) => {
      const children = []
      if (group.label !== '') {
        children.push(h('div', { className: 'npie-search-group-label', key: 'label' },
          h('span', { key: 'text' }, group.label),
          h('span', { className: 'npie-search-count', key: 'count' }, `(${group.count})`),
        ))
      }
      for (const item of shown) {
        index += 1
        const here = index
        const isActive = here === active
        const title = item.title === '' ? item.displayTitle : item.title
        const expanded = eventSearch !== null && eventSearch.sessionId === item.id
        children.push(h('div', { key: item.id, className: 'npie-search-item-wrap' },
          h('button', {
            type: 'button',
            id: `npie-search-opt-${here}`,
            'data-index': here,
            'data-active': isActive ? 'true' : 'false',
            'data-archived': item.archived === true ? 'true' : 'false',
            className: 'npie-search-row',
            role: 'option',
            'aria-selected': isActive,
            'aria-label': item.archived
              ? (zh ? `${item.displayTitle}（已归档，回车恢复）` : `${item.displayTitle} (archived, Enter to restore)`)
              : item.displayTitle,
            // 不在 mousemove 里 setActive：每次移动都触发 React 重渲染，
            // 而浏览器重绘有延迟，鼠标快速划过时会看到「拖尾巴」。
            // 鼠标高亮完全交给 CSS :hover（浏览器原生、零延迟）；
            // active 只由键盘 ↑↓ 控制，两者彻底分开。
            onClick: () => openItem(item),
          },
            h('span', { className: 'npie-search-row-head', key: 'head' },
              item.running ? h('span', { className: 'npie-search-dot', 'aria-hidden': 'true', key: 'dot' }) : null,
              h('span', { className: 'npie-search-title', key: 'title' }, highlight(h, title, item.titleRanges)),
              h('span', { className: 'npie-search-time', key: 'time' }, formatRelativeTime(item.updatedAt, currentNow, zh)),
            ),
            item.snippet !== ''
              ? h('span', { className: 'npie-search-snippet', key: 'snippet' },
                item.language !== ''
                  ? h('span', { className: 'npie-search-lang', key: 'lang' }, item.language)
                  : null,
                highlight(h, item.snippet, item.snippetRanges),
              )
              : null,
          getRemote() !== null
            ? h('span', {
              key: 'evbtn',
              className: 'npie-search-event-btn',
              role: 'button',
              tabIndex: 0,
              'aria-label': zh ? '定位到此会话内的命中' : 'Locate matches in this session',
              onClick: (e) => {
                e.stopPropagation()
                if (expanded) { setEventSearch(null); return }
                runEventSearch(item.id, query.trim() || item.title)
              },
              onKeyDown: (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault(); e.stopPropagation()
                  runEventSearch(item.id, query.trim() || item.title)
                }
              },
            }, zh ? '定位' : 'Locate')
            : null,
          ),
          expanded
            ? h('div', { className: 'npie-search-event-box', key: 'events' },
              h('div', { className: 'npie-search-event-count', key: 'count' },
                eventSearch.loading
                  ? (zh ? '正在定位…' : 'Locating…')
                  : (zh ? `命中 ${eventSearch.total ?? 0} 处` : `${eventSearch.total ?? 0} matches`),
              ),
              eventSearch.loading
                ? h('div', { className: 'npie-search-event-hint' }, zh ? '搜索事件中…' : 'Searching events…')
                : eventSearch.error
                  ? h('div', { className: 'npie-search-event-hint' }, eventSearch.error)
                    : eventSearch.events.length === 0
                      ? h('div', { className: 'npie-search-event-hint' }, zh ? '没有匹配的事件' : 'No matching events')
                      : eventSearch.events.map((ev) => {
                        const clipped = clipSnippet(String(ev.snippet ?? ''), eventSearch.query ?? '', 100)
                        return h('button', {
                          type: 'button',
                          key: ev.seq,
                          className: 'npie-search-event-row',
                          onClick: (e) => { e.stopPropagation(); openEvent(item.id, ev.seq) },
                        },
                          h('span', { className: 'npie-search-event-seq', key: 'seq' }, '#' + ev.seq),
                          h('span', { className: 'npie-search-event-type', key: 'type' }, String(ev.type ?? '')),
                          h('span', { className: 'npie-search-event-text', key: 'txt' },
                            highlight(h, clipped.text, clipped.ranges)),
                        )
                      }),
              eventSearch.selected
                ? h('div', { className: 'npie-search-event-context', key: 'ctx' },
                  zh ? `第 ${eventSearch.selected.target?.seq} 条 · ${eventSearch.selected.target?.type} · 上下文 ${eventSearch.selected.before?.length ?? 0}/${eventSearch.selected.after?.length ?? 0}`
                     : `Event ${eventSearch.selected.target?.seq} · ${eventSearch.selected.target?.type} · context ${eventSearch.selected.before?.length ?? 0}/${eventSearch.selected.after?.length ?? 0}`,
                )
                : null,
            )
            : null,
        ))
      }
      if (hidden > 0) {
        children.push(h('button', {
          key: 'more',
          type: 'button',
          className: 'npie-search-more',
          onClick: () => setExpandedGroups((current) => {
            const next = new Set(current)
            next.add(group.key)
            return next
          }),
        }, zh ? `查看全部 (${group.count})` : `Show all (${group.count})`))
      }
      return h('div', { key: group.key, role: 'group', 'aria-label': group.label === '' ? undefined : group.label }, children)
    })

    return h('div', {
      className: 'npie-search-mask',
      onMouseDown: (event) => { if (event.target === event.currentTarget) close() },
    },
      h('div', {
        className: 'npie-search-panel',
        ref: panelRef,
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': zh ? '搜索会话' : 'Search sessions',
        onKeyDown,
      },
        h('div', { className: 'npie-search-head' },
          // 顶部整条 titlebar 都能拖（macOS 窗口语义），但搜索框那一行不受影响。
          h('div', {
            className: 'npie-search-titlebar',
            key: 'titlebar',
            title: zh ? '拖动窗口' : 'Drag window',
            onPointerDown: onDragStart,
            onPointerMove: onDragMove,
            onPointerUp: onDragEnd,
            onPointerCancel: onDragEnd,
          },
            h('span', { className: 'npie-search-traffic', key: 'traffic' },
              // 红点是真按钮：关闭面板。阻止 pointerdown 冒泡，避免触发拖拽。
              h('button', {
                type: 'button',
                className: 'npie-search-dot-red npie-search-dot-btn',
                'aria-label': zh ? '关闭搜索' : 'Close search',
                title: zh ? '关闭搜索' : 'Close search',
                onPointerDown: (e) => { e.stopPropagation() },
                onClick: () => close(),
              }),
              // 黄/绿纯装饰（DOM 浮层没有原生窗口的最小化/放大）
              h('span', { className: 'npie-search-dot-yellow', 'aria-hidden': 'true' }),
              h('span', { className: 'npie-search-dot-green', 'aria-hidden': 'true' }),
            ),
          ),
          // 放大镜 + 输入框 + 清除 必须在同一行
          h('div', { className: 'npie-search-searchrow', key: 'searchrow' },
          h('button', {
            type: 'button',
            className: 'npie-search-glyph',
            'aria-label': zh ? '最近搜索' : 'Recent searches',
            'aria-expanded': historyOpen,
            title: zh ? '最近搜索' : 'Recent searches',
            onMouseDown: (event) => {
              // 不让点击导致输入框失焦，顺手取消残留的 blur 定时器
              event.preventDefault()
              try { clearTimeout(historyBlurTimerRef.current) } catch (_) {}
            },
            onClick: () => {
              if (history.length === 0) return
              setHistoryOpen((current) => !current)
            },
          },
            h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
              h('circle', { cx: 7, cy: 7, r: 4.5 }),
              h('path', { d: 'M10.5 10.5 L14 14', strokeLinecap: 'round' }),
            ),
          ),
          h('input', {
            ref: inputRef,
            className: 'npie-search-input',
            type: 'text',
            role: 'combobox',
            'aria-expanded': visible.length > 0,
            'aria-controls': 'npie-search-listbox',
            'aria-autocomplete': 'list',
            'aria-activedescendant': active >= 0 && visible[active] !== undefined ? `npie-search-opt-${active}` : undefined,
            placeholder: zh ? '搜索会话标题或内容…' : 'Search session titles or content…',
            value: query,
            onChange: (event) => { setQuery(event.target.value); setActive(-1); setHistoryOpen(false) },

            onBlur: () => {
              // 存到 ref，放大镜/历史面板点击时能取消 ——
              // 否则第一次点放大镜：blur 排的定时器会在打开后把历史关掉，闪一下就没了。
              try { clearTimeout(historyBlurTimerRef.current) } catch (_) {}
              historyBlurTimerRef.current = setTimeout(() => setHistoryOpen(false), 120)
            },
            'data-npie-search-input': '',
          }),
          historyOpen && query === '' && history.length > 0
            ? h('div', { className: 'npie-search-history', key: 'history-panel', role: 'listbox', 'aria-label': zh ? '搜索历史' : 'Search history' },
              h('div', { className: 'npie-search-history-title', key: 't' },
                zh ? '最近搜索' : 'Recent searches',
                h('button', {
                  type: 'button', key: 'clear',
                  className: 'npie-search-history-clear',
                  onMouseDown: (e) => { e.preventDefault() },
                  onClick: () => {
                    setHistory([])
                    try { globalThis?.localStorage?.removeItem(SEARCH_HISTORY_KEY) } catch (_) {}
                    setHistoryOpen(false)
                  },
                }, zh ? '清空' : 'Clear'),
              ),
              history.map((value) => h('button', {
                type: 'button', key: value,
                className: 'npie-search-history-row',
                onMouseDown: (e) => { e.preventDefault() },
                onClick: () => {
                  setQuery(value)
                  setActive(-1)
                  setHistoryOpen(false)
                  inputRef.current?.focus()
                },
              },
                h('span', { className: 'npie-search-history-icon', 'aria-hidden': 'true', key: 'i' }, '⌕'),
                h('span', { key: 'v' }, value),
              )),
            )
            : null,
          query === ''
            ? null
            : h('button', {
              type: 'button',
              className: 'npie-search-clear',
              onClick: () => { setQuery(''); setActive(-1); inputRef.current?.focus() },
            }, zh ? '清除' : 'Clear'),
          ),
        ),
        h('div', { className: 'npie-search-tabs', role: 'tablist', 'aria-label': zh ? '分类' : 'Categories' },
          TABS.map((value) => h('button', {
            key: value,
            type: 'button',
            role: 'tab',
            className: 'npie-search-tab',
            'aria-selected': tab === value,
            onClick: () => { setTab(value); setActive(-1) },
          }, labels[value])),
          h('select', {
            key: 'time-filter',
            className: 'npie-search-time-select',
            value: timeRange,
            'aria-label': zh ? '时间范围' : 'Time range',
            onChange: (event) => { setTimeRange(event.target.value); setActive(-1) },
          }, Object.keys(TIME_RANGES).map((key) => h('option', {
            key,
            value: key,
          }, timeRangeLabels(zh)[key]))),
        ),
        h('div', {
          className: 'npie-search-body',
          ref: bodyRef,
          id: 'npie-search-listbox',
          role: 'listbox',
          'aria-label': zh ? '搜索结果' : 'Results',
        },
          visible.length === 0
            ? h('div', { className: 'npie-search-empty', key: 'empty' },
              h('svg', {
                className: 'npie-search-empty-art',
                width: 96, height: 96, viewBox: '0 0 96 96', fill: 'none',
                'aria-hidden': 'true', key: 'art',
              },
                // 对话泡泡
                h('path', {
                  d: 'M14 20a7 7 0 0 1 7-7h34a7 7 0 0 1 7 7v22a7 7 0 0 1-7 7H32l-10 9v-9a7 7 0 0 1-8-7z',
                  fill: 'var(--npie-panel-layer)',
                  stroke: 'var(--dsw-alias-border-l2, currentColor)',
                  strokeWidth: 2,
                }),
                // 泡泡里的两个点
                h('circle', { cx: 28, cy: 30, r: 2.4, fill: 'var(--npie-panel-fg-3)' }),
                h('circle', { cx: 40, cy: 30, r: 2.4, fill: 'var(--npie-panel-fg-3)' }),
                // 放大镜
                h('circle', { cx: 58, cy: 56, r: 19, fill: 'var(--npie-panel-layer)', stroke: 'var(--dsw-alias-brand-primary, currentColor)', strokeWidth: 3.5 }),
                h('path', { d: 'M72 70 L86 84', stroke: 'var(--dsw-alias-brand-primary, currentColor)', strokeWidth: 5, strokeLinecap: 'round' }),
                // 问号
                h('path', {
                  d: 'M54 50a4.5 4.5 0 1 1 6.4 4.1c-1.4.7-2.4 1.8-2.4 3.4v1.2',
                  stroke: 'var(--dsw-alias-brand-primary, currentColor)',
                  strokeWidth: 2.6, strokeLinecap: 'round', fill: 'none',
                }),
                h('circle', { cx: 58, cy: 64, r: 1.7, fill: 'var(--dsw-alias-brand-primary, currentColor)' }),
              ),
              h('div', { className: 'npie-search-empty-text', key: 'txt' }, emptyText),
            )
            : null,
          groups,
        ),
        h('div', { className: 'npie-search-tip' },
          h('span', { key: 'nav' },
            h('span', { className: 'npie-search-key' }, '↑'),
            ' ',
            h('span', { className: 'npie-search-key' }, '↓'),
            ' ',
            zh ? '上下切换' : 'Navigate',
          ),
          h('span', { key: 'open' },
            h('span', { className: 'npie-search-key' }, '↵'),
            ' ',
            zh ? '打开' : 'Open',
          ),
          h('span', { key: 'tab' },
            h('span', { className: 'npie-search-key' }, '⇥'),
            ' ',
            zh ? '切换分类' : 'Category',
          ),
          h('span', { key: 'esc' },
            h('span', { className: 'npie-search-key' }, 'esc'),
            ' ',
            zh ? '关闭' : 'Close',
          ),
          total > 0
            ? h('span', { className: 'npie-search-tail', key: 'total' }, zh ? `共 ${total} 条` : `${total} results`)
            : null,
          total > 0
            ? h('button', {
              key: 'export',
              type: 'button',
              className: 'npie-search-export',
              onClick: () => {
                try {
                  const md = exportResultsMarkdown(results)
                  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = `sessions-${Date.now()}.md`
                  document.body.appendChild(a)
                  a.click()
                  a.remove()
                  URL.revokeObjectURL(url)
                } catch (error) {
                  console.warn(`[npie-search] export failed:`, error)
                }
              },
            }, zh ? '导出' : 'Export')
            : null,
        ),
      ),
    )
  }
}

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



/** 插件 id，与 package.json 一致。 */
const PKG = 'dsh-npie-search'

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
const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'shortcuts']

/** 我们的命令 id。刻意避开 `session.search`，因为那个 id 已经被宿主占了。 */
const COMMAND_ID = 'npie.searchPanel.open'

/** 要抢的键位。macOS 上 primary 展开成 meta，也就是 ⌘K。 */
const WANTED_BINDING = { code: 'KeyK', modifiers: ['primary'] }

/** 宿主自己的搜索命令：它默认占着 ⌘K，必须由它先松手我们才抢得到。 */
const HOST_SEARCH_ID = 'session.search'

/** 读全文检索的超时（毫秒）。首次索引对账可能超过 1.2s，留足 4s 再放弃。 */
const CONTENT_SEARCH_TIMEOUT_MS = 4000

/** 远端主路超时：searchx 内部预算 800ms，给 1.5s 足够，别让空查询拖满 4s。 */
const REMOTE_TIMEOUT_MS = 1500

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
function safeGet(ctx, name) {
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
function readSnapshot(store, fallback) {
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
function subscribeSnapshot(store, listener) {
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
function normalizeRows(listState, archived) {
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
function isChineseLocale(locale) {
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
async function searchContent(sessions, query, signal) {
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
function injectStyle() {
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
function installCommand(ctx, open) {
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
const BINDING_CLAIM_KEY = 'dsh.npie-search.claimed.v1'

/** 抢键位时最多投递几次（每次都要重读发布快照）。 */
const MAX_EDIT_ATTEMPTS = 6
/** 两次投递之间留出的时间：够启动期别的插件把 `setDefinitions()` 走完。 */
const RETRY_DELAY_MS = 120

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
function waitForConfig(shortcuts, { timeoutMs = 10_000 } = {}) {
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
async function applyBinding(shortcuts, { timeoutMs = 10_000 } = {}) {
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
const HEADER_SELECTOR = '[data-sidebar-workspace-header]'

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
function installSidebarButton(open) {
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
function installOverlay(ctx, React) {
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
function createController(ctx) {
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
function setModuleRequire(requireFn) {
  moduleRequire = typeof requireFn === 'function' ? requireFn : null
}

/**
 * 取 React。
 * @returns {object|null} React 命名空间，取不到返回 null。
 */
function resolveReact() {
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
function apply(ctx) {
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
const BEHAVIOR_VERSION = 1

    // 关键：require 只在这里出现一次。它既不是全局变量，也不会传给 apply ——
    // apply(ctx, config) 的第二个参数是 Cordis 的配置对象。所以必须在这里存下来，
    // 让 apply 阶段还能取到 React。第一版漏了这一步，插件在真机上静默不生效。
    setModuleRequire(require);

    Object.assign(exports, { TABS, RECENT_LIMIT, GROUP_LIMIT, SNIPPET_MAX_CHARS, UNGROUPED_KEY, TIME_RANGES, timeRangeLabels, inTimeRange, normalizeText, lengthPreserving, TIER_PREFIX, TIER_SUBSTRING, TIER_SUBSEQUENCE, locateTerm, splitSymbol, parseSearchQuery, mergeRanges, matchText, isInjectedMemory, collectSnippets, cleanEventResult, clipSnippet, contentRelevance, SEARCH_HISTORY_LIMIT, SEARCH_HISTORY_KEY, pushSearchHistory, exportResultsMarkdown, detectLanguage, shouldDrag, buildOwnership, computeResults, flattenResults, moveSelection, shiftTab, formatRelativeTime, tabLabels, findTurnForSeq, STYLE_TEXT, highlight, createSearchPanel, PKG, inject, COMMAND_ID, WANTED_BINDING, HOST_SEARCH_ID, CONTENT_SEARCH_TIMEOUT_MS, REMOTE_TIMEOUT_MS, safeGet, readSnapshot, subscribeSnapshot, normalizeRows, isChineseLocale, searchContent, injectStyle, installCommand, BINDING_CLAIM_KEY, MAX_EDIT_ATTEMPTS, RETRY_DELAY_MS, waitForConfig, applyBinding, HEADER_SELECTOR, installSidebarButton, installOverlay, createController, setModuleRequire, resolveReact, apply, BEHAVIOR_VERSION });

    return module.exports;
  }
});
