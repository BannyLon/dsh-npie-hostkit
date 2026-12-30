<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-notify — 系统通知：回合结束 / 等你操作时弹真通知，点一下叫回窗口

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

把「任务做完了」和「它正在等你回答」变成一条真正的系统通知：应用名和图标是 DeepSeek Harness，点一下把窗口叫回来。桌面端 `⌘W` 关窗并不退出、后端继续跑，没有这条通知你根本不知道它什么时候结束、什么时候在等你。

[← 返回 dsh-npie-hostkit](../README.md)

> 本插件是 dsh-npie-hostkit 的成员：回合结束或等待操作时发系统通知。

## 它能做什么

- **两个触发条件，缺一不可**：`running` 从 true 变 false 算「回合结束」；`pendingInteraction` 从「没有」变「有」算「在等你操作」。标题=会话名，正文分别是 `已完成 · 用时 3 分 12 秒` 与 `在等你回答` / `在等你确认计划` / `在等你批准操作`。
- **发的是真正的系统通知**：走渲染层 `new Notification(...)`，因此带 DSH 自己的应用名、图标、点击行为和「请勿打扰」策略；点一下经 `POST /api/npie-notify/focus` 叫回窗口。
- **「在等你」不靠猜**：`uiSession:sessionStatus`（0.4.0 冒号关联服务键；`@deepseek-ai/dsh-client-ui-session` 的 `{ getSnapshot, subscribe }`，快照是 `Map<sessionId, { running, pendingInteraction, completionUnread }>`）这一个源同时给出 running 与 pendingInteraction，且内部已去重；「回合结束」另有 `api-session/status` 兜底，两条通道同时喂是安全的（状态机幂等）。
- **该不该弹只有一份判据**：`notify-core.js` 返回 `{ok, reason}`，被哪一道闸挡下都写进日志。
- **三档开关 + 诊断日志**：`off` / `background` / `always`，逐条 JSON 打点落在 `~/.dsh/npie-notify.log`。

为什么需要它 —— DSH 桌面端（`com.deepseek.dsh`）里**没有**「任务完成」通知：

- Electron 主进程 `lib/main.js` 全文只有一处 `new Notification(...)`，服务于「强制更新包已下载」，且 `silent: true`；
- 没有 `requestUserAttention`（Dock 弹跳）、没有 `app.dock.setBadge`（徽标）；
- 托盘是 Windows 独占（`tray-windows.ico`），macOS 上不存在；
- 所有 `@deepseek-ai/dsh-client-*` 产物里 `new Notification` 出现 **0 次**；
- 而且 `⌘W` 关窗**不退出**（`close` 被 `preventDefault` 后转 `hideMainWindow`），后端继续跑，你完全无从得知任务何时结束。

## 安装

**桌面端（desktop profile 由 Electron 独占管理，CLI 会报 `error: profile "desktop" is managed exclusively by the Electron application`）**：在 DSH 的 **Plugins 面板 → Add plugin** 里填：

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notify
```

**非 desktop profile（如 web）才用 CLI**：

```bash
# 单装本插件
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notify
# 一键装齐七个插件（仅适用于非 desktop profile）
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

> 一键脚本 `install-all.sh` **仅适用于非 desktop profile**；desktop profile 请用上面的 Plugins 面板。

桌面端需 **Cmd+Q 完全退出再开**（没有 HMR，装完不会立刻生效）。卸载请在 Plugins 面板里移除；非 desktop profile 可用 `dsh plugin --profile web remove dsh-npie-notify`。

## 怎么用

### 什么时候会弹（两个触发条件，缺一不可）

| 什么时候弹 | 判据 | 文案 |
|---|---|---|
| 回合结束 | `running` 从 true 变 false | 标题=会话名，正文=`已完成 · 用时 3 分 12 秒` |
| **在等你操作** | `pendingInteraction` 从「没有」变「有」 | 标题=会话名，正文=`在等你回答` / `在等你确认计划` / `在等你批准操作` |

第二条不是锦上添花：**DSH 弹出问题卡片 / 审批卡片之后回合并不会结束**（`running` 一直是 true）。只订阅 `api-session/status` 的话，「它在等你」这件事在信号上完全不存在 —— 你人不在电脑前就永远不知道它在等，而它确实在等。

## 配置

写在 profile 的 `~/.dsh/profiles/<profile>/cordis.patch.yml`（覆盖插件自带的默认值）：

```yaml
- id: npie-notify
  config:
    mode: always            # off | background | always
    minDurationMs: 0        # 短于这个时长不打扰（毫秒）；「在等你」不受它限制
    includeSubagents: false # 子代理会话结束是否也弹
    notifyOnInput: true     # 在等你操作时是否也弹
```

| 档位 | 行为 |
|---|---|
| `off` | 完全不弹 |
| `background` | **仅当窗口不在前台**时弹。判据是 `document.visibilityState === 'hidden'` |
| `always` | 每次回合结束 / 每次需要你操作都弹 |

改完配置**必须退出并重开 DeepSeek Harness**（宿主侧 `config` 在 `apply` 时定下来）；页面内刷新只影响下一次回合读到的值。

## 版本与适配

- **支持范围**：顶层 `engines.dsh` 声明为 `>=0.2.3-alpha.4`；桌面端 0.4.1-alpha.1 的兼容闸门以 `includePrerelease: true` 判定 semver，落在区间内。
- **0.4.1-alpha.1 适配**：已对照桌面端 0.4.1-alpha.1 的 `app.asar` 核对 `uiSession:sessionStatus`（`getSnapshot` / `subscribe` / `pendingInteraction` / `sameSessionStatus`）、`api-session/status` 事件、`webServer.register`（`auth` 默认 `required`）与 `clientModules` 契约均仍有效；全量测试 44 项通过。
- **0.2.3 关键适配**：从 0.2.3 起「在等你操作」由独立 Cordis 服务提供（0.4.0 起键名写作 `uiSession:sessionStatus`）。本插件用 `ctx.inject(['uiSession', 'uiSession:sessionStatus'], ...)` 拿它，注入不可用时自动退回 `api-session/status` 兜底通道；旧版把 `sessionStatus` 当 `uiSession` 的属性读会抛错，本插件已规避。
- **路由认证**：0.2.3 起 WebServer 路由默认要求认证。本插件的信任栅栏使用**只有主进程能注入的会话 cookie**（桌面端 `dsh-app://app` 下 `Origin`/`Host` 会被转发层删掉，不能靠比对同源），在 0.2.3-alpha.4 下实测正常；0.4.0 桌面端未再抓包复核这条（隔离 web 宿主里 `/api/npie-notify/log` 会 403，那里没有桌面端转发层注入的 cookie，属预期噪声）。
- **构建产物**：`client.js` 由 `build.mjs` 内联生成，头部带 `source-sha1`；Git 安装拉的是仓库内已提交的产物，不跑构建。

## 工作方式

第一版走的是宿主半区 + `osascript`，结果很糟：**通知挂在「脚本编辑器」名下，点一下还会弹出脚本编辑器的打开文件对话框**。这条路没有救——`osascript` 发起的通知归属就是系统脚本宿主。

正确的做法是用渲染层的 `new Notification(...)`：只有它能拿到 DSH 自己的应用名、图标、点击行为和「请勿打扰」策略。而 `⌘W` 关窗只是 `window.hide()`，**渲染进程还活着**，所以关窗后它照样能弹。

唯一的缺口是「点通知把窗口叫回来」：渲染层没有显示窗口的桥，`window.focus()` 叫不回一个隐藏的 BrowserWindow。于是：

```
浏览器半区                                宿主半区
api-session/status (id, running)
   └─ wire.js 状态机
        └─ new Notification()  ──click──►  POST /api/npie-notify/focus
                                              └─ open dsh://open
                                                   └─ 应用 activate → window.show() + focus()
装上时 GET /api/npie-notify/config  ◄────────  normalizeConfig(config)
每步打点 POST /api/npie-notify/log  ────────►  ~/.dsh/npie-notify.log
```

`dsh://` 是应用自己注册的协议（`Info.plist` 的 `CFBundleURLSchemes`），`open-url` 处理器会调 `focusPrimaryWindow()`。实测：`open dsh://open` 之后前台应用变成 `com.deepseek.dsh`。

## 两条踩过的坑（改代码前先看这里）

### 1. 桌面端渲染层不在 `http://127.0.0.1` 上，`Origin` 头会被删掉

渲染层跑在自定义协议 `dsh-app://app`，所有请求由主进程的 `forwardWebRequest` 转发到宿主端口，转发时**删掉 `origin` / `host` / `cookie` / `sec-fetch-site`**，再把宿主自己的会话 cookie 塞进 `cookie`。

所以「比对 `Origin` 与 `Host` 是否同源」这种标准写法在这里**恒为假**：路由永远回 403，浏览器半区的每个打点都被吞掉，看起来就像「插件根本没加载」。

现在的信任栅栏落在**只有主进程能注入的会话 cookie** 上（页面自己都拿不到它——`forwardWebRequest` 把响应里的 `set-cookie` 扣下了）。能力上限仍然只是「把 DSH 窗口叫到前面」。

### 2. 浏览器半区的 `apply(ctx, config)` 拿不到配置

客户端加载器建入口时只传 `{ name: id }`（`ClientModuleEntries.create`），启动清单里也只有 `id/url/inject/immediately/external`——**没有 config 字段**。于是 `apply` 的第二参恒为 `undefined`，`normalizeConfig` 一路退到默认值（`background` + 8000ms），写在 `cordis.patch.yml` 里的 `mode: always` **完全不生效**。

配置只能自己取：宿主半区开一条 `GET /api/npie-notify/config`，浏览器半区装上时拉一次、每个回合开始时再刷一次。宿主侧的 `apply(ctx, config)` 能正常拿到配置。

> 顺带记一条：`dsh.client.immediately` **不是**「立刻激活」的意思，它只让页面预取（prefetch）这个 bundle（`web-frontend` 里 `prefetchImmediateTier()`），和 `apply` 跑不跑没有关系。排查「插件没生效」时别在这上面耗时间。

## 诊断

`~/.dsh/npie-notify.log`，每行一条 JSON 打点：

| event | 含义 |
|---|---|
| `apply` | 浏览器半区装上了。**没有这一行就说明插件没加载**，而不是「加载了没弹」 |
| `config` / `config-error` | 拿到的生效配置（或为什么没拿到） |
| `subscribed` / `subscribed-ui-session` | `api-session/status` 与 `uiSession:sessionStatus` 两条订阅 |
| `ui-session-shape` / `ui-session-error` | `uiSession` 形状不对（升级后可能变），附实际字段名 |
| `graph entries=…` | 宿主侧启动清单里的全部插件 id（由宿主半区写入） |
| `trace-status` | 收到的每条 `(sessionId, running)` |
| `trace-pending` | 收到的每条 `(sessionId, kind)`，带 `previous` 与 `known`（`known=false` 是基线，不弹） |
| `trace-decide` / `trace-decide-input` | 判据结果 `{ ok, reason }`——**被哪一道闸挡下会写清楚** |
| `notify` / `notify-shown` / `notify-threw` / `notify-unavailable` | 投递链路 |
| `trace-deliver` / `trace-deliver-input` | 投递是否成功 |

## 源码结构

| 文件 | 说明 |
|---|---|
| `notify-core.js` | 纯函数：配置归一、时长格式化、**该不该弹**的唯一判据（返回 `{ok, reason}`） |
| `wire.js` | 状态机：`running → false` 才算回合结束；执行层由 ports 注入 |
| `adapter.js` | 浏览器适配层：可见性、`Notification`、配置拉取、点击回窗口 |
| `build.mjs` | 把上面三个**内联**进 `client.js`（零依赖，不装 esbuild） |
| `client.js` | 生成物，**不要手改**。头部有 `source-sha1`，测试据此判新鲜度 |
| `index.js` | 宿主半区：`focus` / `config` / `log` 三条路由 |

决策逻辑只有一份源码：`client.js` 由 `build.mjs` 从 `notify-core.js` + `wire.js` + `adapter.js` 拼出来，两边不可能漂移。

适配层从 `adapter.js` **读文件**而不是写成模板字符串：模板串里只要出现一个反引号（比如注释里给函数名加反引号），字符串就提前闭合，产物变成一段语法合法的减法链——构建能过、用例全绿、App 起不来。

## 已知边界

- `background` 档下，另一台显示器上 DSH 可见但不在前台时，`visibilityState` 仍是 `visible`，这时不会弹。这是渲染层可见性判据的固有口径。
- 用户手动「停止」也走 `running → false`，同样算一次回合结束。
- 通知权限：Electron 首次弹会走系统授权（主进程的 `setPermissionRequestHandler` 对非 `media` 权限返回 `true`，不会拦）。
- 设置卡（在 DSH 设置页里改上面那三个值）还没做，现在改配置要动 yaml + 重启。

## 开发

### 生效

改完逻辑：`node build.mjs`（否则测试的新鲜度断言会红）。**桌面端没有 hmr，插件装好后必须退出并重开 DeepSeek Harness。**

### 测试

```bash
node build.mjs && node --test test/*.mjs
```

- `test/state-machine.mjs` —— 直接跑 `createNotifier`，假 ports + 注入时钟：`false → false` 不算、重复 `running` 不重置起点、双会话互不干扰、`minDuration` 闸门、`meta`/`notify` 抛错不外抛、`trace` 记录判据、`urgent` 绕过时长闸。
- `test/client-bundle.mjs` —— **真跑 `client.js` 产物**：用 vm 造 `window.__ModuleLoader__` / `document` / `location` / `Notification` / `fetch` / `uiSession`，走完整加载链路，断言：通知真的被构造、标题来自会话、`onclick` 真的会去请求 focus 路由、配置真的来自宿主路由（而不是 `apply` 的第二参）、被闸门挡下时 `reason` 写进了日志、`pendingInteraction` 出现时弹「在等你」、**装上时已挂着的卡片不弹**（基线）、同一次挂起只弹一次、`uiSession` 形状漂移时留证据并保住兜底通道。
- `test/host-routes.mjs` —— 用最小桩真跑宿主三条路由的 handler：cookie 栅栏（含「随手编的短串」）、方法、配置归一、外站 origin。日志路径用 `NPIE_NOTIFY_LOG` 改道，不污染真实日志。

## 许可

[MIT](../LICENSE) © Banny
