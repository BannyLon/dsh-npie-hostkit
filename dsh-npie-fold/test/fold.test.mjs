/**
 * fold.test.mjs —— 纯函数判据。
 *
 * 这里只验「该不该折 / 折多高 / 文案怎么写」的判断，不验布局（那是 bubble-probe 的活）。
 * 每条断言都配一个反向输入：恒真式的判据（写什么都绿）比没有判据更糟 ——
 * 它会让人以为功能在被保护。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  FOLD_MAX_HEIGHT,
  FOLD_MIN_CHARS,
  FOLD_MIN_HEIGHT,
  FOLD_TOLERANCE,
  FOLD_ATTR,
  OPEN_ATTR,
  TOGGLE_CLASS,
  BUBBLE_SELECTOR,
  CSS,
  foldLimit,
  shouldFold,
  formatChars,
  toggleLabel,
  bubbleFingerprint,
  createOpenMemory,
  isChineseLang,
  detectChineseUi,
  localeActive,
} from '../src/client.js'

test('foldLimit：上限、下限、视口比例三者的夹取顺序', () => {
  // 常规窗口：900 * 0.32 = 288，被 280 上限夹住，约 10 行正文。
  assert.equal(foldLimit(900), FOLD_MAX_HEIGHT)
  // 中等窗口仍按比例走，不直接顶到上限。
  assert.equal(foldLimit(700), 224)
  // 超高窗口：被 FOLD_MAX_HEIGHT 夹住，不会无限放大。
  assert.equal(foldLimit(4000), FOLD_MAX_HEIGHT)
  // 很矮的窗口：被下限托住，否则只剩两三行认不出是哪条消息。
  assert.equal(foldLimit(200), FOLD_MIN_HEIGHT)
  // 异常输入回落 900，而不是 NaN（NaN 会让 max-height 失效、等于没折叠）。
  assert.equal(foldLimit(undefined), FOLD_MAX_HEIGHT)
  assert.equal(foldLimit(0), FOLD_MAX_HEIGHT)
})

test('foldLimit 单调不减：窗口越高，保留的内容越多', () => {
  let previous = 0
  for (const h of [300, 500, 700, 900, 1200, 2000]) {
    const current = foldLimit(h)
    assert.ok(current >= previous, `${h}px 视口得到 ${current}，比更矮窗口的 ${previous} 还小`)
    previous = current
  }
})

test('shouldFold：字符数不够时，再高也不折', () => {
  assert.equal(shouldFold(FOLD_MIN_CHARS - 1, 99999, 900), false)
  // 反向：同样的高度，字符数够了就必须折 —— 证明门槛真的参与判定。
  assert.equal(shouldFold(FOLD_MIN_CHARS, 99999, 900), true)
})

test('shouldFold：高度没超时，字符再多也不折（宽列一行放得下）', () => {
  const limit = foldLimit(900)
  assert.equal(shouldFold(50000, limit, 900), false)
  // 反向：越过容差就必须折。
  assert.equal(shouldFold(50000, limit + FOLD_TOLERANCE + 1, 900), true)
})

test('shouldFold：容差区间内不抖', () => {
  const limit = foldLimit(900)
  assert.equal(shouldFold(FOLD_MIN_CHARS * 2, limit + FOLD_TOLERANCE, 900), false)
  assert.equal(shouldFold(FOLD_MIN_CHARS * 2, limit + FOLD_TOLERANCE + 2, 900), true)
})

test('formatChars：三档分界与两只语言', () => {
  assert.equal(formatChars(320, true), '320 字')
  assert.equal(formatChars(3200, true), '3.2 千字')
  assert.equal(formatChars(32000, true), '3.2 万字')
  assert.equal(formatChars(3200, false), '3.2k chars')
  assert.equal(formatChars(0, true), '0 字')
  // 负数与非法输入不产生 `NaN 字`。
  assert.equal(formatChars(-5, true), '0 字')
  assert.equal(formatChars(undefined, true), '0 字')
})

test('toggleLabel：展开态与折叠态文案不同', () => {
  const closed = toggleLabel(false, 3200, true)
  const open = toggleLabel(true, 3200, true)
  assert.match(closed, /展开全文/)
  assert.match(closed, /3\.2 千字/)
  assert.match(open, /收起/)
  assert.notEqual(closed, open)
  // 英文界面不出现中文
  assert.doesNotMatch(toggleLabel(false, 3200, false), /[\u4e00-\u9fa5]/)
})

test('bubbleFingerprint：同文本同指纹，改一个字就变', () => {
  const make = (text) => ({ textContent: text })
  const a = 'X'.repeat(200)
  const b = 'X'.repeat(199) + 'Y'
  assert.equal(bubbleFingerprint(make(a)), bubbleFingerprint(make(a)))
  assert.notEqual(bubbleFingerprint(make(a)), bubbleFingerprint(make(b)))
  // 空气泡不应把 'undefined' 拼进指纹
  assert.equal(bubbleFingerprint(make('')), '0::')
  assert.equal(bubbleFingerprint(null), '0::')
})

test('createOpenMemory：超过上限淘汰最早的，不无限增长', () => {
  const memory = createOpenMemory(3)
  memory.add('a'); memory.add('b'); memory.add('c'); memory.add('d')
  assert.equal(memory.size, 3)
  assert.equal(memory.has('a'), false, '最早的应被淘汰')
  assert.equal(memory.has('d'), true)
  // 重复 add 不重复计数
  memory.add('d')
  assert.equal(memory.size, 3)
  memory.delete('d')
  assert.equal(memory.has('d'), false)
})

test('detectChineseUi：宿主 locale 优先于 html lang 与 navigator', () => {
  const doc = (lang) => ({ documentElement: { lang } })
  // 启动早期 html lang 还是模板里的 en，但宿主 locale 已经是 zh —— 必须跟 locale。
  assert.equal(detectChineseUi(doc('en'), { language: 'en-US' }, 'zh'), true)
  // 反向：html lang 是中文、宿主明确选了英文 —— 仍跟宿主。
  assert.equal(detectChineseUi(doc('zh-CN'), { language: 'zh-CN' }, 'en'), false)
  // locale 缺席时才看 html lang：英文界面不能被中文系统带偏。
  assert.equal(detectChineseUi(doc('en'), { language: 'zh-CN' }), false)
  assert.equal(detectChineseUi(doc('zh-CN'), { language: 'en-US' }), true)
  // html lang 为空才回落 navigator。
  assert.equal(detectChineseUi(doc(''), { language: 'zh-CN' }), true)
  assert.equal(detectChineseUi(doc(''), { language: 'en-US' }), false)
  assert.equal(detectChineseUi(null, null), false)
})

test('localeActive：读 ctx.locale 快照，缺失时返回空串', () => {
  const ctx = { get: () => ({ getSnapshot: () => ({ active: 'zh' }) }) }
  assert.equal(localeActive(ctx), 'zh')
  assert.equal(localeActive({ get: () => ({ getSnapshot: () => ({}) }) }), '')
  assert.equal(localeActive({ get: () => undefined }), '')
  assert.equal(localeActive(null), '')
})

test('isChineseLang：只认 zh 开头的标记', () => {
  assert.equal(isChineseLang('zh'), true)
  assert.equal(isChineseLang('zh-CN'), true)
  assert.equal(isChineseLang('zh-Hans'), true)
  assert.equal(isChineseLang('en'), false)
  assert.equal(isChineseLang(''), false)
  // 不能把 `zhuang` 这类别的语言当成中文
  assert.equal(isChineseLang('zhuang'), false)
})

test('CSS 与常量一致：选择器不能各写一份', () => {
  assert.ok(CSS.includes(`[data-message-bubble][${FOLD_ATTR}]`), '折叠规则没挂在 FOLD_ATTR 上')
  assert.ok(CSS.includes(`[${OPEN_ATTR}]`), '展开规则没挂在 OPEN_ATTR 上')
  assert.ok(CSS.includes(`.${TOGGLE_CLASS}`), '按钮类名没进样式表')
  assert.ok(CSS.includes('--npie-fold-height'), '高度变量没进样式表')
  assert.ok(CSS.includes('aria-expanded="true"'), 'caret 没跟随按钮状态（写成气泡后代选择器会永远不匹配）')
  // 反向：不许出现写死的宿主哈希类名
  assert.doesNotMatch(CSS, /\.[A-Za-z0-9]+_[a-zA-Z]{4,}/, '样式里出现疑似宿主 CSS Modules 哈希类名')
  assert.equal(BUBBLE_SELECTOR, '[data-message-bubble]')
})

test('CSS 的限高不会被 `overflow: visible` 反噬', () => {
  // 折叠态必须同时给 max-height 与 overflow: hidden；只给前者，内容会溢出覆盖下面
  // 的消息（视觉上"折了但没裁"）。
  const foldBlock = CSS.slice(CSS.indexOf(`[data-message-bubble][${FOLD_ATTR}] {`))
  const block = foldBlock.slice(0, foldBlock.indexOf('}'))
  assert.match(block, /max-height:/)
  assert.match(block, /overflow:\s*hidden/)
})
