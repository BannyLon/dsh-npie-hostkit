<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-search — Session search panel: title + full text, workspace grouping, keyboard control, match highlighting

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

[← Back to dsh-npie-hostkit](../README.md)

> This plugin is part of dsh-npie-hostkit: replace the sidebar search with a centered session search panel.

Replace the "small search box that expands in place" in the DeepSeek Harness left sidebar with a centered **session search panel**: title search, full-text search, grouping by workspace, keyboard operation, match highlighting, and locating a specific turn within a session. Full-text search paginates across sessions via the companion host-side service `dsh-npie-searchx`; without it, the panel automatically falls back to the host's built-in search and still works.

> This is a plugin for the **DeepSeek Harness desktop app**. After installing, you need to fully quit with `Cmd+Q` and reopen it; a browser hard refresh is not enough.

[← Back to dsh-npie-hostkit](../README.md)

## What it does

- **Centered panel, focused on open**: press `⌘K` (or click the "Search sessions" button in the sidebar); the large input box is focused immediately, and clicking the magnifying glass in the top-left shows "recent searches" — don't click if you don't want to see it (nothing pops up by default).
- **Four categories + workspace grouping**: All / Sessions / Workspaces / Archived; results are grouped by workspace, each group heading shows the number of matches.
- **Every result carries a relative time and a match snippet**: such as "3 days ago", with keywords highlighted; archived sessions appear only in the "Archived" category, grayed out, and Enter restores them.
- **An empty query still shows something**: the 10 most recent sessions.
- **Only real matches survive**: the host's full-text index also indexes memory blocks injected into messages, which produces plenty of false hits; the panel recognizes and drops them from snippets (for both session-level and event-level results), recounts matches from the cleaned set, and anchors the visible snippet window on the keyword so highlights land on the first line.
- **Three advanced capabilities** (require `dsh-npie-searchx`, see below): full-text search beyond the host's 20-result limit (up to 100 results), tool output search (`tool/result`), and locating a specific turn within a session.
- **Failure is contained**: any step failing only means "a feature doesn't work" — it never causes a blank screen or crashes the app.

## Install

**Desktop (recommended)**: the desktop profile is managed exclusively by Electron, so driving it with the CLI fails with `error: profile "desktop" is managed exclusively by the Electron application`. In DSH, open **Plugins → Add plugin** and enter:

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-search
```

**CLI (non-desktop profiles such as web only)**:

```bash
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-search
```

The three advanced capabilities depend on the sibling plugin **`dsh-npie-searchx`** in the same directory (the host-side Remote service). Both must be installed and enabled:

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
```

To install all seven plugins in one go (the script is **for non-desktop profiles only**; it defaults to desktop, which does not work — do not use it on desktop):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

On desktop, **quit DeepSeek Harness completely with Cmd+Q and reopen it** after installing — a browser refresh is not enough.

To uninstall: `dsh plugin --profile web remove dsh-npie-search` on non-desktop profiles; on desktop, remove it from the Plugins panel.

If you only want the basic panel (without those three advanced capabilities), you can install only `dsh-npie-search` — it will fall back to the host's built-in search and still work.

## How to use

Press `⌘K` (or click the "Search sessions" button in the sidebar), and a panel pops up in the center of the screen:

- **Large input box**, focused as soon as it opens; click the magnifying glass in the top-left to see "recent searches", don't click if you don't want to see it (nothing pops up by default)
- **Four categories**: All / Sessions / Workspaces / Archived
- **Grouped by workspace**, each group heading shows the number of matches
- Each result has a **relative time** (such as "3 days ago") and a **match snippet**, with keywords highlighted
- Archived sessions only appear in the "Archived" category, grayed out; press Enter to restore
- With an empty query, the 10 most recent sessions are shown, so there's something to see when you open it

**Keyboard operation**:

| Key | Action |
|---|---|
| `↑` / `↓` | Move up/down through results |
| `↵` | Open the selected session |
| `⌘↵` | Switch categories |
| `Esc` | Clear the search term first, press again to close the panel |
| `Tab` | Focus cycles only within the panel |

## Configuration

These three capabilities depend on the sibling plugin **`dsh-npie-searchx`** in the same directory (the host-side Remote service). Both must be installed and enabled.

| Capability | How to use | Effect |
|---|---|---|
| **Beyond 20 results** | Just search normally | Full-text search is no longer stuck at the host's 20-result limit, up to 100 results |
| **Tool output search** | After finding a session, click "⌕ events" on the right side of the result row | Search events within that session, including `tool/result` (tool output) |
| **Locate a specific turn** | After expanding the event list, click one of the entries | Shows "No. N · type · context X/Y", locating that message |

### How to confirm these three are actually working

The most reliable way is to use the self-check script, bypassing the UI and calling the underlying interface directly:

1. Open the app, press `F12` to open developer tools, and click **Console**
2. Open `docs/searchx-selfcheck.js`, copy the entire text and paste it into the console, then press Enter
3. Look at the three sections of output, each with a `✓ success` / `⚠` / `✗` verdict

If `__npieSearchX does not exist` or `Remote not ready`, first restart the app with `Cmd+Q` and try again.

(You don't need to run this script in daily use; it's only for confirmation during acceptance testing. The self-check script and the special report are not shipped with this open-source repo; they live only in the `dsh_web/docs/` workspace.)

## Version and compatibility

- **Supported range**: The `dsh.engines.dsh` declaration in `package.json` is `>=0.1.2-alpha.2 || >=0.1.5-rc.2 || >=0.1.7-alpha.2`.
- **Supported range**: top-level `engines.dsh` declares `>=0.2.3-alpha.4`; the desktop 0.4.1-alpha.1 compatibility gate evaluates semver with `includePrerelease: true`, so it falls inside the range.
- **0.4.1-alpha.1 adaptation**: 0.4.1 removed `sessions.search`, so full-text search migrated to `sessions.searchStream` (`matches` / `done` frames); desktop `app.asar` services and slots (`slots`, `locale`, `sessions`, `workspaces`, `uiWorkspace`, `shortcuts`, `shell.overlay`) and shortcut protocol semantics were verified to remain valid; all 76 tests and 49 panel probe assertions pass.
- **Dependent service**: Full-text search paginates across sessions via the companion host-side service `dsh-npie-searchx` (Typert Remote); when the remote is not ready, fails, times out, or returns an empty result, it automatically falls back to the host's `sessions.searchStream` without interrupting functionality. Installing both together is recommended.
- **Build artifact**: `client.js` is generated by `build.mjs` and carries a `source-sha1` in its header; a Git install pulls the committed artifact from the repository and does not run a build. After changing the source, self-check with `node build.mjs --check`.
- **Known boundaries**: Narrow screens/touch screens have not been verified on a real device; the panel shrinks to `100vw - 32px`.

## How it works

### How ⌘K is taken over

The desktop main process intercepts the shortcut in `before-input-event`, so the renderer never receives `keydown`; therefore you **must** go through the host's own shortcut system.

The plugin registers a new command `npie.searchPanel.open`, with no key binding by default (to avoid colliding with the host's `session.search`). On first launch, it uses the host's "explicit key remapping" to move `⌘K` over, and sets the host's command to unbound at the same time. This is done only once (tracked via `dsh.npie-search.claimed.v1`); after that, you change keys yourself in the settings page and the plugin no longer interferes.

> Note: If you change the host search back to `⌘K`, the two commands will conflict and one of them will stop working. If you want to use this plugin, don't change it back.

The 0.3.0-rc.1 host narrows this path further. All four points below were measured this round — they are here so the next person does not have to rediscover them:

- **The revision never sits still.** Every command registration runs `syncDefinitions()` → `setDefinitions()` → `accept()`, and `accept()` mints a fresh revision each time. Plugins register their commands during startup, so **the revision in hand is always stale by the next call** and `edit` answers `stale`. Read the published snapshot before each attempt, and retry only when "the revision just read ≠ the one actually sent last" (at most 6 attempts, 120 ms apart); re-sending the same value is `stale` again, so it buys nothing.
- **Order matters.** A `set` that would take over another command's **default** binding is rejected as `conflict` (`conflicts: ['session.search']`), so you must **release the host's binding first (`set null`) and claim afterwards**. "Claim, then release" never succeeds on 0.3.0.
- **Roll back on failure.** If the claim fails, `session.search` is reset — you do not lose `⌘K` for nothing.
- **The browser build does not take over.** For `runtime === 'web'` the host keeps a browser-reserved-key allowlist, `⌘K` is not on it, and `bindingIssue()` reports `unsupported-browser` (that is not "someone else holds the key" — `conflicts` is an empty array). Electron desktop is exempt: on `dsh web`, `⌘K` staying with the host is host policy, not a broken plugin.

### What it doesn't do

- Does not modify host source code
- Does not modify session data (not a single byte)
- Does not hack CSS class names (only recognizes the host's own anchors and button `aria-label`s)
- Does not take over existing host command IDs

Failure at any step only means "a certain feature doesn't work" — it won't cause a blank screen or crash the app:

| Failure point | Symptom |
|---|---|
| Command registration fails | Panel works normally, only `⌘K` won't open it; the sidebar button still opens it |
| Key remapping rejected | Same as above, `⌘K` still belongs to the host |
| searchx not installed/not ready | Full-text search falls back to the host interface (limited to 20 results), other features work normally |
| Remote search times out | Automatically falls back to the host interface after 1.5 seconds, no endless "searching" |
| React incompatible | Panel doesn't appear, one warning in the console |

## Known limits

- **Semantic search** is not implemented: the benefit/cost isn't worthwhile, and similar tools are also off by default.
- **Code blame to sessions** is not implemented: beyond the scope of a search plugin.
- **Narrow screens/touch screens** have no special adaptation: the panel shrinks to `100vw - 32px`, but touch has not been tested on a real device.

## Development

```bash
npm run build        # regenerate client.js from src/
npm run build:check  # verify client.js matches src/ (required before delivery)
npm test             # build check + 76 tests + 49 panel probe assertions
npm run probe        # browser probes only
```

The three source files each handle one layer:

- `src/core.js` — Pure functions: matching, symbol tokenization, time filtering, sorting, grouping, keyboard index. Does not touch the DOM, can be unit-tested directly.
- `src/view.js` — Panel view. **No JSX** (the host loader directly evals a single file, no Babel), everything uses `createElement`.
- `src/client.js` — Trigger and host integration: command registration, key remapping, button interception, remote search integration and fallback.

`build.mjs` not only concatenates but also self-checks the output (leftover import/export, `await` not inside `async`, empty exports will all fail the build) — this was learned from an incident, don't turn it off.

The special report `docs/session-search-comparison.md`: item-by-item comparison with similar GitHub solutions, the technical basis for host limitations, and a record of pitfalls. It is not shipped with this open-source repo; it lives only in the `dsh_web/docs/` workspace.

## License

[MIT](../LICENSE) © Banny
