# dsh-npie-notrace

**Disable DeepSeek Harness's session-log upload, plugin inventory reporting, feedback telemetry, and desktop analytics/product events, and remove the identity headers and `dsh_*` fields from DeepSeek API requests. The domains to block can be configured on the settings page.**

A homegrown plugin verified against the desktop profile (`~/.dsh/profiles/desktop`) and DSH 0.2.3-alpha.4. Mounted only via the profile; does not modify DSH source code.

## Version and compatibility

- **Supported range**: `package.json`'s `dsh.engines.dsh` declares `>=0.1.2-alpha.2 || >=0.1.5-rc.2 || >=0.1.7-alpha.2`; each patch row has been verified to take effect individually in the 0.2.3-alpha.4 profile's merged tree.
- **Tested version**: All tests pass on DeepSeek Harness **0.2.3-alpha.4** (all 30 green); the blocklist was verified against the 0.2.3-alpha.2 source code and re-confirmed on alpha.4.
- **Required after every upgrade**: Every DSH upgrade may rename or add telemetry rows. After upgrading, use `npm test` to check whether the list still matches (pure-function tests, no need to start the app); if necessary, update the row ids in the patch to match the new version.
- **Host-only plugin**: No browser client, hence no `client.js`/build output; all behavior lives in a single `index.js` patch override + fetch guard.

## Why it's needed

By default, DSH sends the following out of the local machine (all verified against the 0.2.3-alpha.2 source code, re-confirmed on 0.2.3-alpha.4):

| Outbound path | What is sent out | Problem with the existing switch |
|---|---|---|
| `dsh_session_log` (official DeepSeek request field) | The complete session: your messages, model replies, system prompts, tool calls and results (**including command output and file contents**), as well as the **absolute path of the working directory** `cwd` | Turning it off in settings only pauses it; events written during the pause are backfilled after it is re-enabled, and forked sessions retransmit from event 0 |
| `dsh_plugin_packages` | The inventory of installed plugins and their versions (including third-party plugins) | No switch |
| `x-deepseek-harness-user-id` / `-session-id` request headers | Persistent anonymous id (`~/.dsh/.anonymous-user-id`) + session id, sent with every DeepSeek request | Hardcoded, no switch |
| Feedback → OTLP (`dsh-otel-collector.deepseeksvc.com`) | The entire session (regardless of which model is used) | Only an environment-variable switch |
| Desktop product analytics | Model name, CPU/memory/OS version, account user_id, device_id | The source code states "no user settings interface" |

## What it does

Three layers, working together with `cordis.patch.yml`:

1. **Disable loader rows** (first layer, the most thorough): `deepseek-llm-api-extensions` (extension field registry), `session-log-deepseek`, `plugin-package-inventory-deepseek`, `session-telemetry-otel`, `product-analytics`, `desktop-product-telemetry`, and `otel` are all `disabled: true`. The settings page only changes a row's `config`, not `disabled`, so no in-app switch can turn them back on.
2. **fetch guard** (second layer): wrap `globalThis.fetch` in the host process to remove all `x-deepseek-harness-*` request headers, remove all top-level `dsh_*` fields from the JSON body, and reject requests to domains listed in `blockedHosts`. This guards against fields added in future versions that the patch does not yet cover. Ordinary requests (messages, keys, model selection) pass through unchanged.
3. **Configurable**: `blockedHosts` is a volatile config; changes made on the settings page take effect on the next request, with no restart needed.

Verified in a temporary DSH_HOME with `dsh --dump-config --patch`: all 7 rows are marked `disabled: true` in that profile's merged tree. Each entry must include `config: {}`; otherwise rows that ship with a config in the baseline (such as `session-telemetry-otel`) are not matched.

## Not covered (explicitly stated)

- Desktop automatic update checks (`download.deepseek.com`), which run in the Electron main process and are out of the plugin's reach.
- Device information submitted when signing in with a DeepSeek account. This can be avoided by signing in with an API Key instead of an account.
- Content the server can already see: IP, API Key, User-Agent, and the conversation you send to the model itself.
- Historical data that has already been uploaded. To request deletion, email `harness-privacy@deepseek.com`.

## Installation (performed by the user; the agent does not mount it)

```bash
# 插件目录：<工作区父目录>/dsh_plugins_desktop/dsh-npie-notrace
# 下面的 $PLUGIN_DIR 与 $PROFILE 由你按实际路径填写。

# 1. $PROFILE/package.json → dependencies 增加一行：
#    "dsh-npie-notrace": "link:$PLUGIN_DIR"
#
# 2. 同一文件 → dsh.profile.bundles 数组里增加一项：
#    "dsh-npie-notrace"
#
# 3. 安装链接（如 profile 的 node_modules 尚未含该包）：
ln -s "$PLUGIN_DIR" "$PROFILE/node_modules/dsh-npie-notrace"
```

The specific paths on this machine (`PLUGIN_DIR` = `~/Documents/NPIE-program/dsh_plugins_desktop/dsh-npie-notrace`, `PROFILE` = `~/.dsh/profiles/desktop`) are given separately in the conversation.

Then **completely quit DSH Desktop and reopen it** (a partial Host change requires a restart). After startup, the plugin panel should show a "Disable Telemetry" row; the log should contain `dsh-npie-notrace: fetch guard 已启用`.

After enabling this plugin, **the "Upload Session Log" switch under Settings → General will disappear** — this is expected behavior: the switch is attached to the `session-log-deepseek` row, and once the row is disabled with `disabled: true`, the switch no longer renders. This is more thorough than turning it off manually. After uninstalling the plugin, the switch reappears.

## Configuration

Settings page → plugin "Disable Telemetry" →

- `blockedHosts`: defaults to `["deepseeksvc.com"]`, matched by suffix (including subdomains). To block no domains and only remove headers and fields, set it to the empty array `[]`.
- `auditPatches`: defaults to `true`. After startup, verifies that the 7 rows in `cordis.patch.yml` are actually disabled. Turning it off only skips the audit — it **does not re-enable any telemetry**.

## Patch effectiveness audit

`cordis.patch.yml` disables rows by exact id. If upstream renames or removes a row, the loader **neither errors nor aborts startup** — it emits one warning and skips that patch:

```
patch: entry "xxx" not found
```

The result is that the telemetry item quietly comes back and nobody notices.

So after startup the plugin asks the loader for each row's **effective** `disabled` state (including inheritance from parent groups), in three tiers:

| Situation | Meaning | Log level |
|---|---|---|
| Row exists and is disabled | Normal | `info` |
| Row exists but is still enabled | **Genuinely leaked — telemetry may be reporting** | `error` |
| Row does not exist | Upstream renamed or removed it; needs manual review | `warn` |

Note that `product-analytics` / `desktop-product-telemetry` do not exist in pure CLI profiles; their absence is not a problem.

The audit is **read-only** and never patches by itself — auto-repairing would turn "upstream renamed a row" into a silent guess, which is more dangerous than a clear error.

## Verification and upgrades

- Unit tests: `npm test` (30 cases). Beyond domain matching, header removal, both body field-removal paths, and volatile hot updates, they also cover:
  - the audit's classification and severity in each situation;
  - **reconciliation against the real `cordis.patch.yml`**: the rows disabled in the file must exactly match `GUARDED_ROWS` in `audit.js`, so editing the YAML without updating the constant fails the test;
  - every disable must carry `config: {}`, otherwise the loader semantics may not apply it.
- **Run `npm test` after every DSH upgrade.** It is the cheapest way to spot a renamed row — you can tell whether the list still matches without starting the app.
- Search the startup log for `dsh-npie-notrace` to see the audit result for that run.
- Uninstall: remove from `dsh.profile.bundles` and `dependencies`, then restart. After removal, the built-in upload behavior returns, **including the pending backfill queue**.

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).
