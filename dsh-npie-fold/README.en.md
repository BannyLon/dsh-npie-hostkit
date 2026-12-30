<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-fold — Conversation stream folding: cap oversized user messages with a bottom fade, collapse long pastes into a quote chip

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

Stop oversized user messages from filling the conversation stream, and collapse a long paste into one chip that shows only its opening words and previews in full on hover: bubbles are height-capped and faded, while a paste past the threshold becomes one quote chip whose full body still goes out with the message — the session record is untouched. The dsh desktop app has two adjacent gaps: user message bubbles have **no height limit at all** (assistant process is folded, tool results are folded, but the several-thousand-word prompt you just sent is laid out in full), and the composer **swallows any paste at any length**. This plugin closes exactly those two, and nothing else.

[← Back to dsh-npie-hostkit](../README.md)

> This plugin is part of dsh-npie-hostkit: it only folds overlong user messages and never alters the session record.

## What it does

- **Measured, not guessed**: character count is only a gate (800 by default); rendered height decides. A 900-character code line in a wide column may be three lines — it should not fold.
- **Height cap, bottom fade, one-click expand**: the cap follows the viewport (32%, clamped to 180–280px, about 10 lines); the button states the size (`Show all · 3.2k chars`), and its language follows the host locale service rather than the boot-time `<html lang>`; `aria-expanded` stays in sync; the open state survives a re-render via text fingerprint.
- **Long pastes collapse into one small chip showing only the opening words**: past 1200 characters or 16 lines, the body goes to the host's own quote node (`input.insertQuote(text, summary)`) — the composer gains a single **rounded gray chip with a solid square icon**, reading the first fourteen characters and an ellipsis, with **no `#1` prefix** and no link-blue styling; the **body still ships with the message**, with no file to open and nothing written to disk.
- **Hover to preview in a small card, scroll to the end**: the host's tooltip only holds a few lines, so this adds a full-text card **anchored right above the chip, 380px wide and at most 320px tall** (characters, lines, scrollable, selectable). It opens after 140 ms of dwell, survives moving the pointer into the card so you can keep scrolling, and closes 240 ms after leaving; a click pins it for `Expand to edit`. While it is open the host's own tooltip is suppressed so the two never stack — and the conversation below is no longer buried under a full-width panel.
- **Never swallows content**: if the session cannot be resolved, the controller is unavailable, the host refuses the insertion, or persistence fails, the original paste is replayed natively. A refused attachment is released first, so no invisible upload lingers. Hosts without `insertQuote` fall back to a `.md` attachment chip, then to a persisted `@path` reference.

## Install

**Desktop (recommended)**: the desktop profile is managed exclusively by Electron, so driving it with the CLI fails with `error: profile "desktop" is managed exclusively by the Electron application`. In DSH, open **Plugins → Add plugin** and enter:

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
```

**CLI (non-desktop profiles such as web only)**:

```bash
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
```

To install all seven plugins in one go (the script is **for non-desktop profiles**; it defaults to desktop, which does not work — do not use it on desktop):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

On desktop, **quit DeepSeek Harness completely with Cmd+Q and reopen it** after installing — a browser refresh is not enough.

To uninstall: `dsh plugin --profile web remove dsh-npie-fold` on non-desktop profiles; on desktop, remove it from the Plugins panel.

## How to use

- Oversized user bubbles are height-capped with a bottom fade; click the button to expand, click again to fold, and the open state is restored by text fingerprint after a re-render.
- A single paste past 1200 characters or 16 lines leaves only one gray rounded chip in the composer (showing the first fourteen characters…), while the **full body still ships with the message** — no file to open.
- Hover the chip for 140 ms for a full-text card (scrollable, selectable); moving into the card lets you keep scrolling, and leaving closes it after 240 ms; a click pins it so you can use `Expand to edit` to turn the body back into plain text (disabled when the draft holds other content).
- Hosts without `insertQuote` automatically fall back to a `.md` attachment chip, then to a persisted `@path` reference; any failure replays the original paste into the composer.

## Version and compatibility

- **Supported range**: top-level `engines.dsh` declares `>=0.2.3-alpha.4`; the desktop 0.4.1-alpha.1 compatibility gate evaluates semver with `includePrerelease: true`, so it falls inside the range.
- **0.4.1-alpha.1 adaptation**: DOM anchors and slots were verified against the desktop 0.4.1-alpha.1 `app.asar` (`data-message-bubble`, `data-composer-card`, `data-composer-quote`, `data-quote-popover`, `data-quote-preview`, `conversation.input.overlay`, `conversation.composer.dock`, `conversation.input.left`) and the `insertQuote` / `createDrafts` / `addAttachments` contracts remain present; `webServer.register` defaults `auth` to `required` and the paste route keeps using that default; all 62 tests pass. Also removed the stale `dsh.compat` field from `package.json`, which the 0.4.1 core never reads.
- **React 19 / 0.3.0**: the host client switched to React 19 from 0.2.3-alpha.2, and **from 0.3.0 the host no longer puts React on the global object** — `window.React` is always `undefined`. The bubble-button path still touches DOM only: it appends a button to the bubble's parent node and reads `sessionId` from the fiber chain, calling no React API. But **paste intake registers a slot component**, which needs a real React — so the shell emitted by `build.mjs` passes `require` into the factory (`factory: (require) => …`), prefers `require('react')` and keeps the global as a fallback for older hosts. Without that step the slot chain is permanently `null` and paste-to-file silently does nothing (measured on 0.3.0), which is why there is a reverse assertion: changing the shell to `factory: ()` must fail to obtain React.
- **Build artifact**: `client.js` is generated by `build.mjs` and carries a `source-sha1` in its header. Installing from Git does not run a build, so the committed `client.js` in the repo is the final artifact; after changing the source, run `node build.mjs --check` to self-verify consistency.

## How it works

| Seam | Provided by host | Handled here |
|---|---|---|
| Bubble anchor | `[data-message-bubble]` (set in `UserContent.tsx`) | Uses that attribute only, never class names |
| Composer anchor | `[data-composer-card]` (`InputBar.tsx`) | Same attribute only; the session id is written as `data-npie-fold-session` |
| Session scope | `conversation.input.overlay` / `conversation.composer.dock` (session-scoped; component props carry `sessionId`) | Registers one `hidden` marker that tags the nearest composer card and attaches a capture-phase paste listener to that card (no attribute dependency) |
| Quote chip (primary) | `input.insertQuote(text, summary)` (`contract/input.ts`) — the body ships with the message, `summary` only shapes the composer chip | Builds `{ label, title, detail, body }` (`label` = first 14 characters); restyles the host's link-blue line into a rounded gray chip via semantic hooks (`[data-quote-preview]`, `[data-quote-preview-text]`) and adds hover / click preview on `[data-composer-quote]` |
| Attachment insertion (older hosts) | `actx.get('conversation').createDrafts(id, [File], false)` → `input.addAttachments([draftId])` | Builds a markdown `File` from the text; calls `releaseDraftAttachment` on refusal |
| Fallback persistence | `ctx.webServer.register({ kind: 'exact' })` | `POST /api/npie-fold/paste` writes the file and inserts a file-styled `@path` reference |
| Preview layer | the host `QuotePreview`'s `[data-quote-popover]` (only `title` / `detail` / a short excerpt) | Renders on `document.body` anchored to the **chip** rect, 380px wide and ≤320px tall; while open, `body.npie-quote-hover` suppresses the host layer |

**Data flow**: `paste` at document capture → text past threshold → session id (card-listener closure → card attribute → React fiber fallback) → `preventDefault()` → `insertQuote(body, summary)` → a chip appears in the composer while the body joins the draft; without `insertQuote` it falls back to `createDrafts` + `addAttachments`, then to `@path`, and all-failed calls `replayPaste()`. Hovering a chip recovers the body from the draft projection (the `> ` prefixes), falling back to the in-memory copy registered at paste time, and opens the full-text card.

**State machine**: `folded` —click→ `open` —click→ `folded`; the paste path is `candidate → intercepted → quoted / attached / referenced` or `candidate → replayed`, with no third state; the preview is `closed —hover 140 ms→ open (closes 240 ms after leaving)` and `closed —click→ pinned`, read-only when the draft holds other content.

**Persistence**: the primary path (quote chip) writes nothing to disk: the body lives in the draft and leaves with the message. Only on hosts without `insertQuote` does a fallback file appear in `~/.dsh/dsh-npie-fold/pastes/` (honours `DSH_HOME`); each write prunes files older than 14 days. Attachment-path files are stored by the host's own upload service, which the plugin never touches.

## Rollback

Use the standard uninstall command in the Install section. If you originally installed manually with `link:`, also remove the `dsh-npie-fold` line from `dsh.profile.bundles`, the link dependency from `dependencies`, and the `node_modules/dsh-npie-fold` symlink, then restart. The plugin removes its attributes, buttons, preview layer, and markers on dispose, so no cache clearing is needed. Already-sent messages and attachments remain under the host's storage.

## Known limits

- **User messages only** — assistant replies and tool cards already have host-side folding.
- **Folding does not change context**: the model still receives every character (use the paste chip if you want it kept out).
- **The chip ships as a quote**: in the message the body is a Markdown blockquote (`> ` on every line). That is the only native carrier in which the body reaches the message while the composer shows a summary; if you do not want quote semantics, click the chip and use `Expand to edit` to turn it back into plain text before sending.
- **Paste only, not typing**: a single paste past the threshold becomes a chip; long text typed by hand stays in the draft (rewriting user input mid-typing is too risky).
- **The chip needs an existing session**: on a cold start there is no session id (the host provides no session-scoped slot yet), so pastes go in as before; it works normally once the first message exists.
- **`Expand to edit` requires an otherwise-empty draft**: it replaces the whole draft, so the button is disabled when other text or chips are present, rather than discarding what you wrote.
- **The preview recovers the body from the draft projection**: drafts restored after an app restart still preview on hover; only when the projection cannot be read does it use the in-memory copy registered at paste time. If both are unavailable (host changed the projection rule *and* the app restarted), it stays closed and leaves the host tooltip in place rather than showing an empty card.
- **The host tooltip is suppressed while the preview is open**: otherwise the two layers stack and cover the text. It comes back as soon as the preview closes.
- **Hover needs a mouse**: touch and keyboard have no hover; a click opens the same card, pinned.
- Detection relies on `scrollHeight`; a hidden conversation (`display: none`) measures zero and is re-evaluated when it becomes visible.

## Development

```bash
node build.mjs             # generate client.js from src/client.js
node build.mjs --check     # verify the artifact matches the source
node --test test/*.test.mjs # pure functions + host write/route assertions
node test/bubble-probe.mjs  # real Chrome: fold / expand / rebuild
node test/paste-probe.mjs   # real Chrome: quote chip / hover preview and scrolling / expand-to-edit / attachment and fallbacks / three replays
node test/paste-probe.mjs --self-check  # remove the intercept guard; assertions must go red
```

## License

[MIT](../LICENSE) © Banny
