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

import {
  GROUP_LIMIT,
  RECENT_LIMIT,
  computeResults,
  formatRelativeTime,
  moveSelection,
  shiftTab,
  shouldDrag,
  tabLabels,
  TABS,
  TIME_RANGES,
  timeRangeLabels,
  SEARCH_HISTORY_KEY,
  pushSearchHistory,
  exportResultsMarkdown,
  cleanEventResult,
  clipSnippet,
} from './core.js'

/** 宿主数据订阅的兜底。 */
const EMPTY_ROWS = []
const EMPTY_WORKSPACES = []
const EMPTY_SNIPPETS = new Map()

/** 焦点陷阱的选择器：面板里所有可聚焦元素。 */
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'

/* ────────────────────── 样式 ────────────────────── */

/** 全量样式文本。只注入一次，插件卸载时移除。 */
export const STYLE_TEXT = `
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
export function highlight(h, text, ranges) {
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
export function createSearchPanel(React) {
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
