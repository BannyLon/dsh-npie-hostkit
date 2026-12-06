/**
 * paste-probe.mjs —— 真 Chrome 验证「长文本粘贴 → 文件贴片」。
 *
 * 为什么必须真浏览器：这一层的全部风险都在事件与 DOM 上 ——
 *   ① document 捕获阶段的监听能不能在编辑器之前拦下这次粘贴；
 *   ② 拦下之后 `defaultPrevented` 是不是真的让编辑器什么都没收到；
 *   ③ 取不到会话 / 写入失败 / 编辑器拒插时，`replayPaste` 能不能把原文还给编辑器
 *      （**这条最重要**：拦了却还原不回去，就是把用户的内容弄丢了）。
 * jsdom 里 `ClipboardEvent` / `DataTransfer` / `defaultPrevented` 的行为都不足以支撑
 * 这些断言，所以用真 Chrome。
 *
 * 夹具复刻宿主的输入框结构：`[data-composer-card]` > `[data-composer-overlay]` + 编辑器；
 * 编辑器上挂一个「像 Lexical 那样认领粘贴」的处理器，这样「原文有没有真的被还原」可观测。
 *
 * 用法：
 *   node test/paste-probe.mjs               # 正常跑，全绿 exit 0
 *   node test/paste-probe.mjs --self-check  # 把拦截前的守卫改成恒过，判据必须变红
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const CLIENT = join(ROOT, 'client.js')
const SELF_CHECK = process.argv.includes('--self-check')

const LONG_TEXT = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行：用于验证粘贴转文件的长文本。`).join('\n')
const SHORT_TEXT = '短内容照原样贴着走。'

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

/* ── 夹具 ─────────────────────────────────────────────────────────────── */

function buildFixture() {
  return `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><style>
  body { margin: 0; padding: 24px; font: 14px/1.6 -apple-system, "PingFang SC", sans-serif; }
  [data-composer-card] { border: 1px solid #ccc; border-radius: 12px; padding: 12px; margin-bottom: 16px; }
  [contenteditable="true"] { min-height: 48px; outline: none; white-space: pre-wrap; }
</style></head><body>
<div data-composer-card id="card">
  <div data-composer-overlay><span id="marker"></span></div>
  <div contenteditable="true" id="editor"></div>
</div>
<div data-composer-card id="cardNoSession">
  <div contenteditable="true" id="editorNoSession"></div>
</div>
<div data-composer-card id="cardFiber">
  <div contenteditable="true" id="editorFiber"></div>
</div>
<div data-composer-card id="cardQuote" data-npie-fold-session="s2">
  <div data-composer-overlay></div>
  <div contenteditable="true" id="editorQuote"></div>
</div>
<!-- 宿主 QuotePreview 的悬停气泡（真机上是 portal，这里放个静态节点验样式压制） -->
<div id="hostPopover" data-quote-popover>宿主的悬停气泡</div>
<script>window.__ModuleLoader__ = { load: (m) => { window.__plugin = m } };</script>
<script src="./client.js"></script>
<script>
  // 假的 React：把 effect 收起来，探针手动跑 —— 目的是验 effect 里的真实逻辑，
  // 而不是验 React 本身（宿主已经保证了 React）。
  window.__effects = [];
  window.React = {
    createElement: (type, props) => ({ type, props }),
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => { window.__effects.push(fn); },
  };

  window.__calls = { refs: [], fetches: [], drafts: [], attachments: [], released: [], slots: [], quotes: [], setDraft: [] };
  window.__insertOk = true;
  window.__attachOk = true;
  window.__attachMode = 'ok';
  window.__canInsert = true;
  window.__httpMode = 'ok';
  window.__pastePath = '/Users/probe/.dsh/dsh-npie-fold/pastes/paste-20261124-180000-abc123.md';

  window.fetch = async (url, init) => {
    window.__calls.fetches.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    if (window.__httpMode === 'fail') return { ok: false, status: 500, json: async () => ({}) };
    if (window.__httpMode === 'reject') throw new Error('offline');
    return { ok: true, json: async () => ({ ok: true, path: window.__pastePath }) };
  };

  const facade = {
    canInsertReferences: () => window.__canInsert !== false,
    addReferences: (refs) => { window.__calls.refs.push(refs); return window.__insertOk !== false; },
    addAttachments: (ids) => { window.__calls.attachments.push(ids); return window.__attachOk !== false; },
  };
  const conversation = {
    input: { for: () => facade },
    createDrafts: (sessionId, files, uploadImages) => {
      window.__calls.drafts.push({
        sessionId, uploadImages,
        names: files.map((f) => f.name),
        types: files.map((f) => f.type),
        sizes: files.map((f) => f.size),
      });
      if (window.__attachMode === 'throw') throw new Error('old host has no createDrafts');
      return [{ id: 'draft-att-1' }];
    },
    releaseDraftAttachment: (id) => { window.__calls.released.push(id); },
  };
  const actx = { get: (name) => (name === 'conversation' ? conversation : undefined) };

  // 会话 s2：宿主有 insertQuote 的「新宿主」。这里同时模拟 Lexical 的引用节点
  // 与草稿投影，让「粘贴 → 胶囊 → 点开预览 → 展开编辑」整条链路可观测。
  let quoteDraft = '';
  const quoteFacade = {
    canInsertReferences: () => true,
    insertQuote: (text, summary) => {
      window.__calls.quotes.push({ text, summary });
      if (window.__quoteOk === false) return false;
      // 照宿主的 QuotePreview 结构造：外壳 span[data-composer-quote] 是 Lexical 节点，
      // 里面是 span[data-quote-preview] > button(引号/叉 svg) + span[data-quote-preview-text]。
      // 只有结构一致，才能真量到「灰底圆角贴片 + 实心图标」的 computed style。
      const chip = document.createElement('span');
      chip.setAttribute('data-composer-quote', '');
      chip.setAttribute('contenteditable', 'false');
      const shell = document.createElement('span');
      shell.setAttribute('data-quote-preview', '');
      shell.setAttribute('data-removable', '');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'remove');
      remove.innerHTML = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path d="M4 2h8v12H4z" fill="currentColor"/></svg>';
      const source = document.createElement('span');
      source.setAttribute('data-quote-preview-text', '');
      const shown = document.createElement('span');
      shown.setAttribute('aria-hidden', 'true');
      shown.textContent = summary.label;
      source.appendChild(shown);
      shell.append(remove, source);
      chip.appendChild(shell);
      document.getElementById('editorQuote').appendChild(chip);
      quoteDraft = text.replace(/\\r\\n?/g, '\\n').split('\\n').map((line) => '> ' + line).join('\\n');
      return true;
    },
    setDraft: (text) => { window.__calls.setDraft.push(text); quoteDraft = text; },
    state: { getSnapshot: () => ({ draft: quoteDraft }) },
  };
  const quoteConversation = { input: { for: () => quoteFacade } };
  const quoteActx = { get: (name) => (name === 'conversation' ? quoteConversation : undefined) };

  const sessions = { scope: (id) => (id === 's1' ? actx : id === 's2' ? quoteActx : undefined) };

  window.__ctx = {
    effect: (fn) => { const dispose = fn(); window.__disposers = window.__disposers || []; window.__disposers.push(dispose); },
    get: (name) => (name === 'sessions' ? sessions : undefined),
    slots: {
      inject: (name, cb) => {
        window.__calls.slots = window.__calls.slots || [];
        window.__calls.slots.push(name);
        window.__slotCbs = window.__slotCbs || [];
        window.__slotCbs.push(cb);
        return () => {};
      },
      register: (options, Component) => { window.__slotOptions = options; window.__slotComp = Component; return () => {}; },
    },
  };

  // 编辑器：像 Lexical 那样认领粘贴（append 到内容里并 preventDefault）。
  for (const id of ['editor', 'editorNoSession', 'editorFiber', 'editorQuote']) {
    const el = document.getElementById(id);
    el.addEventListener('paste', (event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      el.textContent += event.clipboardData.getData('text/plain');
    });
  }

  window.__api = window.__plugin.factory();
  // 真宿主会注入 CSS；探针也要注入，才能量到胶囊贴片与浮层的 computed style。
  const pluginStyle = document.createElement('style');
  pluginStyle.textContent = window.__api.CSS;
  document.head.appendChild(pluginStyle);
  window.__api.apply(window.__ctx);

  // 观测点：文档捕获阶段、**注册在插件之后** —— 此刻此刻看到的 defaultPrevented
  // 只反映插件有没有拦，不会被编辑器自己的 preventDefault 污染
  // （编辑器在目标节点上处理，晚于文档捕获）。
  document.addEventListener('paste', (event) => {
    window.__lastPaste = {
      prevented: event.defaultPrevented,
      replay: event.__npieFoldReplay === true,
    };
  }, true);
</script>
</body></html>`
}

/* ── 最小 CDP 客户端 ──────────────────────────────────────────────────── */

function delay(ms) { return new Promise((r) => setTimeout(r, ms)) }

/** 连跑两次时上一次的 Chrome 可能还占着调试端口，先挑一个没人应答的。 */
async function freeDebugPort() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = 9800 + Math.floor(Math.random() * 400)
    let busy = false
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      busy = res.ok
    } catch (_) { /* 没人监听，正好 */ }
    if (!busy) return port
  }
  throw new Error('找不到空闲的 Chrome 调试端口')
}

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

  const port = await freeDebugPort()
  const profile = mkdtempSync(join(tmpdir(), `npie-paste-probe-${process.pid}-`))
  const page = join(profile, 'fixture.html')

  let clientSrc = readFileSync(CLIENT, 'utf8')
  if (SELF_CHECK) {
    // 反向对照：把「确认能插才拦」的守卫改成永不成立 —— 拦下的内容无处可去，
    // 判据必须因此变红（否则说明探针量的是别的东西）。
    const before = clientSrc
    clientSrc = clientSrc.replace(
      'if (typeof input.canInsertReferences === \'function\' && !input.canInsertReferences()) return',
      'if (true) return',
    )
    if (clientSrc === before) {
      console.error('[probe] --self-check 未能改动拦截守卫，自检本身失效')
      process.exit(2)
    }
  }
  writeFileSync(join(profile, 'client.js'), clientSrc)
  writeFileSync(page, buildFixture())

  const isShell = /headless-shell/.test(chrome)
  const proc = spawn(chrome, [
    ...(isShell ? [] : ['--headless=new']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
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
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.text + ' ' + JSON.stringify(res.exceptionDetails.exception?.description || ''))
      }
      return res.result.value
    }

    const result = await evaluate(`(async () => {
      const api = window.__api;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

      // ① 插件是否真的把标记组件注册到了 session 作用域的插槽上（主 + 备用）。
      const slots = window.__calls.slots || [];
      const wired = { slots, hasCb: typeof window.__slotCbs[0] === 'function' };
      let registered = null;
      if (wired.hasCb) {
        window.__slotCbs[0]();
        registered = { options: window.__slotOptions, isComponent: typeof window.__slotComp === 'function' };
      }

      // ② 手动跑标记组件：模拟宿主注入 sessionId 到 props。
      const markerNode = document.getElementById('marker');
      const element = registered && registered.isComponent ? window.__slotComp({ sessionId: 's1' }) : null;
      window.__cleanups = [];
      if (element) {
        element.props.ref.current = markerNode;
        window.__effects.forEach((fn) => {
          const cleanup = fn();
          if (typeof cleanup === 'function') window.__cleanups.push(cleanup);
        });
      }
      const cardSession = document.getElementById('card').getAttribute('data-npie-fold-session');

      // 探针自己的卡片捕获监听：注册在插件之后，因此看到的是「插件处理完、
      // 编辑器还没拿到事件」这一刻的 defaultPrevented。比文档观察点更准。
      for (const id of ['card', 'cardNoSession']) {
        document.getElementById(id).addEventListener('paste', (event) => {
          window.__lastCardPaste = { prevented: event.defaultPrevented };
        }, true);
      }

      const paste = (id, text) => {
        const el = document.getElementById(id);
        const transfer = new DataTransfer();
        transfer.setData('text/plain', text);
        let event;
        try {
          event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
        } catch (_) {
          event = new Event('paste', { bubbles: true, cancelable: true });
        }
        if (!event.clipboardData) Object.defineProperty(event, 'clipboardData', { value: transfer });
        window.__lastPaste = null;
        window.__lastCardPaste = null;
        el.dispatchEvent(event);
        return window.__lastCardPaste ? window.__lastCardPaste.prevented : event.defaultPrevented;
      };

      // ③ 长文本：首选真正的附件 chip —— 造 File、交给 createDrafts、挂进草稿。
      // 故意先摘掉卡片上的 session 属性：文档级监听会放弃，卡片级监听必须靠闭包
      // 里的 sessionId 接住。这是「粘贴偶发不生效」的关键回归对照。
      const card = document.getElementById('card');
      card.removeAttribute('data-npie-fold-session');
      const longPrevented = paste('editor', ${JSON.stringify(LONG_TEXT)});
      await sleep(120);
      const afterLong = {
        prevented: longPrevented,
        sessionAttr: card.getAttribute('data-npie-fold-session'),
        fetches: window.__calls.fetches.length,
        drafts: window.__calls.drafts[0] || null,
        draftCount: window.__calls.drafts.length,
        attachments: window.__calls.attachments[0] || null,
        refs: window.__calls.refs.length,
        editorText: document.getElementById('editor').textContent,
      };
      card.setAttribute('data-npie-fold-session', 's1');

      // ④ 短文本：不该被拦，原文照常进编辑器。
      const shortPrevented = paste('editor', ${JSON.stringify(SHORT_TEXT)});
      await sleep(80);
      const afterShort = {
        prevented: shortPrevented,
        fetches: window.__calls.fetches.length,
        drafts: window.__calls.drafts.length,
        editorText: document.getElementById('editor').textContent,
      };

      // ⑤ 没有会话标记的卡片：不接管（宁可原样粘贴，也不能拦了没人接收）。
      const noSessionPrevented = paste('editorNoSession', ${JSON.stringify(LONG_TEXT)});
      await sleep(80);
      const afterNoSession = {
        prevented: noSessionPrevented,
        editorText: document.getElementById('editorNoSession').textContent.length,
      };

      // ⑥ 老宿主没有 createDrafts：退回落盘 + @path 引用，编辑器里什么都不留。
      window.__attachMode = 'throw';
      document.getElementById('editor').textContent = '';
      const refsBeforeFallback = window.__calls.refs.length;
      const fallbackPrevented = paste('editor', ${JSON.stringify(LONG_TEXT)});
      await sleep(150);
      const afterFallback = {
        prevented: fallbackPrevented,
        fetchesAdded: window.__calls.fetches.length - afterLong.fetches,
        refsAdded: window.__calls.refs.length - refsBeforeFallback,
        firstRef: window.__calls.refs[refsBeforeFallback] ? window.__calls.refs[refsBeforeFallback][0] : null,
        editorText: document.getElementById('editor').textContent,
      };

      // ⑦ 兜底写入也失败：原文必须还回编辑器。
      window.__httpMode = 'fail';
      document.getElementById('editor').textContent = '';
      const refsBeforeFailure = window.__calls.refs.length;
      const failurePrevented = paste('editor', ${JSON.stringify(LONG_TEXT)});
      await sleep(150);
      const afterFailure = {
        prevented: failurePrevented,
        refsAdded: window.__calls.refs.length - refsBeforeFailure,
        editorText: document.getElementById('editor').textContent,
      };
      window.__attachMode = 'ok';
      window.__httpMode = 'ok';

      // ⑧ 草稿拒收附件且 @path 也拒插：释放草稿 + 还原原文，一个字都不能丢。
      window.__attachOk = false;
      window.__insertOk = false;
      document.getElementById('editor').textContent = '';
      const releasedBefore = window.__calls.released.length;
      const rejectionPrevented = paste('editor', ${JSON.stringify(LONG_TEXT)});
      await sleep(150);
      const afterRejection = {
        prevented: rejectionPrevented,
        releasedAdded: window.__calls.released.length - releasedBefore,
        editorText: document.getElementById('editor').textContent,
      };
      window.__attachOk = true;
      window.__insertOk = true;

      // ⑨ 编辑器忙碌（canInsertReferences=false）：干脆不拦，走原生粘贴。
      window.__canInsert = false;
      document.getElementById('editor').textContent = '';
      const busyPrevented = paste('editor', ${JSON.stringify(LONG_TEXT)});
      await sleep(100);
      const afterBusy = {
        prevented: busyPrevented,
        editorText: document.getElementById('editor').textContent,
      };
      window.__canInsert = true;

      // ⑩ 没有任何标记/属性，只有 React fiber 上的 sessionId：文档级监听仍应接住。
      const fiberCard = document.getElementById('cardFiber');
      fiberCard['__reactFiber$probe'] = {
        memoizedProps: {},
        return: { memoizedProps: { sessionId: 's1' }, return: null },
      };
      document.getElementById('editorFiber').textContent = '';
      const draftsBeforeFiber = window.__calls.drafts.length;
      const fiberPrevented = paste('editorFiber', ${JSON.stringify(LONG_TEXT)});
      await sleep(120);
      const afterFiber = {
        prevented: fiberPrevented,
        draftsAdded: window.__calls.drafts.length - draftsBeforeFiber,
        editorText: document.getElementById('editorFiber').textContent,
      };

      // ⑨ 同一卡片上两个标记实例（主插槽 + 备用插槽）：先卸载一个不能摘掉属性，
      //    两个都卸载才摘 —— 否则 dock 先卸载会让 overlay 的标记失效。
      const second = window.__slotComp({ sessionId: 's1' });
      second.props.ref.current = markerNode;
      const effect2 = window.__effects[window.__effects.length - 1];
      const cleanup2 = effect2();
      const afterOneUnmount = document.getElementById('card').getAttribute('data-npie-fold-session');
      window.__cleanups[0]();
      if (typeof cleanup2 === 'function') cleanup2();
      const afterBothUnmount = document.getElementById('card').getAttribute('data-npie-fold-session');

      // ⑪ 有 insertQuote 的宿主：长文本变成引用胶囊，绝不落盘、绝不造文件附件。
      const quoteEditor = document.getElementById('editorQuote');
      const chipCount = () => document.querySelectorAll('#editorQuote [data-composer-quote]').length;
      const previewNode = () => document.querySelector('.npie-paste-preview');
      const quotesBefore = window.__calls.quotes.length;
      const attachmentsBefore = window.__calls.attachments.length;
      const draftsBeforeQuote = window.__calls.drafts.length;
      const quotePrevented = paste('editorQuote', ${JSON.stringify(LONG_TEXT)});
      await sleep(120);
      const firstQuote = window.__calls.quotes[quotesBefore] || null;
      const chipShell = document.querySelector('#editorQuote [data-quote-preview]');
      const chipSource = chipShell ? chipShell.querySelector('[data-quote-preview-text]') : null;
      const chipIcon = chipShell ? chipShell.querySelector('button') : null;
      const afterQuote = {
        prevented: quotePrevented,
        quotesAdded: window.__calls.quotes.length - quotesBefore,
        textKept: !!firstQuote && firstQuote.text === ${JSON.stringify(LONG_TEXT)},
        summary: firstQuote ? firstQuote.summary : null,
        attachmentsAdded: window.__calls.attachments.length - attachmentsBefore,
        draftsAdded: window.__calls.drafts.length - draftsBeforeQuote,
        chips: chipCount(),
        // 贴片外观：灰底圆角 + 主色文字 + 实心小图标，不能是宿主默认的「一行蓝字」。
        shellBg: chipShell ? getComputedStyle(chipShell).backgroundColor : '',
        shellRadius: chipShell ? getComputedStyle(chipShell).borderRadius : '',
        sourceColor: chipSource ? getComputedStyle(chipSource).color : '',
        iconBg: chipIcon ? getComputedStyle(chipIcon).backgroundColor : '',
        iconWidth: chipIcon ? getComputedStyle(chipIcon).width : '',
        // 只看编辑器的纯文本子节点：胶囊自己的摘要文字不算「正文落进输入框」。
        editorText: Array.prototype.filter.call(quoteEditor.childNodes, (node) => node.nodeType === 3)
          .map((node) => node.nodeValue).join(''),
      };

      // ⑫ 点胶囊：全文预览浮层弹出，正文与原文逐字相同。
      const chip = document.querySelector('#editorQuote [data-composer-quote]');
      if (chip) chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await sleep(80);
      const firstPreview = previewNode();
      const previewRect = firstPreview ? firstPreview.getBoundingClientRect() : null;
      const chipRect = chip ? chip.getBoundingClientRect() : null;
      const afterOpen = {
        exists: !!firstPreview,
        box: previewRect ? {
          w: previewRect.width,
          h: previewRect.height,
          left: previewRect.left,
          right: previewRect.right,
          viewportW: window.innerWidth,
          chipLeft: chipRect ? chipRect.left : null,
          maxH: getComputedStyle(firstPreview).maxHeight,
        } : null,
        body: firstPreview ? firstPreview.querySelector('.npie-paste-preview-body').textContent : '',
        meta: firstPreview ? firstPreview.querySelector('.npie-paste-preview-meta').textContent : '',
        expandDisabled: firstPreview ? firstPreview.querySelector('.npie-paste-preview-expand').disabled : null,
        // 浮层必须挂在 body 上，不能塞进宿主的卡片（否则 React 重渲染会把它带走）
        parent: firstPreview && firstPreview.parentElement ? firstPreview.parentElement.tagName : '',
      };

      // ⑬ 展开编辑：把全文写回编辑器（setDraft），浮层收起。
      if (firstPreview) firstPreview.querySelector('.npie-paste-preview-expand').click();
      await sleep(80);
      const afterExpand = {
        setDraftCalled: window.__calls.setDraft.length > 0,
        setDraftText: window.__calls.setDraft.slice(-1)[0] || '',
        open: !!previewNode(),
      };

      // ⑭ 草稿里已经有别的内容：能靠内存兜底弹出全文，但「展开」必须禁用。
      window.__calls.setDraft.push('__marker__');
      const chipAgain = document.querySelector('#editorQuote [data-composer-quote]');
      if (chipAgain) chipAgain.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await sleep(80);
      const secondPreview = previewNode();
      const afterGuarded = {
        exists: !!secondPreview,
        bodyIsLongText: !!secondPreview
          && secondPreview.querySelector('.npie-paste-preview-body').textContent === ${JSON.stringify(LONG_TEXT)},
        expandDisabled: secondPreview ? secondPreview.querySelector('.npie-paste-preview-expand').disabled : null,
      };

      // ⑮ 点空白处收起浮层。
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await sleep(40);
      const afterOutside = { open: !!previewNode() };

      // ⑰ 悬停预览：鼠标停在胶囊上就弹全文卡（不用点击），卡里能滚、还能把鼠标移进去继续看。
      const openDelay = api.HOVER_OPEN_DELAY || 0;
      const closeDelay = api.HOVER_CLOSE_DELAY || 0;
      const pointer = (type, target, relatedTarget) => {
        if (!target) return null;
        const init = {
          bubbles: true, cancelable: true, pointerType: 'mouse',
          relatedTarget: relatedTarget || null,
        };
        const event = typeof PointerEvent === 'function'
          ? new PointerEvent(type, init)
          : new MouseEvent(type, init);
        target.dispatchEvent(event);
        return event;
      };
      const hostPopover = document.getElementById('hostPopover');
      const popoverDisplay = () => getComputedStyle(hostPopover).display;
      const suppressed = () => document.body.classList.contains(api.HOVER_SUPPRESS_CLASS);
      const hoverChipEl = document.querySelector('#editorQuote [data-composer-quote]');
      const popoverBefore = popoverDisplay();
      // 默认值 = 「一枚胶囊都没有」的形态：--self-check 把粘贴守卫改坏后走的正是这条路，
      // 断言要因此变红而不是把探针自己炸掉。
      let hoverPending = { open: null, suppressed: null };
      let afterHover = { exists: false, suppressed: null, popover: null, body: '', scroll: null, scrolled: 0, parent: '' };
      let afterHoverIntoLayer = { open: null };
      let afterHoverReturn = { open: null };
      let afterHoverOut = { open: null, suppressed: null, popover: null };

      if (hoverChipEl) {
        pointer('pointerover', hoverChipEl);
        await sleep(Math.max(0, openDelay - 90));
        hoverPending = { open: !!previewNode(), suppressed: suppressed() };
        await sleep(openDelay + 240);
        const hoverLayer = previewNode();
        const hoverBody = hoverLayer ? hoverLayer.querySelector('.npie-paste-preview-body') : null;
        const hoverScroll = hoverBody ? {
          sh: hoverBody.scrollHeight,
          ch: hoverBody.clientHeight,
          overflow: getComputedStyle(hoverBody).overflowY,
        } : null;
        // 真的滚一下：滚到底后 scrollTop 必须大于 0，否则「能看全文」只是句空话。
        let scrolled = 0;
        if (hoverBody) { hoverBody.scrollTop = hoverBody.scrollHeight; scrolled = hoverBody.scrollTop; }
        afterHover = {
          exists: !!hoverLayer,
          suppressed: suppressed(),
          popover: popoverDisplay(),
          body: hoverBody ? hoverBody.textContent : '',
          scroll: hoverScroll,
          scrolled,
          parent: hoverLayer && hoverLayer.parentElement ? hoverLayer.parentElement.tagName : '',
        };

        // 移出又移回：上一轮的「离开就收」必须被撤回，不能把刚回来的浮层收掉。
        pointer('pointerout', hoverChipEl, document.body);
        await sleep(60);
        pointer('pointerover', hoverChipEl);
        await sleep(closeDelay + 220);
        afterHoverReturn = { open: !!previewNode() };

        // 鼠标从胶囊移进浮层：不能因为我们排的「离开就收」被打断。
        pointer('pointerout', hoverChipEl, hoverLayer);
        await sleep(closeDelay + 220);
        afterHoverIntoLayer = { open: !!previewNode() };

        // 真的移走：延迟收起，并把宿主气泡的状态原样还回去。
        pointer('pointerout', hoverChipEl, document.body);
        await sleep(closeDelay + 260);
        afterHoverOut = {
          open: !!previewNode(),
          suppressed: suppressed(),
          popover: popoverDisplay(),
        };
      }

      // ⑯ 宿主拒插（提交中 / composer block）：不许拦下粘贴而不给去处。
      window.__quoteOk = false;
      // s2 没有 createDrafts，所以拒插后只能把原文还给编辑器。
      quoteEditor.innerHTML = '';
      const rejectPrevented = paste('editorQuote', ${JSON.stringify(LONG_TEXT)});
      await sleep(120);
      const afterQuoteReject = {
        prevented: rejectPrevented,
        attachmentsAdded: window.__calls.attachments.length - attachmentsBefore,
        editorText: quoteEditor.textContent,
      };
      window.__quoteOk = true;

      return {
        wired, registered, cardSession,
        afterLong, afterShort, afterNoSession, afterFallback,
        afterFailure, afterRejection, afterBusy, afterFiber,
        afterOneUnmount, afterBothUnmount,
        afterQuote, afterOpen, afterExpand, afterGuarded, afterOutside, afterQuoteReject,
        hoverPending, afterHover, afterHoverReturn, afterHoverIntoLayer, afterHoverOut,
        popoverBefore, openDelay, closeDelay,
        longLength: ${JSON.stringify(LONG_TEXT)}.length,
      };
    })()`)

    check('插件把标记组件注册到了 session 作用域插槽',
      result.wired.slots.includes('conversation.input.overlay') && result.wired.hasCb === true
      && result.registered && result.registered.isComponent === true,
      JSON.stringify({ slots: result.wired.slots, registered: result.registered }))
    check('标记把 sessionId 写到输入框卡片上', result.cardSession === 's1', String(result.cardSession))

    check('长文本粘贴被拦下', result.afterLong.prevented === true)
    check('卡片属性缺失时卡片级监听仍接住（回归对照）',
      result.afterLong.sessionAttr === null && result.afterLong.prevented === true,
      `sessionAttr=${result.afterLong.sessionAttr}`)
    check('长文本没有落进编辑器', result.afterLong.editorText === '',
      `editorText=${JSON.stringify(result.afterLong.editorText.slice(0, 40))}`)
    check('首选路径不落盘、不插 @ 提及',
      result.afterLong.fetches === 0 && result.afterLong.refs === 0,
      JSON.stringify({ fetches: result.afterLong.fetches, refs: result.afterLong.refs }))
    const draft = result.afterLong.drafts || {}
    check('走宿主 createDrafts 造了 markdown 附件',
      draft.sessionId === 's1' && draft.uploadImages === false
      && Array.isArray(draft.names) && /粘贴文本 1（40 行）\.md/.test(draft.names[0] || '')
      && draft.types && draft.types[0] === 'text/markdown'
      && draft.sizes && draft.sizes[0] > 0,
      JSON.stringify(draft))
    check('附件 id 真的挂进草稿',
      Array.isArray(result.afterLong.attachments)
      && result.afterLong.attachments.length === 1
      && result.afterLong.attachments[0] === 'draft-att-1',
      JSON.stringify(result.afterLong.attachments))

    check('短文本不被接管（反向对照）', result.afterShort.prevented === false
      && result.afterShort.editorText === SHORT_TEXT, JSON.stringify(result.afterShort))
    check('短文本不造附件也不落盘',
      result.afterShort.drafts === result.afterLong.draftCount
      && result.afterShort.fetches === result.afterLong.fetches,
      JSON.stringify({ drafts: result.afterShort.drafts, fetches: result.afterShort.fetches }))

    check('无会话标记的输入框不接管', result.afterNoSession.prevented === false
      && result.afterNoSession.editorText === result.longLength,
      JSON.stringify(result.afterNoSession))

    check('老宿主走兜底：落盘后插一枚 file 提及',
      result.afterFallback.prevented === true
      && result.afterFallback.fetchesAdded === 1
      && result.afterFallback.refsAdded === 1
      && result.afterFallback.editorText === '',
      JSON.stringify({ fetches: result.afterFallback.fetchesAdded, refs: result.afterFallback.refsAdded }))
    const ref = result.afterFallback.firstRef || {}
    check('兜底引用是 file 外观的 @ 提及',
      ref.appearance === 'file' && ref.clipboardText
        === '@/Users/probe/.dsh/dsh-npie-fold/pastes/paste-20261124-180000-abc123.md',
      JSON.stringify(ref.clipboardText))
    check('兜底引用显示名带第 2 次粘贴与行数',
      typeof ref.label === 'string' && /粘贴文本 #2/.test(ref.label) && /40 行/.test(ref.label),
      String(ref.label))

    check('兜底写入失败时原文被还原进编辑器',
      result.afterFailure.prevented === true
      && result.afterFailure.editorText === LONG_TEXT
      && result.afterFailure.refsAdded === 0,
      JSON.stringify({ len: result.afterFailure.editorText.length, refs: result.afterFailure.refsAdded }))

    check('附件与 @ 提及都被拒时释放草稿并还原原文',
      result.afterRejection.prevented === true
      && result.afterRejection.releasedAdded === 1
      && result.afterRejection.editorText === LONG_TEXT,
      JSON.stringify({ released: result.afterRejection.releasedAdded, len: result.afterRejection.editorText.length }))

    check('编辑器忙碌时不拦（走原生粘贴）',
      result.afterBusy.prevented === false && result.afterBusy.editorText === LONG_TEXT,
      JSON.stringify({ prevented: result.afterBusy.prevented, len: result.afterBusy.editorText.length }))

    check('标记与属性都缺失时，React fiber 的 sessionId 仍能接住粘贴',
      result.afterFiber.prevented === true
      && result.afterFiber.draftsAdded === 1
      && result.afterFiber.editorText === '',
      JSON.stringify(result.afterFiber))

    check('两个标记实例：卸载一个不摘属性，都卸载才摘',
      result.afterOneUnmount === 's1' && result.afterBothUnmount === null,
      JSON.stringify({ one: result.afterOneUnmount, both: result.afterBothUnmount }))

    check('新宿主优先走引用胶囊（不造文件、不落盘）',
      result.afterQuote.prevented === true
      && result.afterQuote.quotesAdded === 1
      && result.afterQuote.textKept === true
      && result.afterQuote.attachmentsAdded === 0
      && result.afterQuote.draftsAdded === 0,
      JSON.stringify({
        quotes: result.afterQuote.quotesAdded,
        attachments: result.afterQuote.attachmentsAdded,
        drafts: result.afterQuote.draftsAdded,
      }))
    check('胶囊上只有正文摘录，没有「粘贴文本 #N」前缀',
      !!result.afterQuote.summary
      && !/[#＃]\d/u.test(result.afterQuote.summary.label)
      && !result.afterQuote.summary.label.includes('粘贴文本')
      && result.afterQuote.summary.label.includes('第 1 行')
      && result.afterQuote.summary.label.endsWith('…')
      && result.afterQuote.summary.body === '',
      JSON.stringify(result.afterQuote.summary))
    check('胶囊摘要仍报字数行数（明细不占胶囊宽度）',
      !!result.afterQuote.summary
      && /共 \d+ 字 · 40 行/u.test(result.afterQuote.summary.detail),
      JSON.stringify(result.afterQuote.summary && result.afterQuote.summary.detail))
    check('正文没有落进编辑器（输入框里只多一枚胶囊）',
      result.afterQuote.editorText === '' && result.afterQuote.chips === 1,
      JSON.stringify({ text: result.afterQuote.editorText, chips: result.afterQuote.chips }))
    check('胶囊是灰底圆角贴片，文字不再整枚刷成链接蓝',
      result.afterQuote.shellBg !== '' && result.afterQuote.shellBg !== 'rgba(0, 0, 0, 0)'
      && result.afterQuote.shellRadius === '7px'
      && result.afterQuote.sourceColor === 'rgba(0, 0, 0, 0.86)',
      JSON.stringify({
        bg: result.afterQuote.shellBg,
        radius: result.afterQuote.shellRadius,
        color: result.afterQuote.sourceColor,
      }))
    check('胶囊图标是实心小方块（不是宿主默认的空心引号）',
      result.afterQuote.iconBg === 'rgb(15, 154, 154)'
      && result.afterQuote.iconWidth === '18px',
      JSON.stringify({ bg: result.afterQuote.iconBg, w: result.afterQuote.iconWidth }))

    check('点胶囊弹出全文预览', result.afterOpen.exists === true, JSON.stringify(result.afterOpen))
    check('预览卡又小又窄，贴在胶囊上方且不越出视口',
      !!result.afterOpen.box
      && result.afterOpen.box.w > 260 && result.afterOpen.box.w <= 420
      && result.afterOpen.box.h > 0 && result.afterOpen.box.h <= 330
      && result.afterOpen.box.left >= 0
      && result.afterOpen.box.right <= result.afterOpen.box.viewportW
      && Math.abs(result.afterOpen.box.left - result.afterOpen.box.chipLeft) <= 2,
      JSON.stringify(result.afterOpen.box))
    check('预览正文与粘贴原文逐字相同',
      result.afterOpen.body === LONG_TEXT,
      `len=${result.afterOpen.body.length} / ${LONG_TEXT.length}`)
    check('预览头部报字数与行数', /共 \d+ 字 · 40 行/u.test(result.afterOpen.meta), result.afterOpen.meta)
    check('浮层挂在 body 上（不塞进宿主的 React 子树）', result.afterOpen.parent === 'BODY', result.afterOpen.parent)
    check('草稿里只有这块引用时「展开编辑」可用', result.afterOpen.expandDisabled === false)

    check('展开编辑把全文交回输入框',
      result.afterExpand.setDraftCalled === true && result.afterExpand.setDraftText === LONG_TEXT,
      `len=${result.afterExpand.setDraftText.length}`)
    check('展开后浮层收起', result.afterExpand.open === false)

    check('草稿里还有别的内容时仍能看全文（内存兜底）',
      result.afterGuarded.exists === true && result.afterGuarded.bodyIsLongText === true,
      JSON.stringify(result.afterGuarded))
    check('草稿里还有别的内容时「展开」被禁用（反向对照）',
      result.afterGuarded.expandDisabled === true, String(result.afterGuarded.expandDisabled))

    check('点空白处收起浮层', result.afterOutside.open === false)

    check('悬停胶囊不必点击就弹出全文卡',
      result.afterHover.exists === true && result.afterHover.body === LONG_TEXT,
      JSON.stringify({ exists: result.afterHover.exists, len: result.afterHover.body.length }))
    check('延迟生效：鼠标刚压上去的瞬间还没弹（不是一扫过就弹）',
      result.hoverPending.open === false, JSON.stringify(result.hoverPending))
    check('预览正文区真的能滚：内容比可视区高、overflow 为 auto、滚到底 scrollTop > 0',
      !!result.afterHover.scroll
      && result.afterHover.scroll.sh > result.afterHover.scroll.ch
      && result.afterHover.scroll.overflow === 'auto'
      && result.afterHover.scrolled > 0,
      JSON.stringify({ scroll: result.afterHover.scroll, scrolled: result.afterHover.scrolled }))
    check('浮层仍挂在 body 上（悬停路径同样不塞进 React 子树）',
      result.afterHover.parent === 'BODY', String(result.afterHover.parent))
    check('浮层开着时压制宿主的小气泡（两层不叠）',
      result.popoverBefore !== 'none'
      && result.afterHover.suppressed === true
      && result.afterHover.popover === 'none',
      JSON.stringify({ before: result.popoverBefore, during: result.afterHover.popover }))
    check('移出又移回：上一轮的关闭定时器被撤回，浮层还在（反向对照）',
      result.afterHoverReturn.open === true, JSON.stringify(result.afterHoverReturn))
    check('鼠标从胶囊移进浮层时不会被收起（能继续滚动看）',
      result.afterHoverIntoLayer.open === true, JSON.stringify(result.afterHoverIntoLayer))
    check('鼠标真的移走后延迟收起，宿主气泡恢复（反向对照）',
      result.afterHoverOut.open === false
      && result.afterHoverOut.suppressed === false
      && result.afterHoverOut.popover === result.popoverBefore,
      JSON.stringify(result.afterHoverOut))
    check('宿主拒插时不吞内容：原文还给编辑器',
      result.afterQuoteReject.prevented === true
      && result.afterQuoteReject.attachmentsAdded === 0
      && result.afterQuoteReject.editorText === LONG_TEXT,
      JSON.stringify({
        prevented: result.afterQuoteReject.prevented,
        len: result.afterQuoteReject.editorText.length,
      }))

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
    if (failed.length === 0) {
      console.error('[probe] --self-check 失败：摘掉拦截守卫后判据仍然全绿，说明探针没有牙')
      process.exit(1)
    }
    console.log('[probe] --self-check 通过：摘掉拦截守卫后判据确实变红')
    process.exit(0)
  }
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error('[probe] 运行失败：', err)
  process.exit(2)
})
