/**
 * core.test.mjs —— 纯函数判据。
 *
 * 每条断言都配一个反向输入：只写正向的话，把阈值改成 0、把守卫删掉，
 * 判据一样全绿 —— 那样的测试比没有测试更糟，它会让人以为功能在被保护。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  TABS,
  UNGROUPED_KEY,
  RECENT_LIMIT,
  GROUP_LIMIT,
  normalizeText,
  lengthPreserving,
  locateTerm,
  mergeRanges,
  matchText,
  clipSnippet,
  contentRelevance,
  isInjectedMemory,
  collectSnippets,
  cleanEventResult,
  buildOwnership,
  computeResults,
  flattenResults,
  moveSelection,
  shiftTab,
  shouldDrag,
  formatRelativeTime,
  tabLabels,
  TIME_RANGES,
  timeRangeLabels,
  inTimeRange,
  splitSymbol,
  parseSearchQuery,
  detectLanguage,
  pushSearchHistory,
  exportResultsMarkdown,
  findTurnForSeq,
  TIER_PREFIX,
  TIER_SUBSTRING,
  TIER_SUBSEQUENCE,
} from '../src/core.js'

/* ───────────────────── 归一化 ───────────────────── */

test('normalizeText：NFKC、去变音、转小写', () => {
  assert.equal(normalizeText('BannyLon'), 'bannylon')
  assert.equal(normalizeText('ＡＢＣ'), 'abc')          // 全角 → 半角
  assert.equal(normalizeText('café'), 'cafe')           // 变音符号
  assert.equal(normalizeText('（括号）'), '(括号)')      // 全角括号
  // 反向：非字符串不能抛，也不能返回 'undefined'
  assert.equal(normalizeText(undefined), '')
  assert.equal(normalizeText(null), '')
  assert.equal(normalizeText(42), '')
})

test('lengthPreserving：只有长度不变才允许高亮', () => {
  assert.equal(lengthPreserving('BannyLon'), true)
  assert.equal(lengthPreserving('café'), true)          // 去掉组合符，长度不变
  // 反向：NFKC 会改变长度，此时必须判 false，否则高亮会标错位置
  assert.equal(lengthPreserving('㍱'), false)
  assert.equal(lengthPreserving(undefined), false)
})

/* ───────────────────── 单条匹配 ───────────────────── */

test('locateTerm：前缀 > 子串 > 子序列，且档位递减', () => {
  const prefix = locateTerm('ban', 'bannylon')
  assert.equal(prefix.tier, TIER_PREFIX)
  assert.deepEqual(prefix.ranges, [[0, 3]])

  const substring = locateTerm('lon', 'bannylon')
  assert.equal(substring.tier, TIER_SUBSTRING)
  assert.deepEqual(substring.ranges, [[5, 8]])

  const subsequence = locateTerm('bny', 'bannylon')
  assert.equal(subsequence.tier, TIER_SUBSEQUENCE)

  // 反向：顺序不对就不是子序列
  assert.equal(locateTerm('ynb', 'bannylon').tier, 0)
  // 反向：空查询、空文本、完全不相干
  assert.equal(locateTerm('', 'bannylon').tier, 0)
  assert.equal(locateTerm('zzz', 'bannylon').tier, 0)
  assert.ok(TIER_PREFIX > TIER_SUBSTRING && TIER_SUBSTRING > TIER_SUBSEQUENCE)
})

test('mergeRanges：重叠相邻合并、乱序排好、非法项丢弃', () => {
  assert.deepEqual(mergeRanges([[5, 8], [0, 3]]), [[0, 3], [5, 8]])
  assert.deepEqual(mergeRanges([[0, 3], [2, 6]]), [[0, 6]])
  assert.deepEqual(mergeRanges([[0, 2], [2, 4]]), [[0, 4]])   // 相邻也要合
  // 反向：空区间与倒挂区间不能进结果
  assert.deepEqual(mergeRanges([[3, 3], [5, 2]]), [])
  assert.deepEqual(mergeRanges([]), [])
  assert.deepEqual(mergeRanges(null), [])
})

test('matchText：每个词都要命中，缺一个就整条不匹配', () => {
  const one = matchText('banny', 'BannyLon')
  assert.ok(one.score > 0)
  assert.deepEqual(one.ranges, [[0, 5]])

  const two = matchText('banny lon', 'BannyLon')
  assert.ok(two.score > one.score)

  // 反向：其中一词不命中 ⇒ 0 分（不是「命中一半也给分」）
  assert.equal(matchText('banny zzz', 'BannyLon').score, 0)
  // 反向：空查询 0 分、空文本 0 分
  assert.equal(matchText('', 'BannyLon').score, 0)
  assert.equal(matchText('banny', '').score, 0)
  assert.equal(matchText('banny', undefined).score, 0)
})

test('matchText：长度会变时给分但不高亮', () => {
  const result = matchText('hpa', '㍱')
  assert.ok(result.score > 0, '归一化后能匹配上就该给分')
  assert.deepEqual(result.ranges, [], '但位置对不上，不许硬标高亮')
})

/* ───────────────────── 片段 ───────────────────── */

test('clipSnippet：短片段原样返回，长片段围绕命中点裁切', () => {
  assert.deepEqual(clipSnippet('短文本', 'x'), { text: '短文本', ranges: [] })

  const long = '开头'.repeat(100) + 'deepseek' + '结尾'.repeat(100)
  const clipped = clipSnippet(long, 'deepseek', 40)
  assert.ok(clipped.text.length <= 40, '裁完不能超过上限')
  assert.ok(clipped.text.includes('deepseek'), '命中词必须在窗口内')
  // 区间要落在裁后文本的坐标系里
  for (const [s, e] of clipped.ranges) {
    assert.ok(s >= 0 && e <= clipped.text.length, '区间不能越界')
  }
  // 反向：空输入不抛
  assert.deepEqual(clipSnippet('', 'x'), { text: '', ranges: [] })
  assert.deepEqual(clipSnippet(undefined, 'x'), { text: '', ranges: [] })
})

/* ───────────────────── 归属 ───────────────────── */

test('buildOwnership：先出现的归属优先，非数组输入返回空表', () => {
  const owner = buildOwnership([
    { workspaceId: 'w1', title: '甲', sessionIds: ['s1', 's2'] },
    { workspaceId: 'w2', title: '乙', sessionIds: ['s2', 's3'] },
  ])
  assert.deepEqual(owner.get('s1'), { id: 'w1', title: '甲' })
  // 反向：s2 被两个工作区声明，必须取第一个而不是最后一个
  assert.deepEqual(owner.get('s2'), { id: 'w1', title: '甲' })
  assert.deepEqual(owner.get('s3'), { id: 'w2', title: '乙' })
  assert.equal(buildOwnership(null).size, 0)
})

/* ───────────────────── 结果计算 ───────────────────── */

const NOW = 1_800_000_000_000
const DAY = 86_400_000

const ROWS = [
  { id: 's1', title: 'BannyLon 部署', displayTitle: 'BannyLon 部署', updatedAt: NOW - DAY, blank: false, archived: false },
  { id: 's2', title: 'deepseek 弹窗排查', displayTitle: 'deepseek 弹窗排查', updatedAt: NOW - 3 * DAY, blank: false, archived: false },
  { id: 's3', title: 'deepseek 灰度推送', displayTitle: 'deepseek 灰度推送', updatedAt: NOW - 10 * DAY, blank: false, archived: false },
  { id: 's4', title: '旧会话', displayTitle: '旧会话', updatedAt: NOW - 40 * DAY, blank: false, archived: true },
  { id: 's5', title: '', displayTitle: '', updatedAt: NOW, blank: true, archived: false },
]

const WORKSPACES = [
  { workspaceId: 'w1', title: 'BannyLon', sessionIds: ['s1', 's2'] },
  { workspaceId: 'w2', title: '多模型协同', sessionIds: ['s3'] },
]

test('computeResults：空查询给最近的若干条，且不含归档与会话空壳', () => {
  const result = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '', tab: 'all', now: NOW })
  const flat = flattenResults(result)
  assert.equal(flat.length, 3, '空查询只给最近的非归档、非空壳会话')
  assert.equal(flat[0].id, 's1', '最近活动的排第一')
  assert.ok(!flat.some((item) => item.id === 's4'), '归档不能混进「全部」')
  assert.ok(!flat.some((item) => item.id === 's5'), '空会话不出现')
  // 反向：把上限调小，条数必须跟着变
  const tiny = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '', tab: 'all', now: NOW, recentLimit: 1 })
  assert.equal(flattenResults(tiny).length, 1)
})

test('computeResults：归档只在归档分类出现，且标灰', () => {
  const all = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '', tab: 'all', now: NOW })
  assert.ok(!flattenResults(all).some((i) => i.id === 's4'))

  const archived = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '', tab: 'archived', now: NOW })
  const items = flattenResults(archived)
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 's4')
  assert.equal(items[0].archived, true, '必须带归档标记，界面才能标灰说明')
})

test('computeResults：搜「deepseek」只出标题真命中的会话，工作区里别的不沾', () => {
  const result = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: 'deepseek', tab: 'all', now: NOW })
  const ids = flattenResults(result).map((i) => i.id)
  assert.ok(ids.includes('s2') && ids.includes('s3'), '两条标题含 deepseek 的都要出现')
  assert.ok(!ids.includes('s1'), 'BannyLon 工作区里的 s1 标题不含 deepseek，不该被搜出')
})

test('computeResults：工作区名也能命中', () => {
  const result = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '多模型', tab: 'all', now: NOW })
  const flat = flattenResults(result)
  assert.ok(flat.some((i) => i.id === 's3'))
})

test('computeResults：全文命中把摘要贴回同一条，不另起一行', () => {
  const snippets = new Map([['s2', '这里提到了 deepseek 的弹窗问题']])
  const result = computeResults({
    rows: ROWS, workspaces: WORKSPACES, query: '弹窗', tab: 'all', snippets, now: NOW,
  })
  const flat = flattenResults(result)
  const hit = flat.find((i) => i.id === 's2')
  assert.ok(hit !== undefined, '标题里有「弹窗」，本地就能命中')
  assert.equal(flat.filter((i) => i.id === 's2').length, 1, '不能因为两路都命中就出现两次')
})

test('computeResults：全文命中能救回只有正文相关的会话', () => {
  // s3 标题不含「向量」，但正文里有
  const snippets = new Map([['s3', '讨论向量数据库的选型']])
  const result = computeResults({
    rows: ROWS, workspaces: WORKSPACES, query: '向量', tab: 'all', snippets, now: NOW,
  })
  const flat = flattenResults(result)
  assert.ok(flat.some((i) => i.id === 's3'))
})

test('computeResults：会话分类是扁平的，其余按工作区分组并带计数', () => {
  const grouped = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '', tab: 'all', now: NOW })
  assert.equal(grouped.flat, false)
  assert.ok(grouped.groups.length >= 1)
  assert.ok(grouped.groups.every((g) => typeof g.count === 'number' && g.count >= g.items.length))

  const flatTab = computeResults({ rows: ROWS, workspaces: WORKSPACES, query: '', tab: 'sessions', now: NOW })
  assert.equal(flatTab.flat, true)
  assert.equal(flatTab.groups.length, 1, '扁平分类只有一个桶')
})

test('computeResults：超过每组上限时 hasMore 为真，并把多余项截掉', () => {
  const many = Array.from({ length: GROUP_LIMIT + 3 }, (_, i) => ({
    id: `s${i}`, title: `会话 ${i}`, displayTitle: `会话 ${i}`,
    updatedAt: NOW - i * 1000, blank: false, archived: false,
  }))
  const result = computeResults({ rows: many, workspaces: [], query: '', tab: 'all', now: NOW, recentLimit: 100 })
  assert.equal(result.hasMore, true)
  assert.ok(result.groups.every((g) => g.items.length <= GROUP_LIMIT))
  // 反向：条数在阈值内时不能误报 hasMore
  const few = many.slice(0, 2)
  const small = computeResults({ rows: few, workspaces: [], query: '', tab: 'all', now: NOW, recentLimit: 100 })
  assert.equal(small.hasMore, false)
})

test('computeResults：无归属的会话进未分组桶', () => {
  const result = computeResults({ rows: ROWS, workspaces: [], query: '', tab: 'all', now: NOW })
  assert.equal(result.groups.length, 1)
  assert.equal(result.groups[0].key, UNGROUPED_KEY)
})

test('computeResults：空输入不抛，返回空结果', () => {
  for (const input of [undefined, null, {}, { rows: null }]) {
    const result = computeResults(input)
    assert.equal(result.total, 0)
    assert.equal(result.empty, true)
    assert.deepEqual(result.groups, [])
  }
})

/* ───────────────────── 键盘 ───────────────────── */

test('moveSelection：边界停住不循环', () => {
  assert.equal(moveSelection(-1, 1, 5), 0, '没选中时向下从第一条开始')
  assert.equal(moveSelection(-1, -1, 5), 4, '没选中时向上从最后一条开始')
  assert.equal(moveSelection(2, 1, 5), 3)
  assert.equal(moveSelection(4, 1, 5), 4, '到底停住，不回到 0')
  assert.equal(moveSelection(0, -1, 5), 0, '到顶停住，不跳到末尾')
  // 反向：空列表必须是 -1
  assert.equal(moveSelection(0, 1, 0), -1)
  assert.equal(moveSelection(-1, 1, -3), -1)
})

test('shiftTab：左右切换分类且循环', () => {
  assert.equal(shiftTab('all', 1), 'sessions')
  assert.equal(shiftTab('sessions', -1), 'all')
  assert.equal(shiftTab('archived', 1), 'all', '最后一个向右回到第一个')
  assert.equal(shiftTab('all', -1), 'archived', '第一个向左到最后一个')
  // 反向：未知分类回落到第一个，而不是返回 undefined
  assert.equal(shiftTab('不存在', 1, TABS), TABS[0])
  // 反向：传空分类表时用默认表兜底，仍要返回合法分类
  assert.equal(shiftTab('sessions', 1, []), 'workspaces')
})

/* ───────────────────── 时间 ───────────────────── */

test('formatRelativeTime：各档位与边界', () => {
  assert.equal(formatRelativeTime(NOW - 10_000, NOW, true), '刚刚')
  assert.equal(formatRelativeTime(NOW - 5 * 60_000, NOW, true), '5 分钟前')
  assert.equal(formatRelativeTime(NOW - 3 * 3_600_000, NOW, true), '3 小时前')
  assert.equal(formatRelativeTime(NOW - 3 * DAY, NOW, true), '3 天前')
  assert.equal(formatRelativeTime(NOW - 60 * DAY, NOW, true), '2 个月前')
  assert.equal(formatRelativeTime(NOW - 800 * DAY, NOW, true), '2 年前')
  // 英文分支
  assert.equal(formatRelativeTime(NOW - 3 * DAY, NOW, false), '3d ago')
  // 反向：非法时间戳返回空串，而不是 `NaN 天前`
  assert.equal(formatRelativeTime(undefined, NOW, true), '')
  assert.equal(formatRelativeTime(0, NOW, true), '')
  assert.equal(formatRelativeTime(NaN, NOW, true), '')
  // 反向：未来时间不能算出负数
  assert.equal(formatRelativeTime(NOW + 10 * DAY, NOW, true), '刚刚')
})

/* ───────────────────── 文案 ───────────────────── */

test('tabLabels：中英两套都覆盖全部分类', () => {
  for (const zh of [true, false]) {
    const labels = tabLabels(zh)
    for (const tab of TABS) {
      assert.equal(typeof labels[tab], 'string')
      assert.ok(labels[tab].length > 0, `分类 ${tab} 必须有文案`)
    }
  }
  assert.equal(tabLabels(true).all, '全部')
  assert.equal(tabLabels(false).all, 'All')
})

/* ───────────────────── 代码符号分词 ───────────────────── */

test('splitSymbol：拆出 snake_case / camelCase / 点号 / 数字边界', () => {
  assert.deepEqual(splitSymbol('my_var').map((p) => p.text), ['my_var', 'my', 'var'])
  assert.deepEqual(splitSymbol('foo.bar').map((p) => p.text), ['foo.bar', 'foo', 'bar'])
  assert.deepEqual(splitSymbol('camelCase').map((p) => p.text), ['camelCase', 'camel', 'Case'])
  assert.deepEqual(splitSymbol('sha256').map((p) => p.text), ['sha256', 'sha', '256'])
  // 区间要能映射回原文
  const parts = splitSymbol('foo.bar')
  const bar = parts.find((p) => p.text === 'bar')
  assert.equal('foo.bar'.slice(bar.start, bar.end), 'bar')
  // 反向：短于 2 的子词不收，空输入不抛
  assert.deepEqual(splitSymbol('a_b').map((p) => p.text), ['a_b'])
  assert.deepEqual(splitSymbol(''), [])
  assert.deepEqual(splitSymbol(null), [])
})

test('matchText：代码符号子词能命中，且不破坏精确匹配优先', () => {
  const exact = matchText('my_var', 'my_var 定义')
  const sub = matchText('my', 'my_var 定义')
  assert.ok(exact.score > 0 && sub.score > 0, '精确和子词都要命中')

  // 反向：不相关的词不能因为子序列乱命中
  assert.equal(matchText('zz', 'my_var 定义').score, 0)

  // 高亮区间要落在原文内
  for (const [s, e] of sub.ranges) {
    assert.ok(s >= 0 && e <= 'my_var 定义'.length)
  }
  assert.equal(matchText('bar', 'foo.bar 配置').score > 0, true)
})

/* ───────────────────── 时间过滤 ───────────────────── */

test('inTimeRange：滚动窗口按距今天数判断', () => {
  const now = Date.UTC(2026, 11, 3)
  const day = 86_400_000
  assert.equal(inTimeRange(now - 2 * 3600_000, 'today', now), true)
  assert.equal(inTimeRange(now - 3 * day, 'today', now), false)
  assert.equal(inTimeRange(now - 6 * day, 'week', now), true)
  assert.equal(inTimeRange(now - 8 * day, 'week', now), false)
  assert.equal(inTimeRange(now - 200 * day, 'year', now), true)
  // 反向：全部时间不过滤；非法时间戳不出现
  assert.equal(inTimeRange(0, 'any', now), true)
  assert.equal(inTimeRange(0, 'week', now), false)
  assert.equal(inTimeRange(NaN, 'week', now), false)
  assert.equal(inTimeRange(now - day, '不存在', now), true)
  // 未来时间当作最新
  assert.equal(inTimeRange(now + day, 'today', now), true)
})

test('computeResults：时间档位真的过滤会话', () => {
  const now = Date.UTC(2026, 11, 3)
  const day = 86_400_000
  const rows = [
    { id: 'fresh', title: '今天的会话', displayTitle: '今天的会话', updatedAt: now - day, blank: false },
    { id: 'old', title: '两个月前', displayTitle: '两个月前', updatedAt: now - 60 * day, blank: false },
  ]
  const all = computeResults({ rows, query: '', tab: 'all', now, timeRange: 'any' })
  assert.equal(flattenResults(all).length, 2)

  const week = computeResults({ rows, query: '', tab: 'all', now, timeRange: 'week' })
  const ids = flattenResults(week).map((i) => i.id)
  assert.deepEqual(ids, ['fresh'], '7 天内只留新的那条')
  assert.ok(!ids.includes('old'), '反向：两个月前的不该出现')

  const month = computeResults({ rows, query: '', tab: 'all', now, timeRange: 'month' })
  assert.equal(flattenResults(month).length, 1)
})

test('timeRangeLabels：中英两套都覆盖全部档位', () => {
  for (const zh of [true, false]) {
    const labels = timeRangeLabels(zh)
    for (const key of Object.keys(TIME_RANGES)) {
      assert.equal(typeof labels[key], 'string')
      assert.ok(labels[key].length > 0)
    }
  }
  assert.equal(timeRangeLabels(true).any, '全部时间')
  assert.equal(timeRangeLabels(false).any, 'Any time')
})

/* ───────────────────── 精确短语与正则 ───────────────────── */

test('parseSearchQuery：分出短语、正则、普通词', () => {
  const q = parseSearchQuery('"精确 短语" /err.*or/i my_var')
  assert.deepEqual(q.phrases, ['精确 短语'])
  assert.equal(q.regexes.length, 1)
  assert.equal(q.regexes[0].source, 'err.*or')
  assert.equal(q.regexes[0].flags, 'i')
  assert.deepEqual(q.words, ['my_var'])
  // 反向：非法正则降级成普通词，不抛
  const bad = parseSearchQuery('/[/')
  assert.equal(bad.regexes.length, 0)
  assert.equal(bad.words.length, 1)
  assert.deepEqual(parseSearchQuery(''), { phrases: [], regexes: [], words: [] })
})

test('matchText：精确短语必须连续命中', () => {
  const hit = matchText('"精确 短语"', '这里有精确 短语出现')
  assert.ok(hit.score > 0)
  const miss = matchText('"精确 短语"', '这里精确出现短语，但不连续')
  assert.equal(miss.score, 0, '反向：拆开的两个词不该命中短语')
})

test('matchText：正则区分大小写，且区间在原文内', () => {
  const hit = matchText('/Error/i', '有一条 error 日志')
  assert.ok(hit.score > 0, 'i flag 应命中小写')
  const miss = matchText('/Error/', '只有 error 小写')
  assert.equal(miss.score, 0, '反向：不加 i 不该命中小写')
  for (const [s, e] of hit.ranges) {
    assert.ok(s >= 0 && e <= '有一条 error 日志'.length)
  }
})

/* ───────────────────── 语言识别 ───────────────────── */

test('detectLanguage：识别常见语言，且不误标', () => {
  assert.equal(detectLanguage('const x = 1; => foo(a)'), 'JavaScript')
  assert.equal(detectLanguage('def foo(self, x):\n    import os'), 'Python')
  assert.equal(detectLanguage('fn main() { let mut x = 1; }'), 'Rust')
  assert.equal(detectLanguage('SELECT * FROM users WHERE id = 1'), 'SQL')
  assert.equal(detectLanguage('{"name": "test"}'), 'JSON')
  // 反向：普通中文句子不该被标成代码
  assert.equal(detectLanguage('这是一个普通的会话标题'), '')
  assert.equal(detectLanguage(''), '')
  assert.equal(detectLanguage(null), '')
})

/* ───────────────────── 搜索历史与导出 ───────────────────── */

test('pushSearchHistory：最新在前、去重、上限', () => {
  const h = pushSearchHistory(['a', 'b'], 'c')
  assert.deepEqual(h, ['c', 'a', 'b'])
  assert.deepEqual(pushSearchHistory(['a', 'b'], 'a'), ['a', 'b'], '重复查询移到最前但不重复')
  assert.equal(pushSearchHistory([], '   ').length, 0, '反向：空查询不入历史')
  assert.equal(pushSearchHistory(['x'], 'y', 1).length, 1, '上限生效')
})

test('exportResultsMarkdown：导出分组与摘要', () => {
  const results = {
    groups: [
      { label: '工作区A', count: 1, items: [{ displayTitle: '会话1', snippet: '摘要\n换行' }] },
    ],
  }
  const md = exportResultsMarkdown(results)
  assert.ok(md.includes('## 工作区A (1)'))
  assert.ok(md.includes('- 会话1'))
  assert.ok(!md.includes('摘要\n换行'), '换行要被清掉，否则破坏 Markdown 结构')
  assert.ok(md.includes('摘要 换行'))
  assert.ok(exportResultsMarkdown({ groups: [] }).length > 0, '空结果不抛')
})


/* ───────────────────── 拖拽判定 ───────────────────── */

test('shouldDrag：只有按住左键时才允许拖动', () => {
  assert.equal(shouldDrag(true, 1), true, '按下 + 左键按住 = 可以拖')
  assert.equal(shouldDrag(false, 1), false, '没按下 = 不能拖（鼠标移过去不能拖）')
  assert.equal(shouldDrag(true, 0), false, '松开了 = 立刻不能拖')
  assert.equal(shouldDrag(true, 2), false, '右键按住 = 不能拖')
  assert.equal(shouldDrag(true, 3), true, '左键+其他键 = 仍可拖')
  // 反向：丢 pointerup 导致 active 卡 true 时，buttons=0 也必须停
  assert.equal(shouldDrag(true, 0), false, '丢事件兜底：active 卡住也不能拖')
})

/* ───────────────────── 事件定位：seq → 轮次 ───────────────────── */

test('findTurnForSeq：目标事件落在哪一轮', () => {
  const outline = [
    { turn: 1, seq: 2 },
    { turn: 2, seq: 11 },
    { turn: 3, seq: 25 },
  ]
  assert.deepEqual(findTurnForSeq(outline, 2), { turn: 1, seq: 2 }, '正好命中 turn/start')
  assert.deepEqual(findTurnForSeq(outline, 5), { turn: 1, seq: 2 }, '轮内的工具事件归属该轮')
  assert.deepEqual(findTurnForSeq(outline, 10), { turn: 1, seq: 2 }, '下一轮 start 前一位仍属本轮')
  assert.deepEqual(findTurnForSeq(outline, 11), { turn: 2, seq: 11 }, '恰在下一轮 start 归属下一轮')
  assert.deepEqual(findTurnForSeq(outline, 475), { turn: 3, seq: 25 }, '超出最后一条归属最后一轮')
  // 反向：目标在第一条之前 → 无法归属，不能瞎猜。
  assert.equal(findTurnForSeq(outline, 1), null, '早于第一条 turn/start 不归属任何轮')
  assert.equal(findTurnForSeq([], 10), null, '空投影不归属')
  assert.equal(findTurnForSeq(null, 10), null, '投影缺失不归属')
  assert.equal(findTurnForSeq(outline, NaN), null, '非法 seq 不归属')
})

/* ───────────────────── 真数据回归：注入记忆污染 ───────────────────── */

// 以下三条取自 0.4.1 宿主 session-query.sqlite 对 "dsh-npie-hostkit" 的
// 真实 FTS5 highlight + makeSnippet(240) 输出，不是臆造的样本。
const MEM_OLD = '…的Git标签。 - [偏好·12-06] 6 插件同步原则(12-06 定)：GitHub 仓库 BannyLon/dsh-npie-hostkit 是真相源、本地目录是工作副本；habhy 本地改完说一声即由我对比差异、按文件独立 commit 推送；本地落后时以仓库为准拉回本地；每次改完立即同步。 - [事实·12-22] 仅推送…'
const MEM_NEW = '…_facts count="8"> [偏好 · 12-06 · m1782841c] 6 插件同步原则(12-06 定)：GitHub 仓库 BannyLon/dsh-npie-hostkit 是真相源、本地目录是工作副本；habhy 本地改完说一声即由我对比差异、按文件独立 commit 推送…'
const REAL_SNIPPET = '…thub.com/BannyLon"} repo : {"type":"git","url":"git+https://github.com/BannyLon/dsh-npie-hostkit.git"} license : MIT keywords : ["dsh","deepseek-harness","agent-preset","mode","recommend"] dsh.compat: undefined dsh.engines: {"dsh":">=0.1.'

test('isInjectedMemory：两种注入记忆模板都认，真实摘要不误伤', () => {
  assert.equal(isInjectedMemory(MEM_OLD), true, '旧模板 [偏好·日期] 必须识别')
  assert.equal(isInjectedMemory(MEM_NEW), true, '新模板 [偏好 · 日期 · id] 与 _facts 残片必须识别')
  assert.equal(isInjectedMemory(REAL_SNIPPET), false, '含同一关键词的真实摘要不能误判')
  assert.equal(isInjectedMemory(''), false, '空串不抛、不为真')
  assert.equal(isInjectedMemory(undefined), false, '非法输入不抛')
})

test('collectSnippets：注入摘要不入表，同会话只留第一条真实摘要', () => {
  const map = collectSnippets([
    { sessionId: 'fake', snippet: MEM_OLD },
    { sessionId: 'fake', snippet: MEM_NEW },
    { sessionId: 'real', snippet: MEM_OLD },
    { sessionId: 'real', snippet: REAL_SNIPPET },
    { sessionId: 'real', snippet: '重复应忽略' },
    { sessionId: 'empty', snippet: '' },
    { snippet: '缺 id 应忽略' },
    null,
  ])
  assert.equal(map.size, 1, '只有真会话留在表里')
  assert.equal(map.get('real'), REAL_SNIPPET)
  assert.equal(map.has('fake'), false, '仅被注入记忆命中的会话必须彻底消失')
})

test('cleanEventResult：剔除注入事件并重算命中数', () => {
  const out = cleanEventResult({
    items: [
      { seq: 12, type: 'user/message', snippet: MEM_NEW },
      { seq: 26, type: 'tool/result', snippet: REAL_SNIPPET },
      { seq: 30, type: 'user/message', snippet: MEM_OLD },
    ],
    total: 3,
  })
  assert.equal(out.events.length, 1, '两条注入事件要被滤掉')
  assert.equal(out.events[0].seq, 26)
  assert.equal(out.total, 1, '「命中 N 处」不能把注入事件算进去')
  assert.deepEqual(cleanEventResult(null), { events: [], total: 0 }, '空输入不抛')
})

test('clipSnippet：关键词落在前 1/3 可见区，不被单行省略号裁掉', () => {
  const out = clipSnippet(REAL_SNIPPET, 'dsh-npie-hostkit', 120)
  assert.ok(out.text.includes('dsh-npie-hostkit'), '关键词必须在窗口内')
  const at = out.text.indexOf('dsh-npie-hostkit')
  assert.ok(at <= 40, `关键词位置 ${at} 必须落在前 1/3（<=40），否则首行看不到`)
  assert.ok(out.ranges.length >= 1, '高亮区间不能为空')
  // 反向对照：旧口径 half=60 会把关键词推到第 60 字，上面的 <=40 必然红。
})

test('computeResults：注入假命中不排第一，正文真实命中按相关性排序', () => {
  const now = 1_800_000_000_000
  const rows = [
    { id: 'fake', title: '删除旧仓库并恢复启动脚本', updatedAt: now, blank: false },
    { id: 'strong', title: '无关标题', updatedAt: now - 10 * 86_400_000, blank: false },
    { id: 'weak', title: '无关标题二', updatedAt: now - 86_400_000, blank: false },
  ]
  const strong = '…dsh-npie-hostkit 的仓库、dsh-npie-hostkit 的索引、以及 dsh-npie-hostkit 的同步原则…'
  const snippets = new Map([
    ['fake', MEM_OLD],
    ['strong', strong],
    ['weak', '…顺带提到 dsh-npie-hostkit 一次…'],
  ])
  const flat = flattenResults(computeResults({
    rows, workspaces: [], query: 'dsh-npie-hostkit', tab: 'sessions', snippets, now,
  }))
  assert.equal(flat.some((x) => x.id === 'fake'), false, '仅注入命中的会话必须消失')
  assert.equal(flat.length, 2, '两条真实命中的会话都要保留')
  assert.ok(contentRelevance('dsh-npie-hostkit', strong) > contentRelevance('dsh-npie-hostkit', '…顺带提到 dsh-npie-hostkit 一次…'),
    '多次完整命中必须高于擦边一次命中')
  assert.equal(flat[0].id, 'strong', '正文命中次数多的排在前面，不能只按日期')
  assert.equal(flat[0].snippet.includes('dsh-npie-hostkit'), true)
  assert.ok(flat[0].snippet.indexOf('dsh-npie-hostkit') <= 40, '展示摘要里关键词要在首行可见区')
})
