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
export const TABS = ['all', 'sessions', 'workspaces', 'archived']

/** 空查询时展示的最近会话条数。 */
export const RECENT_LIMIT = 10

/** 每个分组默认最多显示几条（超出显示「查看全部」）。 */
export const GROUP_LIMIT = 8

/** 命中片段在结果行里最多保留的字符数。太长会把整行撑爆。 */
export const SNIPPET_MAX_CHARS = 120

/** 未归入任何工作区的会话共用这个分组键。 */
export const UNGROUPED_KEY = '__ungrouped__'

/**
 * 时间过滤档位。值是可保留的天数；`any` 表示不过滤。
 *
 * 为什么按「距今天数」而不是自然日边界：搜索面板要回答的是「最近一周的会话」，
 * 用滚动窗口比「本周从周一开始」更符合直觉，也让判据不依赖时区。
 */
export const TIME_RANGES = Object.freeze({
  any: 0,
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
  year: 365,
})

/** 时间过滤档位的中文/英文文案。 */
export function timeRangeLabels(zh) {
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
export function inTimeRange(updatedAt, range, now) {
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
export function normalizeText(value) {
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
export function lengthPreserving(original) {
  if (typeof original !== 'string') return false
  // 只按「UTF-16 长度是否相等」判断：合法输入下归一化若不改长度，位置必然对齐。
  return normalizeText(original).length === original.length
}

/* ────────────────────────── 单条匹配 ────────────────────────── */

/** 匹配档位分值。数字越大越靠前；0 表示不匹配。 */
export const TIER_PREFIX = 4
export const TIER_SUBSTRING = 3
export const TIER_SUBSEQUENCE = 2

/**
 * 把一个查询词在文本里定位成若干区间。
 * @param {string} term - 已归一化的单个查询词。
 * @param {string} haystack - 已归一化的目标文本。
 * @param {string} originalText - 目标原文（保留大小写，用于 camelCase 拆词）。
 * @returns {{ tier: number, ranges: Array<[number, number]> }} 档位与命中区间（左闭右开）。
 */
export function locateTerm(term, haystack, originalText, preparedParts) {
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
export function splitSymbol(word) {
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
export function parseSearchQuery(query) {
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
export function mergeRanges(ranges) {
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
export function matchText(query, text) {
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
export function isInjectedMemory(snippet) {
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
export function collectSnippets(items, snippets = new Map()) {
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
export function cleanEventResult(result) {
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

export function clipSnippet(snippet, query, maxChars = SNIPPET_MAX_CHARS) {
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
export function contentRelevance(query, clippedText) {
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
export const SEARCH_HISTORY_LIMIT = 20

/** localStorage 里存搜索历史的 key。 */
export const SEARCH_HISTORY_KEY = 'dsh.npie-search.history.v1'

/**
 * 把一条查询加入历史（纯函数）。
 * @param {string[]} history - 现有历史。
 * @param {string} query - 新查询。
 * @param {number} limit - 上限。
 * @returns {string[]} 新历史，最新的在最前。
 */
export function pushSearchHistory(history, query, limit = SEARCH_HISTORY_LIMIT) {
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
export function exportResultsMarkdown(results) {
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
export function detectLanguage(snippet) {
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
export function shouldDrag(active, buttons) {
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
export function buildOwnership(workspaces) {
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
export function computeResults(input) {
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
export function flattenResults(results) {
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
export function moveSelection(index, delta, length) {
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
export function shiftTab(tab, delta, tabs = TABS) {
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
export function formatRelativeTime(updatedAt, now, zh) {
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
export function tabLabels(zh) {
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
export function findTurnForSeq(outline, seq) {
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
