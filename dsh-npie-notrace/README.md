# dsh-npie-notrace

**关闭 DeepSeek Harness 的会话日志上传、插件清单上报、反馈遥测与桌面埋点，并去掉 DeepSeek API 请求里的身份头和 `dsh_*` 字段。拦截域名可在设置页配置。**

针对桌面端 profile（`~/.dsh/profiles/desktop`）和 DSH 0.2.3-alpha.4 核实的自制插件。只通过 profile 挂载，不改 DSH 源码。

## 版本与适配

- **支持范围**：`package.json` 的 `dsh.engines.dsh` 声明为 `>=0.1.2-alpha.2 || >=0.1.5-rc.2 || >=0.1.7-alpha.2`；补丁行在 0.2.3-alpha.4 的 profile 组合树中逐条实测生效。
- **实测版本**：已在 DeepSeek Harness **0.2.3-alpha.4** 跑通全部测试（30 项全绿）；拦截表对照 0.2.3-alpha.2 源码核实，并在 alpha.4 复核。
- **升级必做**：DSH 每次升级可能导致遥测 row 改名或新增。升级后用 `npm test` 验证清单是否仍对得上（纯函数测试，不用启动 App）；必要时按新版本更新 patch 里的 row id。
- **纯宿主插件**：没有浏览器客户端，也就没有 `client.js`/构建产物；全部行为在一个 `index.js` 的 patch 覆盖 + fetch guard 里。

## 为什么需要它

DSH 默认会把这些内容带出本机（均已对照 0.2.3-alpha.2 源码核实，并在 0.2.3-alpha.4 复核）：

| 外发路径 | 带出去的内容 | 现有开关的问题 |
|---|---|---|
| `dsh_session_log`（官方 DeepSeek 请求字段） | 完整会话：你的消息、模型回复、系统提示、工具调用与结果（**含命令输出、文件内容**）、以及**工作目录绝对路径** `cwd` | 设置里关掉只是暂停；关掉期间写入的事件会在重新开启后补传，fork 会话还会从事件 0 重传 |
| `dsh_plugin_packages` | 已装插件清单及版本（含第三方插件） | 没有开关 |
| `x-deepseek-harness-user-id` / `-session-id` 请求头 | 持久匿名 id（`~/.dsh/.anonymous-user-id`）+ 会话 id，每个 DeepSeek 请求都带 | 硬编码，无开关 |
| 反馈 → OTLP（`dsh-otel-collector.deepseeksvc.com`） | 整段会话（不管用的哪家模型） | 只有环境变量开关 |
| 桌面产品分析 | 模型名、CPU/内存/OS 版本、账号 user_id、device_id | 源码注明"无用户设置界面" |

## 它做了什么

四道，和 `cordis.patch.yml` 配合：

1. **禁用 loader row**（第一道，最彻底）：`deepseek-llm-api-extensions`（扩展字段注册表）、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`session-telemetry-otel`、`product-analytics`、`desktop-product-telemetry`、`otel` 全部 `disabled: true`。设置页只改 row 的 `config`，不改 `disabled`，所以应用内任何开关都开不回来。
2. **fetch guard**（第二道）：宿主进程里包一层 `globalThis.fetch`，去掉所有 `x-deepseek-harness-*` 请求头、去掉 JSON body 顶层所有 `dsh_*` 字段、拒绝发往 `blockedHosts` 里域名的请求。防的是未来版本新增的、patch 还没覆盖的字段。普通请求（消息、密钥、模型选择）原样通过。
3. **可配置**：`blockedHosts` 是 volatile 配置，设置页改完下一次请求立即生效，不用重启。
4. **自检**（第三道）：启动后核对第一道是否真的生效，漏禁用报 `error`。详见下文「patch 失效自检」。

已在临时 DSH_HOME 用 `dsh --dump-config --patch` 实测：7 个 row 全部在该 profile 的组合树里被标成 `disabled: true`。每条必须带 `config: {}`，否则基线自带 config 的 row（如 `session-telemetry-otel`）不会被命中。

## 不覆盖（明确说明）

- 桌面自动更新检查（`download.deepseek.com`），在 Electron 主进程，插件够不到。
- DeepSeek 账号登录时提交的设备信息。用 API Key 而非账号登录可避开。
- 服务端本来就能看到的内容：IP、API Key、User-Agent、以及你发给模型的对话本身。
- 已经上传过的历史数据。需要删除可发邮件到 `harness-privacy@deepseek.com`。

## 安装（由用户执行，agent 不代挂载）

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

本机的具体路径（`PLUGIN_DIR` = `~/Documents/NPIE-program/dsh_plugins_desktop/dsh-npie-notrace`，`PROFILE` = `~/.dsh/profiles/desktop`）在对话里单独给出。

然后 **完全退出 DSH 桌面端再重开**（Host 半改动必须重启）。启动后插件面板应出现「关闭遥测」一行；日志里应出现 `dsh-npie-notrace: fetch guard 已启用`。

启用本插件后，**设置 → 通用 里的「Upload Session Log」开关会消失**——这是预期行为：该开关挂在 `session-log-deepseek` row 上，row 被 `disabled: true` 禁用后，开关不再渲染。这比手动关闭更彻底。卸载本插件后该开关会重新出现。

## 配置

设置页 → 插件「关闭遥测」→

- `blockedHosts`：默认 `["deepseeksvc.com"]`，按后缀匹配（含子域）。想不拦域名、只去头和字段就设成空数组 `[]`。
- `auditPatches`：默认 `true`。启动后核对 `cordis.patch.yml` 里的 7 个 row 是否真的被禁用。关掉只是不自检，**不会放开任何遥测**。

## patch 失效自检

`cordis.patch.yml` 按 id 精确禁用 row。上游若改名或删掉某个 row，loader **不报错也不中断启动**，只打一条警告就跳过：

```
patch: entry "xxx" not found
```

后果是那个遥测项悄悄恢复，没人知道。

因此插件启动后会向 loader 要每个 row 的**有效** `disabled` 状态（含父级继承），分三档：

| 情况 | 判定 | 日志级别 |
|---|---|---|
| row 存在且已禁用 | 正常 | `info` |
| row 存在但仍是启用 | **真漏了，遥测可能正在上报** | `error` |
| row 不存在 | 上游改名或移除，需人工确认 | `warn` |

其中 `product-analytics` / `desktop-product-telemetry` 在纯 CLI profile 里本就不存在，缺失不算问题。

自检**只读**，不会自动补 patch——自动修复会把「上游改名」变成静默猜测，比明确报错更危险。

## 验证与升级

- 单元测试：`npm test`（30 项）。除域名匹配、去头、两种 body 去字段路径、volatile 热更新外，还包含：
  - 自检在各情形下的判定与分级；
  - **与真实 `cordis.patch.yml` 对账**：文件里禁用的 row 必须与 `audit.js` 的 `GUARDED_ROWS` 完全一致，改了 YAML 忘改常量会红；
  - 每条禁用必须带 `config: {}`，否则 loader 语义下可能不生效。
- **每次 DSH 升级后跑一次 `npm test`。** 这是发现 row 改名最省事的办法，不用启动就能看出清单是否对得上。
- 启动日志里搜 `dsh-npie-notrace` 可看当次自检结果。
- 卸载：从 `dsh.profile.bundles` 和 `dependencies` 移除，重启。移除后内置上传行为恢复，**包括待补传的积压**。

## 变更记录

见 [CHANGELOG.md](./CHANGELOG.md)。
