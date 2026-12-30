<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-notify — System notifications: a real pop-up when a turn finishes or you're needed, click to bring the window back

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

Turns "the task is done" and "it is waiting for you" into a real system notification: the app name and icon are DeepSeek Harness, and one click brings the window back. On the desktop, `⌘W` closing the window does not quit and the backend keeps running — without this notification you have no way of knowing when it finishes or when it is waiting for you.

[← Back to dsh-npie-hostkit](../README.md)

> This plugin is part of dsh-npie-hostkit: a real system notification on turn end or pending interaction.

## What it does

- **Two triggers, both required**: `running` changing from true to false means "turn finished"; `pendingInteraction` changing from "none" to "present" means "waiting for your input". Title = session name; body is `Completed · Took 3 min 12 sec` and `Waiting for your answer` / `Waiting for you to confirm the plan` / `Waiting for your approval of an operation`, respectively.
- **It is a real system notification**: it goes through the renderer's `new Notification(...)`, so it carries DSH's own app name, icon, click behavior, and "Do Not Disturb" policy; clicking it requests the window back via `POST /api/npie-notify/focus`.
- **"Waiting for you" is not guessed**: `uiSession:sessionStatus` (0.4.0 colon association key; `{ getSnapshot, subscribe }` from `@deepseek-ai/dsh-client-ui-session`; the snapshot is `Map<sessionId, { running, pendingInteraction, completionUnread }>`) gives both running and pendingInteraction from one source and deduplicates internally. "Turn finished" additionally has `api-session/status` as a fallback; feeding both channels at once is safe (the state machine is idempotent).
- **One single criterion for whether to pop up**: `notify-core.js` returns `{ok, reason}`, and exactly which gate blocked it is written to the log.
- **Three modes + diagnostic log**: `off` / `background` / `always`, with one JSON event per line in `~/.dsh/npie-notify.log`.

Why it is needed — the DSH desktop app (`com.deepseek.dsh`) has **no** "task completed" notification:

- The Electron main process `lib/main.js` has only one `new Notification(...)` in the whole file, serving "mandatory update package downloaded", and `silent: true`;
- No `requestUserAttention` (Dock bounce), no `app.dock.setBadge` (badge);
- The tray is Windows-only (`tray-windows.ico`) and does not exist on macOS;
- `new Notification` appears **0 times** in all `@deepseek-ai/dsh-client-*` artifacts;
- And `⌘W` closing the window **does not quit** (`close` is `preventDefault`ed and redirected to `hideMainWindow`); the backend keeps running, and you have no way at all to know when the task finishes.

## Installation

**Desktop (the `desktop` profile is managed exclusively by Electron; the CLI reports `error: profile "desktop" is managed exclusively by the Electron application`)**: in DSH's **Plugins panel → Add plugin**, enter:

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notify
```

**Use the CLI only for non-desktop profiles (such as `web`)**:

```bash
# Install just this plugin
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notify
# Install all seven plugins in one go (non-desktop profiles only)
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

> The `install-all.sh` script is **for non-desktop profiles only**; for the `desktop` profile use the Plugins panel above.

On the desktop you must **quit with Cmd+Q and reopen** (no HMR — installing does not take effect immediately). To uninstall, remove it in the Plugins panel; for non-desktop profiles use `dsh plugin --profile web remove dsh-npie-notify`.

## How to use

### When it pops up (two triggers, both are required)

| When it pops up | Criterion | Message |
|---|---|---|
| Turn finished | `running` changes from true to false | title = session name, body = `Completed · Took 3 min 12 sec` |
| **Pending interaction** | `pendingInteraction` changes from "none" to "present" | title = session name, body = `Waiting for your answer` / `Waiting for you to confirm the plan` / `Waiting for your approval of an operation` |

The second one is not just a nice-to-have: **after DSH pops up a question card / approval card, the turn does not end** (`running` stays true). If you only subscribe to `api-session/status`, the fact that "it is waiting for you" simply does not exist in the signal — if you are not at the computer, you will never know it is waiting, and it really is waiting.

## Configuration

Written in the profile's `~/.dsh/profiles/<profile>/cordis.patch.yml` (overrides the plugin's built-in defaults):

```yaml
- id: npie-notify
  config:
    mode: always            # off | background | always
    minDurationMs: 0        # 短于这个时长不打扰（毫秒）；「在等你」不受它限制
    includeSubagents: false # 子代理会话结束是否也弹
    notifyOnInput: true     # 在等你操作时是否也弹
```

| Mode | Behavior |
|---|---|
| `off` | Never pop up |
| `background` | Pop up **only when the window is not in the foreground**. Criterion: `document.visibilityState === 'hidden'` |
| `always` | Pop up on every turn finish / every time your interaction is needed |

After changing the config you **must quit and reopen DeepSeek Harness** (the host-side `config` is fixed at `apply` time); an in-page refresh only affects the value read on the next turn.

## Version and compatibility

- **Supported range**: top-level `engines.dsh` declares `>=0.2.3-alpha.4`; the desktop 0.4.1-alpha.1 compatibility gate evaluates semver with `includePrerelease: true`, so it falls inside the range.
- **0.4.1-alpha.1 adaptation**: verified against the desktop 0.4.1-alpha.1 `app.asar` that `uiSession:sessionStatus` (`getSnapshot` / `subscribe` / `pendingInteraction` / `sameSessionStatus`), the `api-session/status` event, `webServer.register` (`auth` defaults to `required`) and the `clientModules` contract all remain valid; all 44 tests pass.
- **Key adaptation in 0.2.3**: From 0.2.3 on, "pending interaction" is provided by a standalone Cordis service (`uiSession:sessionStatus` since 0.4.0). This plugin obtains it with `ctx.inject(['uiSession', 'uiSession:sessionStatus'], ...)`; when the injection is unavailable, it automatically falls back to the `api-session/status` channel. Older versions read `sessionStatus` as a property of `uiSession`, which throws an error — this plugin avoids that.
- **Route authentication**: From 0.2.3 on, WebServer routes require authentication by default. This plugin's trust boundary uses **the session cookie that only the main process can inject** (on the desktop, under `dsh-app://app`, `Origin`/`Host` are removed by the forwarding layer, so you cannot rely on comparing same-origin), and it was measured to work correctly under 0.2.3-alpha.4. Not re-verified by packet capture on the 0.4.0 desktop: in an isolated web host `/api/npie-notify/log` answers 403 because no desktop forwarding layer injects that cookie — expected noise there.
- **Build artifact**: `client.js` is generated inline by `build.mjs`, with `source-sha1` in its header; a Git install pulls the artifact already committed in the repository and does not run a build.

## How it works

The first version used the host half + `osascript`, with poor results: **the notification was attributed to "Script Editor", and clicking it even popped up Script Editor's open-file dialog**. There is no fixing this path — notifications raised by `osascript` belong to the system script host.

The correct approach is to use the renderer's `new Notification(...)`: only it can get DSH's own app name, icon, click behavior, and "Do Not Disturb" policy. And `⌘W` closing the window is only `window.hide()` — **the renderer process is still alive**, so it can still pop up notifications after the window is closed.

The only gap is "clicking the notification to bring the window back": the renderer has no bridge to show a window, and `window.focus()` cannot bring back a hidden BrowserWindow. Hence:

```
Browser half                                Host half
api-session/status (id, running)
   └─ wire.js state machine
        └─ new Notification()  ──click──►  POST /api/npie-notify/focus
                                              └─ open dsh://open
                                                   └─ app activate → window.show() + focus()
On install GET /api/npie-notify/config  ◄────────  normalizeConfig(config)
Each step logs POST /api/npie-notify/log  ────────►  ~/.dsh/npie-notify.log
```

`dsh://` is a protocol registered by the app itself (`CFBundleURLSchemes` in `Info.plist`); the `open-url` handler calls `focusPrimaryWindow()`. Measured: after `open dsh://open`, the foreground app becomes `com.deepseek.dsh`.

## Two pitfalls we hit (read this before changing the code)

### 1. The desktop renderer is not on `http://127.0.0.1`, and the `Origin` header is removed

The renderer runs on the custom protocol `dsh-app://app`; all requests are forwarded by the main process's `forwardWebRequest` to the host port, and during forwarding it **removes `origin` / `host` / `cookie` / `sec-fetch-site`** and then injects the host's own session cookie into `cookie`.

So the standard approach of "checking whether `Origin` and `Host` are same-origin" is **always false here**: the route always returns 403, every log event from the browser half is swallowed, and it looks as if "the plugin never loaded at all".

The trust boundary now rests on **the session cookie that only the main process can inject** (the page itself cannot get it — `forwardWebRequest` strips `set-cookie` from the response). The capability ceiling is still only "bringing the DSH window to the front".

### 2. The browser half's `apply(ctx, config)` cannot get the config

When the client loader creates the entry it only passes `{ name: id }` (`ClientModuleEntries.create`), and the startup manifest only has `id/url/inject/immediately/external` — **no config field**. So the second argument of `apply` is always `undefined`, `normalizeConfig` falls back to the defaults all the way (`background` + 8000ms), and `mode: always` written in `cordis.patch.yml` **has no effect at all**.

The config has to be fetched manually: the host half opens a `GET /api/npie-notify/config`, and the browser half fetches it once on installation and refreshes it again at the start of every turn. On the host side, `apply(ctx, config)` gets the config normally.

> A side note: `dsh.client.immediately` does **not** mean "activate immediately"; it only makes the page prefetch this bundle (`prefetchImmediateTier()` in `web-frontend`), and has nothing to do with whether `apply` runs. Do not waste time on this when troubleshooting "the plugin did not take effect".

## Diagnostics

`~/.dsh/npie-notify.log`, one JSON log event per line:

| event | Meaning |
|---|---|
| `apply` | The browser half was installed. **Without this line, the plugin did not load** — it is not a case of "loaded but did not pop up" |
| `config` / `config-error` | The effective config obtained (or why it was not obtained) |
| `subscribed` / `subscribed-ui-session` | The two subscriptions to `api-session/status` and `uiSession:sessionStatus` |
| `ui-session-shape` / `ui-session-error` | `uiSession` has an unexpected shape (may change after an upgrade), with the actual field names attached |
| `graph entries=…` | All plugin ids in the host-side startup manifest (written by the host half) |
| `trace-status` | Every `(sessionId, running)` received |
| `trace-pending` | Every `(sessionId, kind)` received, with `previous` and `known` (`known=false` is the baseline; no pop-up) |
| `trace-decide` / `trace-decide-input` | The criterion result `{ ok, reason }` — **it writes down exactly which gate blocked it** |
| `notify` / `notify-shown` / `notify-threw` / `notify-unavailable` | The delivery chain |
| `trace-deliver` / `trace-deliver-input` | Whether delivery succeeded |

## Source structure

| File | Description |
|---|---|
| `notify-core.js` | Pure functions: config normalization, duration formatting, and the single criterion for **whether to pop up** (returns `{ok, reason}`) |
| `wire.js` | State machine: only `running → false` counts as a turn finish; the execution layer is injected via ports |
| `adapter.js` | Browser adapter layer: visibility, `Notification`, config fetching, and clicking back to the window |
| `build.mjs` | **Inlines** the three above into `client.js` (zero dependencies, no esbuild to install) |
| `client.js` | Generated artifact, **do not edit by hand**. It has `source-sha1` in the header, which the tests use to check freshness |
| `index.js` | Host half: the three routes `focus` / `config` / `log` |

There is only one source for the decision logic: `client.js` is assembled by `build.mjs` from `notify-core.js` + `wire.js` + `adapter.js`, so the two sides cannot drift.

The adapter layer **reads the file** from `adapter.js` instead of writing it as a template string: if a single backtick appears in the template string (for example, wrapping a function name in backticks in a comment), the string closes early and the artifact becomes a syntactically valid subtraction chain — the build passes, all tests are green, and the app does not start.

## Known limitations

- Under the `background` mode, when DSH is visible on another monitor but not in the foreground, `visibilityState` is still `visible` and no pop-up occurs. This is inherent to the renderer's visibility criterion.
- A manual "stop" by the user also goes through `running → false` and counts as a turn finish as well.
- Notification permission: Electron's first pop-up goes through system authorization (the main process's `setPermissionRequestHandler` returns `true` for non-`media` permissions and does not block).
- The settings card (changing the three values above in the DSH settings page) is not built yet; for now changing the config requires editing yaml + restarting.

## Development

### Taking effect

After changing the logic: `node build.mjs` (otherwise the tests' freshness assertion will fail). **There is no HMR on the desktop side; after installing the plugin you must quit and reopen DeepSeek Harness.**

### Tests

```bash
node build.mjs && node --test test/*.mjs
```

- `test/state-machine.mjs` — runs `createNotifier` directly with fake ports + an injected clock: `false → false` does not count, repeated `running` does not reset the start point, two sessions do not interfere, the `minDuration` gate, `meta`/`notify` errors do not propagate, `trace` records the criterion, and `urgent` bypasses the duration gate.
- `test/client-bundle.mjs` — **actually runs the `client.js` artifact**: uses vm to create `window.__ModuleLoader__` / `document` / `location` / `Notification` / `fetch` / `uiSession`, walks the full loading chain, and asserts: the notification is really constructed, the title comes from the session, `onclick` really requests the focus route, the config really comes from the host route (not the second argument of `apply`), `reason` is written to the log when a gate blocks it, a "waiting for you" pop-up fires when `pendingInteraction` appears, **a card already pending at installation time does not pop up** (baseline), the same pending occurrence pops up only once, and when the `uiSession` shape drifts it leaves evidence and keeps the fallback channel.
- `test/host-routes.mjs` — runs the handlers of the three host routes for real with minimal stubs: the cookie gate (including an "arbitrarily made-up short string"), methods, config normalization, and external-site origin. The log path is redirected with `NPIE_NOTIFY_LOG` so the real log is not polluted.

## License

[MIT](../LICENSE) © Banny
