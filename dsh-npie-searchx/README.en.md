<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-searchx — Host-side Remote service for session search: cross-session pagination, event retrieval, tool-output location

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.0--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

[← Back to dsh-npie-hostkit](../README.md)

> This plugin is part of dsh-npie-hostkit: the host-side search service behind the search panel.

The host-side capability service for the "Session Search Panel" (`dsh-npie-search`). It exposes the host's internal `sessionQuery` capability to the browser-side search panel through DSH's Typert Remote mechanism.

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
| `searchSessions` | Cross-session full-text search with looped cursor pagination, breaking through the browser-side `sessions.search()` hard limit of 20 results |
| `searchEvents` | Search events within a session, matching all event types including `tool/result` (tool output search) |
| `readEvent` | Read a specified event and its surrounding context, for locating a specific turn |

## How to use

Run in the browser Console:

```js
globalThis.__npieSearchX.ready   // should be true
await globalThis.__npieSearchX.searchSessions({ query: '搜索', limit: 60 })
```

A return of `count > 20` means breaking the 20-result limit is effective. The full self-check script for the three capabilities is at `dsh_web/docs/searchx-selfcheck.js`.

## Version and compatibility

- **Supported range**: top-level `engines.dsh` declares `>=0.2.3-alpha.4`; the desktop 0.4.0-alpha.1 compatibility gate evaluates semver with `includePrerelease: true`, so it falls inside the range.
- **0.4.0-alpha.1 adaptation**: the client injection key migrated to `remote:npieSearchX`; host-side `sessionQuery` and `TypertRemoteService` contracts were verified against the desktop build. All 9 tests pass, exposing the three Remote methods `searchSessions` / `searchEvents` / `readEvent`.
- **0.2.3-alpha.4 compatibility fix**: Earlier versions declared `@deepseek-ai/dsh-typert-protocol` as a version-pinned `peerDependencies`, which DSH's compatibility gate judged as "incompatible". It now uses a plugin-bundled copy (the protocol package's source is byte-identical from alpha.3 to alpha.4, and cross-copy type checks rely on `Symbol.for`), the version declaration is unified under `dsh.engines.dsh`, and an `npm test` version gate guard has been added.
- **Avoided API removal**: 0.2.3-alpha.1 removed `ctx.sessionQuery.inspectSession`; this plugin only uses `searchSessions` / `searchEvents` / `readEvent` / `listSessions` and does not touch the removed API.

## How it works

- Host-side dependency on `sessionQuery` (provided by `@deepseek-ai/dsh-session-query-sqlite`), not used on the browser side.
- `@deepseek-ai/dsh-typert-protocol` comes from the copy in the plugin's own `node_modules` (pinned in `devDependencies`) and is deliberately **not** declared as a `peerDependencies` entry.
  Declaring it as a peer with a pinned version makes DSH's compatibility gate compare that declaration against the running core version, so every core upgrade would mark the plugin incompatible.
  The protocol source is byte-identical between 0.2.3-alpha.3 and alpha.4, and cross-copy type checks rely on `Symbol.for`, so the bundled copy runs on the newer core unchanged.
- Permission rules copied from the official `dsh-api-session-controller/src/list.ts`: only return sidebar-visible sessions where `cwd` exists and `origin` does not, excluding child sessions and side sessions.
- A work budget is set: at most 3 pages of pagination and an 800ms per-call time limit, to avoid freezing the UI on large sessions.

## Changelog

- 2026-12-06 0.0.2: Fixed the "incompatible" verdict from DSH 0.2.3-alpha.4 — removed the version-pinned `@deepseek-ai/dsh-typert-protocol` peer, moved the version declaration to the loose `dsh.engines.dsh` range, and added a `npm test` gate guard.
- 2026-12-03 Initial version: three Remote methods + permission filtering + pagination/time budget; added standard icon and Chinese name.

## License

[MIT](../LICENSE) © Banny
