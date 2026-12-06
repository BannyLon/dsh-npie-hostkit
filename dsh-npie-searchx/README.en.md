# dsh-npie-searchx

The host-side capability service for the "Session Search Panel" (`dsh-npie-search`). It exposes the host's internal `sessionQuery` capability to the browser-side search panel through DSH's Typert Remote mechanism.

## Version and compatibility

- **Supported range**: The `dsh.engines.dsh` declaration in `package.json` is a loose range that covers 0.2.3-alpha.4.
- **Tested version**: Registration tests have been run successfully on DeepSeek Harness **0.2.3-alpha.4** (1 test, all green), exposing the three Remote methods `searchSessions` / `searchEvents` / `readEvent`.
- **0.2.3-alpha.4 compatibility fix**: Earlier versions declared `@deepseek-ai/dsh-typert-protocol` as a version-pinned `peerDependencies`, which DSH's compatibility gate judged as "incompatible". It now uses a plugin-bundled copy (the protocol package's source is byte-identical from alpha.3 to alpha.4, and cross-copy type checks rely on `Symbol.for`), the version declaration is unified under `dsh.engines.dsh`, and an `npm test` version gate guard has been added.
- **Avoided API removal**: 0.2.3-alpha.1 removed `ctx.sessionQuery.inspectSession`; this plugin only uses `searchSessions` / `searchEvents` / `readEvent` / `listSessions` and does not touch the removed API.

## What it provides

Three Remote methods, called by the browser via `globalThis.__npieSearchX`:

| Method | Purpose |
|---|---|
| `searchSessions` | Cross-session full-text search with looped cursor pagination, breaking through the browser-side `sessions.search()` hard limit of 20 results |
| `searchEvents` | Search events within a session, matching all event types including `tool/result` (tool output search) |
| `readEvent` | Read a specified event and its surrounding context, for locating a specific turn |

## Dependencies and boundaries

- Host-side dependency on `sessionQuery` (provided by `@deepseek-ai/dsh-session-query-sqlite`), not used on the browser side.
- `@deepseek-ai/dsh-typert-protocol` comes from the copy in the plugin's own `node_modules` (pinned in `devDependencies`) and is deliberately **not** declared as a `peerDependencies` entry.
  Declaring it as a peer with a pinned version makes DSH's compatibility gate compare that declaration against the running core version, so every core upgrade would mark the plugin incompatible.
  The protocol source is byte-identical between 0.2.3-alpha.3 and alpha.4, and cross-copy type checks rely on `Symbol.for`, so the bundled copy runs on the newer core unchanged.
- Permission rules copied from the official `dsh-api-session-controller/src/list.ts`: only return sidebar-visible sessions where `cwd` exists and `origin` does not, excluding child sessions and side sessions.
- A work budget is set: at most 3 pages of pagination and an 800ms per-call time limit, to avoid freezing the UI on large sessions.

## Installation

This plugin **must** be used together with `dsh-npie-search`. Installed on its own, it has no UI.

In the profile's `package.json`:

```jsonc
{
  "dependencies": {
    "dsh-npie-searchx": "link:<本目录绝对路径>"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-npie-searchx"]
    }
  }
}
```

After editing, quit the app with `Cmd+Q` and reopen it (host-side changes require a restart).

## Verification

Run in the browser Console:

```js
globalThis.__npieSearchX.ready   // 应为 true
await globalThis.__npieSearchX.searchSessions({ query: '搜索', limit: 60 })
```

A return of `count > 20` means breaking the 20-result limit is effective. The full self-check script for the three capabilities is at `dsh_web/docs/searchx-selfcheck.js`.

## Changelog

- 2026-12-06 0.0.2: Fixed the "incompatible" verdict from DSH 0.2.3-alpha.4 — removed the version-pinned `@deepseek-ai/dsh-typert-protocol` peer, moved the version declaration to the loose `dsh.engines.dsh` range, and added a `npm test` gate guard.
- 2026-12-03 Initial version: three Remote methods + permission filtering + pagination/time budget; added standard icon and Chinese name.

## License

MIT
