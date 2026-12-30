<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-searchx — Host-side Remote service for session search: cross-session pagination, event retrieval, tool-output location

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

[← Back to dsh-npie-hostkit](../README.md)

> This plugin is part of dsh-npie-hostkit: the host-side search service behind the search panel.

The host-side capability service for the "Session Search Panel" (`dsh-npie-search`). It exposes the host's full-text search (`ctx.sessionSearch`) and session-event reading (`ctx.sessionQuery`) capabilities to the browser-side search panel through DSH's Typert Remote mechanism.

[← Back to dsh-npie-hostkit](../README.md)

## Installation

This plugin **must** be used together with `dsh-npie-search`. Installed on its own, it has no UI.

**Desktop app (desktop profile)**: the desktop profile is managed exclusively by Electron, and the CLI reports `error: profile "desktop" is managed exclusively by the Electron application`. Install it from the DSH **Plugins panel → Add plugin** by entering:

```text
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
```

**Web and other non-desktop profiles** can use the CLI:

```bash
# Install this plugin only (non-desktop profile)
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
# Install all seven plugins in one go (non-desktop profiles only)
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

On the desktop app, after installing you need to **fully quit DeepSeek Harness with Cmd+Q and reopen it**; a browser hard refresh is not enough (host-side changes require a restart).

Uninstall: remove it from the Plugins panel on desktop; on non-desktop profiles use `dsh plugin --profile web remove dsh-npie-searchx`.

## What it does

Three Remote methods, called by the browser via `globalThis.__npieSearchX`:

| Method | Purpose |
|---|---|
| `searchSessions` | Cross-session full-text search via `ctx.sessionSearch.stream`, breaking through the browser-side `sessions.searchStream` hard limit of 20 results |
| `searchEvents` | Within-session search via `ctx.sessionSearch.searchSession`, covering prompt / response / thinking / tool-call / tool-result fields (tool-output search depends on the core's `indexToolResults` setting) |
| `readEvent` | Read a specified event and its surrounding context, for locating a specific turn (via `ctx.sessionQuery.readEvent`) |

## How to use

Run in the browser Console:

```js
globalThis.__npieSearchX.ready   // should be true
await globalThis.__npieSearchX.searchSessions({ query: '搜索', limit: 60 })
```

A return of `count > 20` means breaking the 20-result limit is effective. The full self-check script for the three capabilities is at `dsh_web/docs/searchx-selfcheck.js`.

## Version and compatibility

- **Supported range**: top-level `engines.dsh` declares `>=0.2.3-alpha.4`; the desktop 0.4.1-alpha.1 compatibility gate evaluates semver with `includePrerelease: true`, so it falls inside the range.
- **0.4.1-alpha.1 adaptation**: 0.4.1 removed `sessionQuery.searchSessions` / `sessionQuery.searchEvents`. This plugin now uses `ctx.sessionSearch.stream` for cross-session search (`origins: [null, 'rewind']`, `requireCwd: true`, `fields: ['prompt', 'response']`, matching the old message-only scope) and `ctx.sessionSearch.searchSession` for within-session search, mapping `match.field` back to event-type strings (`prompt` → `user/message`, `response`/`thinking` → `assistant/message`, `tool-call` → `tool/call`, `tool-result` → `tool/result`). `readEvent` still uses `sessionQuery.readEvent`, and the anchor-key rule matches 0.4.1 `conversationContextKey`. All 22 tests pass, exposing the three Remote methods `searchSessions` / `searchEvents` / `readEvent`.
- **0.4.0-alpha.1 adaptation**: the client injection key migrated to `remote:npieSearchX`; the `TypertRemoteService` contract was verified against the desktop build.
- **0.2.3-alpha.4 compatibility fix**: Earlier versions declared `@deepseek-ai/dsh-typert-protocol` as a version-pinned `peerDependencies`, which DSH's compatibility gate judged as "incompatible". It now uses a plugin-bundled copy (the protocol package's source is byte-identical from alpha.3 to alpha.4, and cross-copy type checks rely on `Symbol.for`), the version declaration is unified under `engines.dsh`, and an `npm test` version gate guard has been added.

## How it works

- Host-side dependencies: `sessionSearch` (`stream` / `searchSession`, provided by `@deepseek-ai/dsh-session-search-sqlite`) and `sessionQuery` (`listSessions` / `readEvent`, provided by `@deepseek-ai/dsh-session-query-sqlite`); neither is used on the browser side.
- `@deepseek-ai/dsh-typert-protocol` comes from the copy in the plugin's own `node_modules` (pinned in `devDependencies`) and is deliberately **not** declared as a `peerDependencies` entry.
  Declaring it as a peer with a pinned version makes DSH's compatibility gate compare that declaration against the running core version, so every core upgrade would mark the plugin incompatible.
  The protocol source is byte-identical between 0.2.3-alpha.3 and alpha.4, and cross-copy type checks rely on `Symbol.for`, so the bundled copy runs on the newer core unchanged.
- Visibility rules copied from the official 0.4.1 `searchStream`: only return sidebar-visible sessions where `cwd` exists and `origin` is `null` or `rewind`, excluding child sessions and side sessions.
- Time budget: cross-session search has an 800ms per-call limit, aborting the stream and returning collected results on timeout; within-session `total` is capped at `min(500, maxLimit)` (default 100), and `hasMore` is passed through from the core result.

## Changelog

- 2026-12-07 0.0.2 (0.4.1 adaptation): migrated to `ctx.sessionSearch` (`stream` / `searchSession`), dropping the dependency on `sessionQuery.searchSessions` / `searchEvents`; fields map back to event types; tests expanded to 22.
- 2026-12-06 0.0.2: Fixed the "incompatible" verdict from DSH 0.2.3-alpha.4 — removed the version-pinned `@deepseek-ai/dsh-typert-protocol` peer, moved the version declaration to the loose `engines.dsh` range, and added a `npm test` gate guard.
- 2026-12-03 Initial version: three Remote methods + permission filtering + pagination/time budget; added standard icon and Chinese name.

## License

[MIT](../LICENSE) © Banny
