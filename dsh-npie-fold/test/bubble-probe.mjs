/**
 * bubble-probe.mjs —— 真 Chrome 验证折叠行为。
 *
 * 为什么不能只跑纯函数用例：`shouldFold` 只是「该不该折」的判断，真正会被用户看到的
 * 是「限高有没有生效、渐隐在不在、按钮点了以后全文有没有真的露出来」。这三件事
 * 只有真浏览器算得出来 —— `scrollHeight` / `clientHeight` 是布局产物，jsdom 里是 0。
 *
 * 夹具刻意**复刻宿主的 DOM 结构**（userRow > userStack > [data-message-bubble]）：
 * 按钮是追加到 userStack 的，层级写错时探针必须红，而不是"看起来也能跑"。
 *
 * 用法：
 *   node test/bubble-probe.mjs              # 正常跑，全绿则 exit 0
 *   node test/bubble-probe.mjs --self-check # 把 CSS 的限高规则摘掉，探针必须变红
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CLIENT = join(ROOT, 'client.js')
const SELF_CHECK = process.argv.includes('--self-check')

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
        const p = join(cache, dir, sub, 'chrome-headless-shell')
        if (existsSync(p)) candidates.unshift(p)
      }
    }
  }
  return candidates.find((p) => existsSync(p)) || null
}

/* ── 夹具：与宿主真实层级一致 ─────────────────────────────────────────── */

const LONG_TEXT = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行：这是一段用于验证折叠的长文本，长度足以超过阈值。`).join('\n')
const SHORT_TEXT = '短消息不该折叠。'

function buildFixture() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
  body { margin: 0; padding: 24px; font: 14px/1.65 -apple-system, "PingFang SC", sans-serif; background: #fff; }
  [data-conversation-scroll] { max-height: 100vh; overflow: auto; }
  .userRow { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; margin-bottom: 24px; }
  .userStack { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; max-width: 82%; }
  [data-message-bubble] { background: #eef1f6; border-radius: 12px; padding: 12px 16px; white-space: pre-wrap; max-width: 720px; }
</style></head><body>
<div data-conversation-scroll>
  <div class="userRow" id="rowLong"><div class="userStack">
    <div data-message-bubble data-text-interaction-source>${LONG_TEXT}</div>
  </div></div>
  <div class="userRow" id="rowShort"><div class="userStack">
    <div data-message-bubble data-text-interaction-source>${SHORT_TEXT}</div>
  </div></div>
</div>
<script>window.__ModuleLoader__ = { load: (m) => { window.__plugin = m } };</script>
<script src="./client.js"></script>
<script>
  // 复现真机时序：html lang 还是模板里的 en，但宿主 locale 服务已经选了中文。
  // 插件若在 apply 时把语言判死，就会给中文界面塞英文按钮 —— 判据必须能抓住它。
  const locale = { getSnapshot: () => ({ active: 'zh' }), subscribe: () => () => {} };
  window.__api = window.__plugin.factory();
  window.__api.apply({
    effect: (fn) => { fn(); },
    get: (name) => (name === 'locale' ? locale : undefined),
  });
</script>
</body></html>`
}

/* ── 最小 CDP 客户端 ──────────────────────────────────────────────────── */

function delay(ms) { return new Promise((r) => setTimeout(r, ms)) }

async function waitForPort(port, timeoutMs = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (res.ok) return await res.json()
    } catch (_) { /* 还没起来 */ }
    await delay(120)
  }
  throw new Error('Chrome 调试端口没起来')
}

async function newPage(port, url) {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  if (!res.ok) throw new Error(`创建页面失败: ${res.status}`)
  return await res.json()
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let seq = 0
  const pending = new Map()
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve())
    ws.addEventListener('error', (e) => reject(new Error(String(e?.message || 'ws error'))))
  })
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    }
  })
  return {
    ready,
    send(method, params = {}) {
      const id = ++seq
      ws.send(JSON.stringify({ id, method, params }))
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    },
    close() { ws.close() },
  }
}

/* ── 断言 ─────────────────────────────────────────────────────────────── */

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail })
}

async function main() {
  const chrome = findChrome()
  if (!chrome) {
    console.error('[probe] 找不到 Chrome / chrome-headless-shell，无法验证')
    process.exit(2)
  }

  const port = 9400 + Math.floor(Math.random() * 400)
  const profile = mkdtempSync(join(tmpdir(), `npie-fold-probe-${process.pid}-`))
  const page = join(profile, 'fixture.html')

  let clientSrc = readFileSync(CLIENT, 'utf8')
  if (SELF_CHECK) {
    // 反向对照：把限高规则摘掉。若探针仍然全绿，说明它在量别的东西（没有牙）。
    const before = clientSrc
    clientSrc = clientSrc.replace(
      /max-height: var\(--npie-fold-height, \d+px\);[\s\S]{0,240}?mask-image: linear-gradient\([^;]+\);/,
      'opacity: 1;',
    )
    if (clientSrc === before) {
      console.error('[probe] --self-check 未能改动限高规则，自检本身失效')
      process.exit(2)
    }
  }
  writeFileSync(join(profile, 'client.js'), clientSrc)
  writeFileSync(page, buildFixture())

  const isShell = /headless-shell/.test(chrome)
  const proc = spawn(chrome, [
    // chrome-headless-shell 本身就是无头运行时，再传 --headless=new 会让 target 直接崩。
    ...(isShell ? [] : ['--headless=new']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    // 沙箱初始化失败会让渲染进程直接崩（Target crashed），本机沙箱受限时这是硬伤。
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--allow-file-access-from-files',
    '--lang=zh-CN',
    '--window-size=1000,900',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  const cleanup = () => {
    try { proc.kill('SIGKILL') } catch (_) { /* ignore */ }
  }
  process.on('exit', cleanup)

  try {
    await waitForPort(port)
    const target = await newPage(port, `file://${page}`)
    const client = cdp(target.webSocketDebuggerUrl)
    await client.ready
    await client.send('Runtime.enable')
    await delay(500)

    const evaluate = async (expression) => {
      const res = await client.send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true,
      })
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + ' ' + JSON.stringify(res.exceptionDetails.exception?.description || ''))
      return res.result.value
    }

    const result = await evaluate(`(() => {
      const api = window.__api;
      const longBubble = document.querySelector('#rowLong [data-message-bubble]');
      const shortBubble = document.querySelector('#rowShort [data-message-bubble]');
      const limit = api.foldLimit(window.innerHeight);
      const cs = getComputedStyle(longBubble);
      // max-height 作用于内容盒，clientHeight 含内边距 —— 判据必须把内边距加回去。
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const state = () => ({
        folded: longBubble.hasAttribute(api.FOLD_ATTR),
        open: longBubble.hasAttribute(api.OPEN_ATTR),
        clientH: longBubble.clientHeight,
        scrollH: longBubble.scrollHeight,
        shortFolded: shortBubble.hasAttribute(api.FOLD_ATTR),
        shortHasButton: !!document.querySelector('#rowShort [data-npie-fold-toggle]'),
        longHasButton: !!document.querySelector('#rowLong [data-npie-fold-toggle]'),
        buttonText: (document.querySelector('#rowLong [data-npie-fold-toggle]') || {}).textContent || '',
        computedMax: getComputedStyle(longBubble).maxHeight,
        htmlLang: document.documentElement.lang,
        limit, padY,
      });
      const before = state();
      const button = document.querySelector('#rowLong [data-npie-fold-toggle]');
      if (button) button.click();
      const afterOpen = state();
      // 重建 DOM：模拟 React 重渲染（文本不变 ⇒ 指纹不变 ⇒ 应保留展开态）。
      const row = document.querySelector('#rowLong .userStack');
      const clone = row.cloneNode(true);
      row.replaceWith(clone);
      const rebuilt = clone.querySelector('[data-message-bubble]');
      window.__rebuilt = rebuilt;
      // 观察器是 80ms 防抖，等它补完再读。
      return new Promise((resolve) => setTimeout(() => resolve({
        before, afterOpen,
        rebuiltOpen: rebuilt.hasAttribute('data-npie-open'),
        rebuiltFolded: rebuilt.hasAttribute('data-npie-fold'),
        rebuiltHasButton: !!clone.querySelector('[data-npie-fold-toggle]'),
      }), 400));
    })()`)

    check('长气泡被标记折叠', result.before.folded === true, JSON.stringify(result.before))
    check('折叠后实际高度 ≤ 内容上限 + 内边距 + 1px',
      result.before.clientH <= result.before.limit + result.before.padY + 1,
      `clientH=${result.before.clientH} limit=${result.before.limit} padY=${result.before.padY}`)
    check('全文确实被裁掉（内容高于可视区）', result.before.scrollH > result.before.clientH + 40,
      `scrollH=${result.before.scrollH} clientH=${result.before.clientH}`)
    check('计算样式真的落了 max-height', result.before.computedMax !== 'none' && parseFloat(result.before.computedMax) > 100,
      `maxHeight=${result.before.computedMax}`)
    check('按钮挂在气泡外层而不是气泡内', result.before.longHasButton === true)
    check('html lang=en 但宿主 locale=zh 时按钮仍是中文',
      result.before.htmlLang === 'en'
      && /展开全文/.test(result.before.buttonText) && /字/.test(result.before.buttonText),
      JSON.stringify({ htmlLang: result.before.htmlLang, text: result.before.buttonText }))
    check('点击后不再折叠', result.afterOpen.open === true && result.afterOpen.folded === true)
    check('点击后露出全文', result.afterOpen.clientH >= result.afterOpen.scrollH - 2,
      `clientH=${result.afterOpen.clientH} scrollH=${result.afterOpen.scrollH}`)
    check('短气泡不折叠（反向对照）', result.before.shortFolded === false && result.before.shortHasButton === false)
    check('重建 DOM 后仍保持展开', result.rebuiltOpen === true && result.rebuiltFolded === true,
      JSON.stringify({ open: result.rebuiltOpen, folded: result.rebuiltFolded }))
    check('重建后的按钮被补回', result.rebuiltHasButton === true)

    client.close()
  } finally {
    cleanup()
  }

  const failed = checks.filter((c) => !c.ok)
  for (const c of checks) {
    console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
  }
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`)

  if (SELF_CHECK) {
    // 反向对照的期望是「必须红」：限高被摘掉后，折叠断言不能还绿。
    if (failed.length === 0) {
      console.error('[probe] --self-check 失败：摘掉限高后判据仍然全绿，说明探针没有牙')
      process.exit(1)
    }
    console.log('[probe] --self-check 通过：摘掉限高后判据确实变红')
    process.exit(0)
  }
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error('[probe] 运行失败：', err)
  process.exit(2)
})
