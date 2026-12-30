<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-notrace — 关闭遥测：堵住会话上传、插件清单、反馈遥测与桌面埋点

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

关闭 DeepSeek Harness 的会话日志上传、插件清单上报、反馈遥测与桌面埋点，并去掉 DeepSeek API 请求里的身份头和 `dsh_*` 字段；拦截域名可在设置页配置。针对桌面端 profile（`~/.dsh/profiles/desktop`）和 DSH 0.4.1-alpha.1 核实的自制插件，只通过 profile 挂载，不改 DSH 源码。

[← 返回 dsh-npie-hostkit](../README.md)

> 本插件是 dsh-npie-hostkit 的成员：关闭遥测与会话日志上传。

## 它能做什么

| 外发路径 | 带出去的内容 | 现有开关的问题 |
|---|---|---|
| `dsh_session_log`（官方 DeepSeek 请求字段） | 完整会话：你的消息、模型回复、系统提示、工具调用与结果（**含命令输出、文件内容**）、以及**工作目录绝对路径** `cwd` | 设置里关掉只是暂停；关掉期间写入的事件会在重新开启后补传，fork 会话还会从事件 0 重传 |
| `dsh_plugin_packages` | 已装插件清单及版本（含第三方插件） | 没有开关 |
| `x-deepseek-harness-user-id` / `-session-id` 请求头 | 持久匿名 id（`~/.dsh/.anonymous-user-id`）+ 会话 id，每个 DeepSeek 请求都带 | 硬编码，无开关 |
| 反馈 → OTLP（`dsh-otel-collector.deepseeksvc.com`） | 整段会话（不管用的哪家模型） | 只有环境变量开关 |
| 桌面产品分析 | 模型名、CPU/内存/OS 版本、账号 user_id、device_id | 源码注明「无用户设置界面」 |

以上外发路径均已对照 0.2.3-alpha.2 源码核实，并在 0.2.3-alpha.4 复核。三层机制与 `cordis.patch.yml` 配合：

1. **禁用 loader row**（主力防线，最彻底）：`deepseek-llm-api-extensions`（扩展字段注册表）、`session-log-deepseek`、`plugin-package-inventory-deepseek`、`session-telemetry-otel`、`product-analytics`、`desktop-product-telemetry`、`otel` 全部 `disabled: true`。设置页只改 row 的 `config`，不改 `disabled`，所以应用内任何开关都开不回来。
2. **`otel` 是扼守点**：它自己不上报任何东西，但 `session-telemetry-otel`（`inject: ["sessions","otel"]`）和 `host-product-telemetry-otel`（`inject: ["otel"]`）都必须拿到它才能装载。禁用这一行，等于把「已知发送方」和「上游将来新增的、我们还不认识的发送方」一起挡住——这是唯一能覆盖**未知**发送方的一层。（例外：`product-analytics` 是浏览器半区，走 api-gateway 不走 `otel`，**不在**这个保护伞下，只能靠它自己那行禁用。）
3. **fetch guard**（补充清洗，不是防线）：宿主进程里包一层 `globalThis.fetch`，去掉所有 `x-deepseek-harness-*` 请求头、去掉 JSON body 顶层所有 `dsh_*` 字段、拒绝发往 `blockedHosts` 里域名的请求。**它的覆盖范围有限，见下文「fetch guard 的能力边界」**。普通请求（消息、密钥、模型选择）原样通过。
4. **可配置**：`blockedHosts` 是 volatile 配置，设置页改完下一次请求立即生效，不用重启。
5. **自检**：启动后核对第一道是否真的生效，漏禁用报 `error`。详见下文「patch 失效自检」。

已在临时 DSH_HOME 用 `dsh --dump-config --patch` 实测：7 个 row 全部在该 profile 的组合树里被标成 `disabled: true`。每条必须带 `config: {}`，否则基线自带 config 的 row（如 `session-telemetry-otel`）不会被命中。

## 它管到哪儿、管不到哪儿

这个插件的目标是「装了就等于不外发」，在**它够得到的范围内**这是成立的：宿主进程里所有已知的遥测与埋点通道都已关闭，应用内任何开关都开不回来。但它不能替代网络层防护，原因不是做得不够，而是**有些代码不在宿主进程里**。

**能管（已实测生效）**

- 会话日志上传（含 `cwd`、命令输出、文件内容）
- 插件清单上报
- 请求里的 `x-deepseek-harness-*` 身份头与顶层 `dsh_*` 字段
- 反馈触发的 OTLP 整段会话上传
- 桌面产品分析（模型名、CPU/内存/OS、账号与设备 id）

**管不到（结构性限制，不是待办）**

- **Electron 主进程**：自动更新检查（`download.deepseek.com`）、部分桌面埋点在 App 外壳进程里，插件的宿主代码加载不到那个进程。
- **非 fetch 通道**：见下一节。
- **你主动发给第三方模型的对话**：那是模型服务本身收到的内容，不属于遥测。
- **已上传的历史数据**：需要发邮件到 `harness-privacy@deepseek.com` 申请删除。

如果你要的是「这台机器上一个字节都不外发」，那需要的是网络层防火墙（按域名放行白名单），不是插件。两者可以叠加使用。

## fetch guard 的能力边界

README 早期版本把 fetch guard 描述成「防未来版本新增字段的兜底」，这个说法**高估了它**。实测确认三个边界：

1. **只覆盖 `globalThis.fetch`。** 任何走 `got`、`node:https`、原生 socket 的请求完全绕过。具体例子：`dsh-otel` 用 `got.post()` 发 OTLP（`dsh-otel/lib/index.js:8,71`）。当前它靠 `otel` row 的 `disabled: true` 关着，**不是**靠 guard。
2. **拦不住「构造时已捕获」的引用。** 形如 `this.fetchImpl = options.fetch ?? globalThis.fetch` 的代码会把当时的 fetch 存下来，之后不再看 `globalThis.fetch`。若某个模块在 guard 安装之前捕获，它后续的请求不会被清洗。（`dsh-llm-deepseek/lib/index.js:730` 就是这个写法，但它是懒构造，通常发生在 guard 之后。）
3. **只删顶层 `dsh_*` 字段。** 嵌套在别的对象里的 `dsh_*` 会被保留（这是为了避免误删你自己的数据，属有意设计）。
4. **与别的 fetch 包装器有先后关系。** `@deepseek-ai/dsh-experimental-inspector` 也包装 `globalThis.fetch`（`dsh-experimental-inspector/lib/index.js:236`），两个包装器的安装顺序会决定谁先看到请求。本插件卸载时只还原「仍是自己装的那一个」，不会踩掉后来者；但若 inspector 先装、本插件后装，inspector 看到的就是已清洗的请求。

**因此**：guard 的价值是「顺手清洗一下走 fetch 的请求」，真正的防线是第 1、2 条的 row 禁用。判断一个通道有没有被关掉，看的是 `disabled`，不是 guard。

## 安装

桌面端请在 DSH 的 **Plugins 面板 → Add plugin** 里填写：

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notrace
```

**不要对 desktop profile 用 CLI**：desktop profile 由 Electron 独占管理，CLI 会报 `error: profile "desktop" is managed exclusively by the Electron application`。CLI 只适用于 web 等非 desktop profile：

```bash
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notrace
```

一键装齐七个插件的脚本**仅适用于非 desktop profile**（桌面端请在 Plugins 面板逐个添加）：

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

开发时可用 `link:` 挂载本地目录（`dsh-npie-notrace": "link:$PLUGIN_DIR"` 写进 profile 的 `package.json`），并在 `dsh.profile.bundles` 数组里加一项 `dsh-npie-notrace`；但发布安装请统一用上面的 GitHub `#path:` 地址。本机的开发路径（`PLUGIN_DIR` = `~/Documents/NPIE-program/dsh_plugins_desktop/dsh-npie-notrace`，`PROFILE` = `~/.dsh/profiles/desktop`）在对话里单独给出。

然后 **完全退出 DSH 桌面端再重开**（Host 半改动必须重启；桌面端需 Cmd+Q 完全退出再开）。启动后插件面板应出现「关闭遥测」一行；日志里应出现 `dsh-npie-notrace: fetch guard 已启用`。

启用本插件后，**设置 → 通用 里的「Upload Session Log」开关会消失**——这是预期行为：该开关挂在 `session-log-deepseek` row 上，row 被 `disabled: true` 禁用后，开关不再渲染。这比手动关闭更彻底。卸载本插件后该开关会重新出现。

卸载：桌面端在 Plugins 面板移除；非 desktop profile 用 `dsh plugin --profile web remove dsh-npie-notrace`。移除后内置上传行为恢复，**包括待补传的积压**。

## 配置

设置页 → 插件「关闭遥测」→

- `blockedHosts`：默认 `["deepseeksvc.com"]`，按后缀匹配（含子域）。想不拦域名、只去头和字段就设成空数组 `[]`。
- `auditPatches`：默认 `true`。启动后核对 `cordis.patch.yml` 里的 7 个 row 是否真的被禁用。关掉只是不自检，**不会放开任何遥测**。

## 版本与适配

- **支持范围**：顶层 `engines.dsh` 声明为 `>=0.2.3-alpha.4`；桌面端 0.4.1-alpha.1 的兼容闸门以 `includePrerelease: true` 判定 semver，落在区间内。
- **0.4.1-alpha.1 适配**：7 条 `GUARDED_ROWS` 在 0.4.1-alpha.1 桌面端 `dsh-base` + `dsh-web-app` 两个 bundle 的 patch 源中全部存在，`cordis-plugin-loader` 仍保留 `tree.store[id]` 与 `get disabled()` 读取路径；全量测试 37 项通过。`audit.js` 启动自检仍会在有效 disabled 状态丢失时按 error / warn 留痕。**注意口径**：这轮是静态组合树核对 + 测试全绿，未对 0.4.1 桌面端重新抓包复核外发路径；拦截表仍是对照 0.2.3-alpha.2 源码核实、并在 alpha.4 复核的那一版。
- **升级必做**：DSH 每次升级可能导致遥测 row 改名或新增。升级后用 `npm test` 验证清单是否仍对得上（纯函数测试，不用启动 App）；必要时按新版本更新 patch 里的 row id。
- **纯宿主插件**：没有浏览器客户端，也就没有 `client.js`/构建产物；全部行为在一个 `index.js` 的 patch 覆盖 + fetch guard 里。

## 工作方式

`cordis.patch.yml` 按 id 精确禁用 row。上游若改名或删掉某个 row，loader **不报错也不中断启动**，只打一条警告就跳过：

```
patch: entry "xxx" not found
```

后果是那个遥测项悄悄恢复，没人知道。因此插件启动后会向 loader 要每个 row 的**有效** `disabled` 状态（含父级继承），分三档：

| 情况 | 判定 | 日志级别 |
|---|---|---|
| row 存在且已禁用 | 正常 | `info` |
| row 存在但仍是启用 | **真漏了，遥测可能正在上报** | `error` |
| 扼守型 row（`otel`）不存在 | **兜底失效**，未来新增的发送方不再被拦 | `error` |
| 其他 row 不存在 | 上游改名或移除，需人工确认 | `warn` |

其中 `product-analytics` / `desktop-product-telemetry` 在纯 CLI profile 里本就不存在，缺失不算问题。

自检**只读**，不会自动补 patch——自动修复会把「上游改名」变成静默猜测，比明确报错更危险。

## 已知边界

- 桌面自动更新检查（`download.deepseek.com`），在 Electron 主进程，插件够不到。
- DeepSeek 账号登录时提交的设备信息。用 API Key 而非账号登录可避开。
- 服务端本来就能看到的内容：IP、API Key、User-Agent、以及你发给模型的对话本身。
- 已经上传过的历史数据。需要删除可发邮件到 `harness-privacy@deepseek.com`。
- **非 fetch 通道**：`got` / `node:https` / 原生 socket 的请求不受 fetch guard 约束，只能靠对应的 row 禁用（详见上文「fetch guard 的能力边界」）。
- **其他插件的请求**：若将来某个第三方插件往官方请求里注册字段，`deepseek-llm-api-extensions` 被禁用后它会**静默不工作**（不报错）。装上这类插件后若行为异常，回看这一条。

## 验证与升级

- 单元测试：`npm test`（37 项）。除域名匹配、去头、两种 body 去字段路径、volatile 热更新外，还包含：
  - 自检在各情形下的判定与分级，含**扼守型 row 缺失升级为 error**、且不与普通缺失混在同一条；
  - **与真实 `cordis.patch.yml` 对账**：文件里禁用的 row 必须与 `audit.js` 的 `GUARDED_ROWS` 完全一致，改了 YAML 忘改常量会红；
  - 每条禁用必须带 `config: {}`，否则 loader 语义下可能不生效；
  - 扼守型 row 清单与可选 row 清单不重叠（防止分级自相矛盾）；
  - IP 直连、大小写、尾点归一化等域名匹配边界。
- **每次 DSH 升级后跑一次 `npm test`。** 这是发现 row 改名最省事的办法，不用启动就能看出清单是否对得上。
- 启动日志里搜 `dsh-npie-notrace` 可看当次自检结果。

## 变更记录

见 [CHANGELOG.md](./CHANGELOG.md)。

## 许可

[MIT](../LICENSE) © Banny
