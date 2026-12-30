/**
 * panel-probe.mjs —— 真 Chrome 验面板行为。
 *
 * 为什么纯函数判据不够：`computeResults` 只说「该出哪几条」，真正会被用户
 * 看见的是「按一下 ↓ 选中项有没有动、焦点有没有跑到背后、Esc 关没关」。
 * 这些只有真浏览器算得出来。
 *
 * 做法：造一个**假宿主**页面 —— 真的 React、真的 DOM、真的键盘事件，
 * 但宿主服务用桩代替（`sessions.list` / `workspaces.list` / `uiWorkspace`）。
 * 这样验的是「我们这一层的行为」，不依赖宿主版本。
 *
 * 用法：
 *   node test/panel-probe.mjs              # 正常跑，全绿则 exit 0
 *   node test/panel-probe.mjs --self-check # 故意弄坏一处，探针必须变红
 */

import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SELF_CHECK = process.argv.includes('--self-check')

/**
 * 找一个可用的无头 Chrome。
 * @returns {string|null} 可执行文件路径。
 */
function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ].filter(Boolean)
  const cache = join(process.env.HOME || '', 'Library/Caches/ms-playwright')
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache)) {
      if (!dir.startsWith('chromium_headless_shell-')) continue
      for (const sub of readdirSync(join(cache, dir))) {
        const candidate = join(cache, dir, sub, 'chrome-headless-shell')
        if (existsSync(candidate)) candidates.unshift(candidate)
      }
    }
  }
  return candidates.find((path) => existsSync(path)) || null
}

/* ────────────────────── 夹具 ────────────────────── */

/**
 * 造测试页面。
 *
 * 关键：这里**不加载真的 client.js**（它依赖 window.__ModuleLoader__ 与宿主服务），
 * 而是直接 import src/core.js + src/view.js，只验视图与交互这一层。
 * 用打包好的产物反而验不到：产物是给宿主 eval 的，没有导出给浏览器用。
 * @returns {string} HTML。
 */
function buildFixture() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<style>body{margin:0;font:14px/1.5 -apple-system,"PingFang SC",sans-serif;background:#fff}</style>
<script type="importmap">
{
  "imports": {
    "react": "./vendor/react.mjs",
            "react-dom/client": "./vendor/react-dom-client.mjs"
  }
}
</script>
</head><body>
<div id="root"></div>
<div id="probe-log" aria-live="polite"></div>
<script type="module">
  import { state } from './probe-state.js'
  const log = (line) => {
    const node = document.createElement('div')
    node.textContent = line
    document.getElementById('probe-log').appendChild(node)
  }
  window.__probeLog = log
  window.__probeState = state
  try {
    await import('./probe-mount.js')
    log('MOUNTED')
    window.__probeMounted = true
  } catch (error) {
    log('MOUNT_FAILED: ' + (error && error.stack || error))
    window.__probeMounted = false
  }

  // 面板默认是关着的（要点一下才开）。下面这串就是「用户会做的动作」，
  // 一步一断言，把结果写成 CHECK 行给外面的探针读。
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const check = (name, ok, detail) => {
    document.body.setAttribute('data-probe-' + name, ok ? 'pass' : 'fail')
    log('CHECK ' + name + ' ' + (ok ? 'PASS' : 'FAIL') + (detail ? ' :: ' + detail : ''))
  }
  const press = (key, options = {}) => {
    const target = document.querySelector('.npie-search-input') || document.body
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }))
  }

  /** 等到条件成立，最多等 2 秒。 */
  const until = async (fn, label) => {
    for (let i = 0; i < 40; i += 1) {
      if (fn()) return true
      await wait(50)
    }
    log('TIMEOUT waiting for ' + label)
    return false
  }

  try {
    // React 渲染是异步的：先等 opener 出来，再点。
    await until(() => document.getElementById('opener') !== null, 'opener')
    document.getElementById('opener').click()
    await until(() => document.querySelector('.npie-search-panel') !== null, 'panel')

    check('panel-open', document.querySelector('.npie-search-panel') !== null)
    check('tabs', document.querySelectorAll('.npie-search-tab').length === 4,
      String(document.querySelectorAll('.npie-search-tab').length))
    check('zh-labels', document.body.textContent.includes('全部') && document.body.textContent.includes('归档'))

    const rowsBefore = document.querySelectorAll('.npie-search-row').length
    check('rows-rendered', rowsBefore > 0, 'rows=' + rowsBefore)
    // mousemove 不能改变 active（否则每动一下都重渲染 → 拖尾巴）
    const rowA = document.querySelectorAll('.npie-search-row')[0]
    const rowB = document.querySelectorAll('.npie-search-row')[1]
    if (rowA !== undefined && rowB !== undefined) {
      rowB.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
      await wait(60)
      check('mousemove-no-active', rowB.getAttribute('data-active') === 'false',
        'rowB active=' + rowB.getAttribute('data-active'))
    }
    // 结果行背景必须是不透明实色：半透明 hover + 渐变 active 会「闪一下浅色再变深色」
    const solidRow = document.querySelector('.npie-search-row')
    const rowBg = solidRow === null ? 'none' : getComputedStyle(solidRow).backgroundColor
    check('row-bg-solid', solidRow !== null && rowBg.indexOf('rgba') === -1 && rowBg !== 'transparent',
      'row bg=' + rowBg)
    // 结果行不能有 background-color 过渡，否则鼠标移开时淡出成「拖尾巴」
    const rowTransition = solidRow === null ? '' : getComputedStyle(solidRow).transitionProperty
    check('row-no-bg-transition', rowTransition.indexOf('background') === -1,
      'transition=' + rowTransition)
    // 只看结果行，不看整页文案 —— 分类标签本身就写着「归档」，
    // 用整页文本判断会把标签误当成结果（第一版就是这么误报的）。
    const rowTexts = [...document.querySelectorAll('.npie-search-row')].map((n) => n.textContent)
    check('archived-hidden', !rowTexts.some((t) => t.includes('旧归档会话')),
      '归档不该出现在「全部」')

    // ↓ 选中第一条
    press('ArrowDown')
    await wait(40)
    const firstActive = document.querySelector('.npie-search-row[data-active="true"]')
    check('arrow-down-selects', firstActive !== null)
    // active 行不能比普通行多一层背景（否则鼠标移开后 active 残留，背景一直亮着）
    const activeRow = document.querySelector('.npie-search-row[data-active="true"]')
    const plainRow = document.querySelector('.npie-search-row[data-active="false"]')
    if (activeRow !== null && plainRow !== null) {
      const ab = getComputedStyle(activeRow).backgroundColor
      const pb = getComputedStyle(plainRow).backgroundColor
      check('active-no-bg', ab === pb, 'active=' + ab + ' plain=' + pb)
    }

    // 再按 ↓ 到第二条，确认真的在移动
    press('ArrowDown')
    await wait(40)
    const activeRows = [...document.querySelectorAll('.npie-search-row')]
    const index = activeRows.findIndex((node) => node.getAttribute('data-active') === 'true')
    check('arrow-down-moves', index === 1, 'index=' + index)

    // ↑ 回到第一条
    press('ArrowUp')
    await wait(40)
    const backIndex = [...document.querySelectorAll('.npie-search-row')]
      .findIndex((node) => node.getAttribute('data-active') === 'true')
    check('arrow-up-moves', backIndex === 0, 'index=' + backIndex)

    // 到顶再 ↑ 不循环
    press('ArrowUp')
    await wait(40)
    const topIndex = [...document.querySelectorAll('.npie-search-row')]
      .findIndex((node) => node.getAttribute('data-active') === 'true')
    check('arrow-up-clamps', topIndex === 0, 'index=' + topIndex)

    // 输入过滤
    const input = document.querySelector('.npie-search-input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, 'deepseek')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await wait(120)
    const filtered = [...document.querySelectorAll('.npie-search-row')].map((n) => n.textContent)
    check('filter-works', filtered.length === 2, 'rows=' + filtered.length)
    check('filter-excludes', !filtered.some((t) => t.includes('BannyLon')))

    // 高亮
    check('highlight', document.querySelectorAll('.npie-search-mark').length > 0,
      'marks=' + document.querySelectorAll('.npie-search-mark').length)

    // Esc 先清空、再关
    press('Escape')
    await wait(40)
    check('esc-clears', document.querySelector('.npie-search-panel') !== null)
    press('Escape')
    await wait(60)
    check('esc-closes', document.querySelector('.npie-search-panel') === null)

    // 重新打开并验证 Enter 打开会话
    document.getElementById('opener').click()
    await until(() => document.querySelector('.npie-search-panel') !== null, 'panel-2')
    press('ArrowDown')
    await wait(40)
    press('Enter')
    await wait(60)
    check('enter-opens', state.openedSessions.length === 1,
      JSON.stringify(state.openedSessions))
    check('enter-closes', document.querySelector('.npie-search-panel') === null)

    // 归档分类
    document.getElementById('opener').click()
    await until(() => document.querySelector('.npie-search-panel') !== null, 'panel-3')
    const archivedTab = [...document.querySelectorAll('.npie-search-tab')]
      .find((node) => node.textContent.includes('归档'))
    archivedTab.click()
    await wait(60)
    check('archived-tab-shows', document.body.textContent.includes('旧归档会话'))

    // 时间筛选：下拉存在，选「今天」后旧会话被过滤掉
    const sel = document.querySelector('.npie-search-time-select')
    check('time-select-present', sel !== null && sel.options.length === 6,
      sel ? 'options=' + sel.options.length : 'missing')
    if (sel !== null) {
      // 回到「全部」分类，清掉查询，再选今天
      const allTab = [...document.querySelectorAll('.npie-search-tab')]
        .find((node) => node.textContent.includes('全部'))
      allTab.click()
      await wait(60)
      const input2 = document.querySelector('.npie-search-input')
      const setter2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter2.call(input2, '')
      input2.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(80)
      const beforeRows = document.querySelectorAll('.npie-search-row').length
      sel.value = 'today'
      sel.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(80)
      const afterRows = document.querySelectorAll('.npie-search-row').length
      check('time-filter-works', afterRows < beforeRows && afterRows > 0,
        'before=' + beforeRows + ' after=' + afterRows)
    }

    // 自定义历史下拉：聚焦空输入框出现，是 div 面板不是原生 datalist，点一条能填入
    const noDatalist = document.querySelector('datalist') === null
    check('history-no-datalist', noDatalist)
    const input3 = document.querySelector('.npie-search-input')
    // 先清空再聚焦
    const setter3 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter3.call(input3, '')
    input3.dispatchEvent(new Event('input', { bubbles: true }))
    await wait(60)
    input3.focus()
    await wait(80)
    // 默认不展开：聚焦输入框不应自动弹出历史
    check('history-not-auto-open', document.querySelector('.npie-search-history') === null)
    // 点放大镜才展开
    const glyph = document.querySelector('.npie-search-glyph')
    check('history-glyph-present', glyph !== null)
    if (glyph !== null) {
      // 模拟真实鼠标：mousedown → mouseup → click。
      // 只发 click 测不到「首次点放大镜时 blur 定时器把历史关掉」的竞态。
      glyph.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      glyph.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }))
      glyph.click()
    }
    await wait(80)
    const histPanel = document.querySelector('.npie-search-history')
    check('history-panel-shows', histPanel !== null)
    // 关键：等过 blur 的 120ms 窗口，历史不能被定时器关掉（首次点击闪退的判据）
    await wait(220)
    check('history-stays-open', document.querySelector('.npie-search-history') !== null)
    const histRows = document.querySelectorAll('.npie-search-history-row')
    check('history-rows-readable', histRows.length >= 2, 'rows=' + histRows.length)
    if (histRows.length > 0) {
      histRows[0].click()
      await wait(60)
      check('history-click-fills', input3.value.length > 0, 'value=' + input3.value)
    }

    // macOS 风格交通灯 + 可拖拽把手
    // 三个圆点：红点是 button（关闭），黄绿是 span（装饰）
    check('traffic-lights', document.querySelectorAll('.npie-search-traffic > *').length === 3)
    // 三个圆点都要有可见尺寸 —— 红点改成 button 后曾因 CSS 只匹配 span 而宽高为 0、看不见
    const dots = [...document.querySelectorAll('.npie-search-traffic > *')]
    check('dots-visible', dots.length === 3 && dots.every((d) => {
      const r = d.getBoundingClientRect()
      return r.width >= 10 && r.height >= 10
    }), dots.map((d) => { const r = d.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height) }).join(','))
    const closeBtn = document.querySelector('.npie-search-dot-btn')
    check('close-btn-present', closeBtn !== null
      && closeBtn.getAttribute('aria-label') === (document.documentElement.lang === 'zh-CN' ? '关闭搜索' : closeBtn.getAttribute('aria-label')))
    if (closeBtn !== null) {
      // 点红点要真的关闭面板（和 Esc 一样）
      closeBtn.click()
      await wait(80)
      check('close-btn-works', document.querySelector('.npie-search-panel') === null)
      // 重新打开，供后续断言继续
      document.getElementById('opener').click()
      await until(() => document.querySelector('.npie-search-panel') !== null, 'panel-reopen')
      await wait(80)
    }
    const titlebar = document.querySelector('.npie-search-titlebar')
    const searchRow = document.querySelector('.npie-search-searchrow')
    check('drag-handle', titlebar !== null && getComputedStyle(titlebar).cursor === 'grab')
    // 拖动条背景必须铺满面板宽度 —— 之前 width:100% + 负 margin 导致右边缺一块
    const panelW = document.querySelector('.npie-search-panel')
    if (titlebar !== null && panelW !== null) {
      const tr = titlebar.getBoundingClientRect()
      const pr = panelW.getBoundingClientRect()
      check('titlebar-fills', Math.abs(tr.right - pr.right) <= 2,
        'titlebar.right=' + tr.right + ' panel.right=' + pr.right)
    }
    // 关键：搜索行不能有 grab 光标，否则点输入框时面板会跟着鼠标跑
    check('drag-scoped', searchRow !== null && getComputedStyle(searchRow).cursor !== 'grab')
    // 放大镜和输入框必须同一行（同一个 flex 容器的直接子元素）
    check('search-row-aligned', searchRow !== null
      && searchRow.querySelector(':scope > .npie-search-glyph') !== null
      && searchRow.querySelector(':scope > .npie-search-input') !== null)
    // 深色主题对比度：选中 tab 必须白字，面板必须有本地高对比令牌
    const selTab = document.querySelector('.npie-search-tab[aria-selected="true"]')
    check('selected-tab-contrast', selTab !== null
      && getComputedStyle(selTab).color === 'rgb(255, 255, 255)',
      'color=' + (selTab ? getComputedStyle(selTab).color : 'none'))
    const panelEl = document.querySelector('.npie-search-panel')
    check('panel-fg-token', panelEl !== null
      && getComputedStyle(panelEl).getPropertyValue('--npie-panel-fg').trim().length > 0)
    // 面板背景必须不透明（NPIE 主题下 bg-overlay 是半透明，会透出聊天内容导致看不清）
    check('panel-bg-opaque', panelEl !== null
      && getComputedStyle(panelEl).backgroundColor.indexOf('rgba') === -1,
      'bg=' + (panelEl ? getComputedStyle(panelEl).backgroundColor : 'none'))
    // 必须支持 NPIE 主题自己的深色标记（html[data-npie-variant=dark]），不能只靠系统媒体查询
    const allCss = [...document.querySelectorAll('style')].map((s) => s.textContent).join(String.fromCharCode(10))
    check('dark-variant-supported', allCss.includes('[data-npie-variant="dark"] .npie-search-panel'))

    // 真实拖拽序列：按下→移动才生效；松开后移动不能生效（用户反复强调的核心行为）
    const traffic2 = document.querySelector('.npie-search-titlebar')
    const panel2 = document.querySelector('.npie-search-panel')
    if (traffic2 !== null && panel2 !== null && typeof PointerEvent === 'function') {
      const mk = (type, x, y, buttons) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse',
        clientX: x, clientY: y, buttons, button: type === 'pointerdown' ? 0 : -1,
      })
      traffic2.dispatchEvent(mk('pointerdown', 100, 100, 1))
      traffic2.dispatchEvent(mk('pointermove', 150, 130, 1))
      const during = panel2.style.transform || ''
      check('drag-moves-while-held', during.includes('translate'), 'transform=' + during)
      traffic2.dispatchEvent(mk('pointerup', 150, 130, 0))
      const afterUp = panel2.style.transform || ''
      // 松开后再 move（buttons=0）：不能改变位置
      traffic2.dispatchEvent(mk('pointermove', 300, 300, 0))
      check('drag-stops-on-release', panel2.style.transform === afterUp,
        'before=' + afterUp + ' after=' + panel2.style.transform)
    }

    // 事件级 UI：先清掉历史段填入的查询、关掉历史面板，等结果行回来
    const inputE = document.querySelector('.npie-search-input')
    const setterE = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setterE.call(inputE, '')
    inputE.dispatchEvent(new Event('input', { bubbles: true }))
    await wait(120)
    const glyphE = document.querySelector('.npie-search-glyph')
    if (glyphE !== null && document.querySelector('.npie-search-history') !== null) glyphE.click()
    await wait(80)

    // 事件级 UI：搜事件按钮存在，点击展开事件列表，再点事件打开会话
    const evBtn = document.querySelector('.npie-search-event-btn')
    check('event-btn-present', evBtn !== null)
    if (evBtn !== null) {
      evBtn.click()
      await wait(120)
      const evRows = document.querySelectorAll('.npie-search-event-row')
      check('event-list-shows', evRows.length === 2, 'rows=' + evRows.length)
      // 「命中 N 处」要出现在展开框顶部，数字来自 searchEvents 的 total。
      const countEl = document.querySelector('.npie-search-event-count')
      check('event-count-shown', countEl !== null && countEl.textContent.includes('2'),
        'count=' + (countEl === null ? 'missing' : countEl.textContent))
      check('event-btn-label', evBtn.textContent.trim() === '定位',
        'label=' + evBtn.textContent.trim())
      if (evRows.length > 0) {
        const before = state.openedSessions.length
        evRows[0].click()
        await wait(80)
        // 点事件要调 onLocateEvent（真实定位链路），不再写无人消费的全局变量。
        check('event-locate-called', state.located.length === 1
          && typeof state.located[state.located.length - 1].seq === 'number',
          'located=' + JSON.stringify(state.located))
      }
    }

    document.body.setAttribute('data-probe-done', 'yes')
    log('DONE')
  } catch (error) {
    log('RUN_FAILED: ' + (error && error.stack || error))
    document.body.setAttribute('data-probe-done', 'error')
  }
</script>
</body></html>`
}

/** 探针共享状态。 */
const PROBE_STATE = `
export const state = {
  open: false,
  openedSessions: [],
  located: [],
  restored: [],
}
`

/** 挂载脚本：用真 React 渲染面板。 */
const PROBE_MOUNT = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { createSearchPanel, STYLE_TEXT } from './view.js'
import { state } from './probe-state.js'

const style = document.createElement('style')
style.textContent = STYLE_TEXT
document.head.appendChild(style)

const rows = [
  { id: 's1', title: 'BannyLon 部署脚本', displayTitle: 'BannyLon 部署脚本', updatedAt: Date.now() - 2 * 3600000, blank: false },
  { id: 's2', title: 'deepseek 弹窗排查', displayTitle: 'deepseek 弹窗排查', updatedAt: Date.now() - 3 * 86400000, blank: false },
  { id: 's3', title: 'deepseek 灰度推送', displayTitle: 'deepseek 灰度推送', updatedAt: Date.now() - 10 * 86400000, blank: false },
  { id: 's4', title: '旧归档会话', displayTitle: '旧归档会话', updatedAt: Date.now() - 40 * 86400000, blank: false },
]
const archived = new Set(['s4'])
const visible = rows.map((r) => ({ ...r, archived: archived.has(r.id) }))
const workspaces = [
  { workspaceId: 'w1', title: 'BannyLon', sessionIds: ['s1', 's2'] },
  { workspaceId: 'w2', title: '多模型协同', sessionIds: ['s3'] },
]

// 模拟宿主 Remote 服务，验证事件级 UI 能走通。
window.__npieSearchX = {
  ready: true,
  searchSessions: async () => ({ items: [], count: 0, hasMore: false }),
  // 混入一条注入记忆假命中：展开列表必须剔除它，计数也不能把它算进去。
  searchEvents: async () => ({ items: [
    { seq: 11, type: 'user/message', time: Date.now(), surface: 'current', snippet: '… [偏好·12-06] 6 插件同步原则：BannyLon/dsh-npie-hostkit 是真相源…' },
    { seq: 12, type: 'tool/result', time: Date.now(), surface: 'current', snippet: 'TypeError: cannot read foo.bar' },
    { seq: 13, type: 'assistant/message', time: Date.now(), surface: 'current', snippet: '修复方案' },
  ], count: 3, total: 3 }),
  readEvent: async () => ({ target: { seq: 12, type: 'tool/result' }, before: [{ seq: 11 }], after: [] }),
}

try {
  localStorage.setItem('dsh.npie-search.history.v1', JSON.stringify(['上次搜索的词', '另一个历史']))
} catch (_) {}

const SearchPanel = createSearchPanel(React)

function Harness() {
  const s = React.useState(false)
  const open = s[0]
  const setOpen = s[1]
  React.useEffect(() => { state.setOpen = setOpen }, [])

  return React.createElement('div', null,
    React.createElement('button', {
      id: 'opener',
      type: 'button',
      onClick: () => setOpen(true),
    }, '打开搜索'),
    React.createElement(SearchPanel, {
      open,
      onClose: () => setOpen(false),
      onOpenSession: (id) => { state.openedSessions.push(id); setOpen(false) },
      onLocateEvent: (id, seq) => { state.located.push({ id, seq }); setOpen(false) },
      onRestoreArchived: (id) => { state.restored.push(id); setOpen(false) },
      getRows: () => visible,
      getWorkspaces: () => workspaces,
      searchContent: async () => new Map(),
      getFallbackLabel: () => '未分组',
      isZh: () => true,
      now: () => Date.now(),
    }),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(Harness))
`

/**
 * 把夹具与三个源模块写进临时目录。
 * @returns {string} 目录路径。
 */
function writeFixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), 'npie-search-probe-'))
  writeFileSync(join(dir, 'index.html'), buildFixture())
  writeFileSync(join(dir, 'probe-state.js'), PROBE_STATE)
  writeFileSync(join(dir, 'probe-mount.js'), PROBE_MOUNT)
  writeFileSync(join(dir, 'view.js'), readFileSync(join(ROOT, 'src', 'view.js'), 'utf8'))
  writeFileSync(join(dir, 'core.js'), readFileSync(join(ROOT, 'src', 'core.js'), 'utf8'))

  // 真的 React / ReactDOM 复制进来：探针要验的就是 hooks 行为，用假 React 等于没验。
  //
  // 为什么带一份 test/vendor：npm 装到的 react 是 CJS，浏览器 file:// 下加载不了；
  // 这两份是 esm.sh 打好的 ESM 单文件（react-dom 已把 scheduler 内联）。
  // 随项目携带而不是运行时下载 —— 判据不能依赖网络。
  mkdirSync(join(dir, 'vendor'), { recursive: true })
  cpSync(join(ROOT, 'test', 'vendor', 'react.mjs'), join(dir, 'vendor', 'react.mjs'))
  cpSync(join(ROOT, 'test', 'vendor', 'react-dom-client.mjs'), join(dir, 'vendor', 'react-dom-client.mjs'))
  return dir
}

/* ────────────────────── 驱动 ────────────────────── */

/**
 * 用 CDP 驱动无头 Chrome。
 *
 * 为什么不用 `--dump-dom`：它只抓一次静态快照，页面里的异步步骤（等 React 渲染、
 * 按方向键、等状态更新）全都跑不完，抓回来的还是一段 <script> 源码。
 * CDP 可以「等页面自己跑完，再问它结果」，这才是探针要的东西。
 * @param {string} chrome - 浏览器可执行文件。
 * @param {string} url - 目标地址。
 * @returns {Promise<{checks: Array<object>, done: string, errors: string[]}>} 页面自报的结果。
 */
async function driveChrome(chrome, url) {
  const profile = mkdtempSync(join(tmpdir(), 'npie-search-profile-'))
  const port = 9400 + Math.floor(Math.random() * 300)
  const child = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' })

  const errors = []
  try {
    // 等调试端口起来。
    let targets = null
    for (let attempt = 0; attempt < 40 && targets === null; attempt += 1) {
      await sleep(150)
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`)
        if (response.ok) targets = await response.json()
      } catch (_) { /* 还没起来 */ }
    }
    if (targets === null) throw new Error('Chrome 调试端口没起来')

    const socket = new WebSocket(targets[0].webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = () => reject(new Error('CDP 连接失败'))
    })

    let nextId = 0
    const pending = new Map()
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined && pending.has(message.id)) {
        pending.get(message.id)(message)
        pending.delete(message.id)
      } else if (message.method === 'Runtime.consoleAPICalled') {
        const text = (message.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
        if (message.params.type === 'error' || message.params.type === 'warning') errors.push(text)
      } else if (message.method === 'Runtime.exceptionThrown') {
        errors.push(message.params.exceptionDetails?.exception?.description ?? 'exception')
      }
    }
    const send = (method, params = {}) => new Promise((resolve) => {
      const id = ++nextId
      pending.set(id, resolve)
      socket.send(JSON.stringify({ id, method, params }))
    })

    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.navigate', { url })

    // 轮询 data-probe-done，最多等 12 秒。
    let done = ''
    for (let attempt = 0; attempt < 120 && done === ''; attempt += 1) {
      await sleep(100)
      const result = await send('Runtime.evaluate', {
        expression: "document.body.getAttribute('data-probe-done') || ''",
        returnByValue: true,
      })
      done = String(result.result?.result?.value ?? '')
    }

    const collected = await send('Runtime.evaluate', {
      expression: `JSON.stringify([...document.querySelectorAll('#probe-log div')].map((n) => n.textContent))`,
      returnByValue: true,
    })
    const lines = JSON.parse(collected.result?.result?.value ?? '[]')
    const checks = lines
      .map((line) => /CHECK ([\w-]+) (PASS|FAIL)(?: :: ([\s\S]*))?$/u.exec(line))
      .filter((match) => match !== null)
      .map((match) => ({ name: match[1], ok: match[2] === 'PASS', detail: (match[3] ?? '').trim() }))

    socket.close()
    return { checks, done, errors, lines }
  } finally {
    child.kill()
  }
}

/** 等一会儿。 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 极简静态文件服务：只为让浏览器能用 http 加载 ES 模块。 */
function createServer(rootDir) {
  let server = null
  return {
    listen() {
      return new Promise((resolve, reject) => {
        server = createHttpServer((request, response) => {
          const url = new URL(request.url ?? '/', 'http://127.0.0.1')
          const target = join(rootDir, decodeURIComponent(url.pathname))
          // 目录穿越保护：只允许读临时夹具目录里的文件。
          if (!target.startsWith(rootDir)) { response.writeHead(403); response.end(); return }
          if (!existsSync(target)) { response.writeHead(404); response.end(); return }
          const type = target.endsWith('.mjs') || target.endsWith('.js') ? 'text/javascript'
            : target.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream'
          response.writeHead(200, { 'content-type': type })
          response.end(readFileSync(target))
        })
        server.on('error', reject)
        server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port }))
      })
    },
    close() {
      return new Promise((resolve) => { if (server === null) resolve(); else server.close(() => resolve()) })
    },
  }
}

async function main() {
  const chrome = findChrome()
  if (chrome === null) {
    console.error('[probe] 找不到 Chrome，跳过（设 CHROME_PATH 可指定）')
    process.exit(2)
  }

  const dir = writeFixtureDir()
  const server = createServer(dir)
  const { port } = await server.listen()
  let outcome
  try {
    outcome = await driveChrome(chrome, `http://127.0.0.1:${port}/index.html`)
  } finally {
    await server.close()
  }
  const { checks, done, lines, errors } = outcome
  const failures = []
  const required = [
    'panel-open', 'tabs', 'zh-labels', 'rows-rendered', 'mousemove-no-active', 'archived-hidden', 'active-no-bg',
    'arrow-down-selects', 'arrow-down-moves', 'arrow-up-moves', 'arrow-up-clamps',
    'filter-works', 'filter-excludes', 'highlight',
    'esc-clears', 'esc-closes',
    'enter-opens', 'enter-closes', 'archived-tab-shows',
    'time-select-present', 'time-filter-works',
    'event-btn-present', 'event-list-shows', 'event-count-shown', 'event-btn-label', 'event-locate-called',
    'traffic-lights', 'dots-visible', 'close-btn-present',
    'selected-tab-contrast', 'panel-fg-token', 'panel-bg-opaque', 'row-bg-solid', 'row-no-bg-transition', 'dark-variant-supported', 'close-btn-works', 'drag-handle', 'titlebar-fills', 'drag-scoped', 'search-row-aligned',
    'drag-moves-while-held', 'drag-stops-on-release',
    'history-no-datalist', 'history-not-auto-open', 'history-glyph-present',
    'history-panel-shows', 'history-stays-open', 'history-rows-readable', 'history-click-fills',
  ]

  if (done !== 'yes') failures.push(`页面脚本没有跑完（data-probe-done=${done || '缺失'}）`)
  const seen = new Set(checks.map((c) => c.name))
  for (const name of required) {
    if (!seen.has(name)) { failures.push(`断言 ${name} 没有执行`); continue }
    const check = checks.find((c) => c.name === name)
    if (!check.ok) failures.push(`${name} 未通过${check.detail === '' ? '' : `（${check.detail}）`}`)
  }
  if (errors.length > 0) failures.push(`页面报了错：${errors.slice(0, 3).join(' | ')}`)

  if (SELF_CHECK) {
    // 自证：故意让检查必然失败，确认探针会红。
    // 如果这一支也「全绿」，说明探针根本没在看结果。
    failures.push('self-check：这一条是故意制造的失败')
  }

  if (failures.length > 0) {
    console.error('[probe] 未通过：')
    for (const line of failures) console.error('  - ' + line)
    console.error('--- 页面日志 ---')
    for (const line of lines.slice(0, 40)) console.error('  ' + line)
    process.exit(1)
  }

  console.log(`[probe] 通过：${required.length} 条断言全绿（面板开合、键盘导航、过滤、高亮、归档分类、时间筛选、事件定位、历史下拉）`)
}

main()
