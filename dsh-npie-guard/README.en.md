<div align="center">

<img src="./icon.svg" alt="Empty-Stop Guard" width="72" />

# Empty-Stop Guard

**When a model thinks and then stops without writing anything, this retries it. Optional, not for everyone.**

[中文](README.md) · English

[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](./LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![tests](https://img.shields.io/badge/tests-passing-brightgreen.svg)](./test)

</div>

---

## Have you seen this?

With thinking-capable models, you occasionally run into:

- The turn produces **absolutely nothing** — the cursor blinks and it's over
- No error, no hint, like nothing happened
- You send the same thing again and it works fine

Any thinking-capable model can hit this — official routes and third-party ones alike.

It isn't a network blip. The model genuinely stopped early.

---

## What it does

Let's be precise: **this is not a bug fix, it's a different trade-off.**

Sometimes a model **thinks and then just stops** — it streamed its thinking, wrote no text, called no tools. In DSH that is **legal**: it counts as "ended normally, just said nothing".

DSH does this on purpose. Its design notes say that misclassifying such a reply as a transport failure would trap models that legitimately stop after reasoning into a retry loop. So DSH only calls it empty under a very narrow condition — **zero content blocks**.

The catch: once the model streams thinking, there *is* a content block. So "thought and stopped" and "ended normally" look identical to DSH.

This plugin flips the trade-off: **treat "thinking only, no text" as a failure and retry it.**

| | Without it (DSH default) | With it |
|---|---|---|
| Model thinks then stops | Treated as a normal end; no text | Treated as a failure; handed to DSH to retry |
| The cost | Occasional turn with no text; you resend manually | A rare reply that meant to stay silent gets retried |
| Rewrites | — | **One rewrite per session**, then it fails honestly |

> Two different numbers — don't mix them up. **1 rewrite** is this plugin's gate; **5 retries** is DSH's own default cap. After a rewrite the turn fails and DSH retries it, so from your side you may see up to 5 retries, but the plugin only rewrites the first one.

**So it's an optional trade-off, not a must-have.** Care more about "never see a turn with no text"? Install it. Care more about "never override the model's own judgement"? Don't.

### About retry counts

After the rewrite, DSH's retry machinery takes over — **up to 5 attempts by default** (`DEFAULT_MAX_RETRIES` in `dsh-llm`).

But that number depends on your provider configuration:

- you may have changed `maxRetries`
- `EMPTY_RESPONSE` may have been removed from the retryable list, in which case the turn just fails without retrying
- with `always` mode, DSH has **no retry cap at all**

The last one is the dangerous case: a model that always stops after thinking would retry forever and keep billing.

So this plugin adds its own gate: **one rewrite per session**. Once the budget is spent, later occurrences pass through untouched, the turn fails honestly, and a warning is logged.

The counter is per-session and lives across requests — because DSH's retry re-issues a fresh request rather than replaying within one stream. It resets when a turn actually starts or ends.

## Install

Find your profile directory. Desktop uses `desktop`, web uses `web`:

```bash
cd ~/.dsh/profiles/<your-profile-name>
```

Not sure? Run `ls ~/.dsh/profiles/` and pick the one you actually use.

**Step 1** — add the dependency. Open `package.json` and add to `dependencies`:

```json
"dsh-npie-guard": "link:/your/path/to/dsh-npie-guard"
```

Replace `/your/path/to/` with wherever the plugin actually lives. If it's at `Documents/plugins/dsh-npie-guard` under your home, write `link:~/Documents/plugins/dsh-npie-guard`.

**Step 2** — in the same file, add one line to the `dsh.profile.bundles` array:

```json
"dsh-npie-guard"
```

**Step 3** — install:

```bash
pnpm install
```

**Step 4** — restart DSH.

> Host-plane changes need a restart. Without one, nothing is loaded.

---

## Verify it loaded

After restarting, the startup log should show:

```text
[npie-guard] 空停守卫已挂载（llm/stream）
```

If it's missing, check in order:

1. `grep npie-guard ~/.dsh/profiles/<your-profile-name>/package.json` — confirm **both** `dependencies` and `dsh.profile.bundles` are present
2. Make sure `pnpm install` succeeded and `node_modules/dsh-npie-guard` actually exists as a link
3. Make sure you actually restarted (closing the window is not enough)

### ⚠️ Order matters: install first, restart second

On startup DSH **rewrites** the `dsh.profile.bundles` array. It checks whether each entry resolves to a real package, and **silently drops the ones it cannot resolve** (`reconcile()` in `dsh-plugin-manager`).

So if you add the `bundles` entry, restart before running `pnpm install`, that entry is silently deleted — no error, it's just gone.

**Correct order:**

```bash
# 1. edit package.json (both dependencies and bundles)
# 2. install first
pnpm install
# 3. confirm the link was created
ls -l node_modules/dsh-npie-guard
# 4. only then restart DSH
```

If the entry is already gone, add it back, run `pnpm install`, then restart.

---

## Configuration

**There is nothing to configure** — it works as soon as it is mounted.

To turn it off, add one entry to your profile's `cordis.patch.yml`:

```yaml
- id: npie-guard
  disabled: true
```

That is DSH's built-in switch; no plugin code changes needed.

---

## When you don't need this

Being upfront about the limits, so you don't install it for nothing:

- **Your model produces no thinking output** — without reasoning content the trigger condition never lines up, so it would do nothing. Empty replies from such models are already caught by DSH itself
- **What you hit was a dropped connection** — that's a different error with its own retry logic
- **You've never seen a blank turn** — then skip it and save the startup cost

---

## How it works

<details>
<summary>For the curious — the actual check</summary>

DSH has **two independent adapters**. Each writes its own check, but they reach the same conclusion — both only count blocks, never look inside them.

**Path 1: `dsh-llm-pi-ai`** (OpenAI-compatible routes, third-party models, and pi-ai's built-in `deepseek` provider)

```js
case "stop":
  if (message.content.length === 0) return { kind: "error", failure: { code: EMPTY_RESPONSE_CODE } };
  return { kind: "stop" };
```

**Path 2: `dsh-llm-deepseek`** (the native DeepSeek Messages adapter)

```js
if (blocks.size === 0 && reason.kind === "stop") throw new LlmError("DeepSeek Messages returned no content", "EMPTY_RESPONSE");
```

Both share the same blind spot: they only count blocks.

When a model streams only thinking, `content` / `blocks` holds one reasoning block — **the count is not zero**. So it's judged a normal finish.

The plugin sits at the exit of every model call and inspects the incoming chunks. What counts as actionable output:

| Chunk | Actionable |
|---|---|
| Any text, even just spaces | ✅ yes |
| No text at all | ❌ no |
| Any tool call | ✅ yes |
| Reasoning content | ❌ no |
| Images / files / other blocks | ✅ yes |

> Note "even just spaces counts". That's deliberate, to match DSH. DSH checks `content.length`; whitespace-only text has length 1, so it isn't empty. Being stricter here would rewrite turns where the model intentionally replied with whitespace.

**One known edge case**: if a finish chunk is missing `reason` *and* carries only thinking, the plugin backfills `reason: stop` first, but the rewrite decision uses the original chunk. So that turn is **not** rewritten — it is treated as a normal end.

The impact is small: a well-behaved adapter never sends a finish without `reason` (and a warning is logged when it happens). It's documented because it does exist.

Only when *both* conditions hold — the finish reason is a normal stop **and** there is no actionable output — does it rewrite the chunk into a retryable empty response.

`EMPTY_RESPONSE` is already in DSH's default retryable list, so the rewrite triggers a retry automatically.

</details>

---

## Pitfalls I hit

All mine, written down so you don't repeat them:

| Pitfall | Consequence | Handling now |
| --- | --- | --- |
| Exported `Config` as Standard Schema | Plugin crashed on load: `Cannot read properties of undefined (reading 'kind')` | No `Config` export; config validated inside the code. DSH only accepts native Schemastery |
| Passed through a finish chunk missing `reason` | DSH's assembler read `undefined.kind` and the whole turn failed | Backfills a default |
| Used `ctx.effect` to dispose `ctx.on`'s return | Double cleanup on unload, throwing | `ctx.on` cleans up with the fiber; no wrapper needed |

All three are covered by tests so they can't regress.

---

## Tests

```bash
npm run check
```

49 cases covering:

- classification of every chunk type (including empty objects and invalid input)
- reasoning-only stops get rewritten
- fully empty stops get rewritten
- **finishes with text or tool calls are not rewritten** (the most important one — prevents false positives)
- `max-tokens`, `tool-calls`, content-filter and other reasons pass through untouched
- error finishes aren't double-rewritten
- intermediate chunks are neither dropped nor added
- finishes missing `reason` get backfilled, **with a warning logged**
- **per-session rewrite budget**: past the budget it passes through and warns; never loops
- consecutive calls share one budget (simulates a real retry)
- whitespace-only text counts as content (matches DSH, no false rewrites)
- malformed chunks never throw
- icon, locale, and manifest upgrade guards

---

## Version & Compatibility

- **Supported range**: top-level `engines.dsh` declares `>=0.2.3-alpha.4`; the desktop 0.4.1-alpha.1 compatibility gate evaluates semver with `includePrerelease: true`, so it falls inside the range.
- **0.4.1-alpha.1 adaptation**: verified against the desktop 0.4.1-alpha.1 `app.asar` that `agent/pre-step` and `llm/stream` remain interceptable waterfalls, `EMPTY_RESPONSE` remains in `DEFAULT_RETRYABLE_CODES`, and stream chunks still include `text-delta` / `tool-call-delta` / `block-start`; all 52 tests pass. The plugin does not listen to `agent/request-error` (which 0.4.0 replaces with `agent/request-finish`).

## Source

The idea comes from NetEase Youdao's [LobsterAI](https://github.com/netease-youdao/LobsterAI) (MIT), `dsh-bundles/lobsterai-host/plugins/empty-stop-guard.mjs`.

They hit the same problem in a real product and wrote this guard for it. DSH's own design notes acknowledge such replies are "legal but useless" — they never claim it cannot happen.

This is a rewrite, not a copy. Specifically:

- dropped all its dependencies on `model-bridge`, `shared-state`, and its own retry table
- the original lists its own retryable codes; after verifying `EMPTY_RESPONSE` is already in DSH's default list, that's omitted
- **the original already has `typeof chunk === 'object'` style guards** — those are not my addition. What I added is backfilling a missing `reason`, and it logs a warning when doing so
- **added a per-turn rewrite cap** (the original has none): DSH's `always` mode has no retry limit, so without a gate it would loop forever
- judgement matches DSH (whitespace-only text counts as content); the original is stricter

The original caps retries at 3; this one sets no such number and follows DSH's own configuration.

Attribution retained per the MIT license.

## License

[MIT](./LICENSE)
