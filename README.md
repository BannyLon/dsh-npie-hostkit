<div align="center">

<img src="./assets/hostkit-logo.svg" alt="NPIE Hostkit" width="120" />

# dsh-npie-hostkit

**把 DeepSeek Harness 补齐成你想要的模样。**

七个小而专的插件，分别修补宿主的七处缺口。按需单装，也可一键全装；不改 DSH 源码，只通过 profile 挂载。

每个插件都有独立的中英 README，包含安装、配置、版本适配与已知边界。

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](./LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![platform](https://img.shields.io/badge/platform-macOS%20%7C%20Web-6d3bf5.svg)](https://github.com/BannyLon/dsh-npie-hostkit)

</div>

---

## 为什么需要它

DeepSeek Harness 把「一切皆插件」做到了极致，但默认体验里仍有一些空缺：超长消息把屏幕撑满、不知道该用哪个 Agent 预设、任务跑完了人不在电脑前却收不到通知、思考模型偶尔想完就停没有正文、遥测默认上传、左侧会话搜索不好用……

这个仓库不试图重做 DSH，只做**补位**：每个插件只解决一个具体问题，装与不装完全由你决定。

- **只通过 profile 挂载**，不碰 DSH 安装目录里的源码。
- **单装 / 全装同一套机制**：全装脚本只是把单装命令对每个插件各跑一次，不会产生重复注册冲突。
- **有判据**：每个插件自带测试，CI 逐个跑，产物新鲜度也会校验。

## 插件一览

| 插件 | 一句话 | 解决什么痛点 |
| :--- | :--- | :--- |
| [对话流折叠](./dsh-npie-fold/README.md) `fold` | 超长消息不再撑满屏幕 | 用户消息气泡无限高、长文本粘贴占满输入框 |
| [模式推荐](./dsh-npie-modeguide/README.md) `modeguide` | 一句话判断该用哪个 Agent 预设 | 四个预设分不清，选错模式事倍功半 |
| [系统通知](./dsh-npie-notify/README.md) `notify` | 回合结束 / 等你操作时弹真通知 | ⌘W 关窗后不知道任务何时完成或正在等你 |
| [空停守卫](./dsh-npie-guard/README.md) `guard` | 模型想完就停、没正文时自动重试 | 思考模型偶尔回个空，界面没正文，只能自己再发一次 |
| [关闭遥测](./dsh-npie-notrace/README.md) `notrace` | 关掉会话日志上传与桌面埋点 | 默认上传会话日志、插件清单、反馈与产品分析 |
| [会话搜索面板](./dsh-npie-search/README.md) `search` | 居中的全屏会话搜索面板 | 左侧栏原地展开的小搜索框不好用 |
| [会话搜索服务](./dsh-npie-searchx/README.md) `searchx` | 面板的宿主侧检索能力 | 浏览器侧搜索只有 20 条上限、搜不到工具输出 |

> **`search` 与 `searchx` 是搭档**：面板通过服务突破浏览器侧 20 条上限并检索工具输出；只装面板也能用（会自动退回宿主搜索），但建议两者同装以获得完整体验。

## 快速开始

### 环境要求

- **目标版本**：DeepSeek Harness **0.4.1-alpha.1**（macOS 桌面端）。本轮适配以桌面端 `app.asar` 与 `~/.dsh/profiles/desktop` 为依据，不与网页版 / CLI profile 混用。
- **兼容范围**：七个插件顶层 `engines.dsh` 均为 `>=0.2.3-alpha.4`。桌面端兼容闸门按 `includePrerelease: true` 判定 semver，覆盖 `0.2.3` 之后各版本（含 `0.3.0-rc.1`、`0.4.0-alpha.1`、`0.4.1-alpha.1`），**无需** exact-version 豁免。
- **验证口径**：按桌面端 0.4.1-alpha.1 核对宿主契约（7 条遥测 row、DOM / 插槽 / 服务 / 钩子锚点、`sessions.searchStream`、`ctx.sessionSearch`、`ctx.sessionQuery`、预设体系）；全量测试 406 项通过、`modeguide` 卡线评测 138/138。未做 GUI 冒烟与外发抓包。
- 桌面端安装不需要 `dsh` CLI；仅 web / 其它 profile 的 CLI 安装需要。

### 安装到桌面端（推荐）

桌面端的 profile 由 Electron 应用独占管理，CLI 无法读写。请在 DSH 的 **Plugins 面板 → Add plugin** 里逐个填入：

```text
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-guard
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-modeguide
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notify
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-notrace
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-search
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
```

装完 **完全退出 DSH 再打开**（`Cmd+Q`），浏览器强刷不够。插件的安装与启用状态请在 **Plugins 面板**查看。

### 安装到 web / 其它非 desktop profile（CLI）

需要 `dsh` CLI。这些 profile 与桌面端 profile 相互独立；上面的 0.4.1-alpha.1 适配结论仅针对桌面端核对。

```bash
# 单个
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
# 一键七个（脚本只适用于非 desktop profile）
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

脚本只是把单装命令对七个插件各执行一次。**没有「集合包」这个独立实体**，全装和单装用的是完全相同的加载机制，不会冲突；卸载单个：

```bash
dsh plugin --profile web remove dsh-npie-fold
```

### 从源码安装（开发）

```bash
git clone https://github.com/BannyLon/dsh-npie-hostkit.git
cd dsh-npie-hostkit
bash install-all.sh --local "$PWD" --profile web
```

`--local` 用 `link:<绝对路径>` 挂本地目录，改完源码重开 DSH 即可生效。

## 版本与适配

每个插件目录的 README 都有独立的「版本与适配」段（中英双语），写明支持的 DSH 版本、适配结果与升级注意事项。本仓库的 CI 对每个插件独立跑测试。

**0.4.1-alpha.1（桌面端）适配要点：**

0.4.1 的预设体系改为智能体（`ptc`，默认）/ 聊天（`chat`）/ 传统（`standard`，`legacy` 默认隐藏）/ 极简（`minimal`），`cordis` 成为 `standard` 的别名；能力基线改为 4 列 14 行差异（`workflow` / `office` 已移除，`cua` / `document` / `ptc` 等为新能力）。会话全文检索改由 `ctx.sessionSearch` 提供（`stream` / `searchSession`），`sessions.search` 与 `sessionQuery.searchSessions` / `searchEvents` 已移除，浏览器侧改用 `sessions.searchStream`。Cordis 关联服务键沿用冒号写法（`remote:agentPresets`、`remote:npieSearchX`、`uiSession:sessionStatus`）。

| 分类 | 插件 | 说明 |
| :--- | :--- | :--- |
| 代码适配 | `modeguide` | 规则、词典、提示词、能力基线与评测用例全部切换到 0.4.1 四预设体系（`PROMPT_VERSION` 6，4 列 14 行差异，卡线 138/138，测试 123 项） |
| 代码适配 | `search` | 全文检索迁移到 `sessions.searchStream`（`matches` / `done` 帧），测试 66 项 + 面板探针 49 条断言通过 |
| 代码适配 | `searchx` | 跨会话 / 会话内检索迁移到 `ctx.sessionSearch`（`stream` / `searchSession`），`readEvent` 仍走 `ctx.sessionQuery.readEvent`，字段映射回旧事件类型，测试 22 项 |
| 清理 | `fold` | 删除 0.4.1 内核从不读取的过期 `dsh.compat` 字段 |
| 契约核对 | `fold` | DOM 语义锚点与插槽、`insertQuote` / `createDrafts` / `addAttachments`、`webServer.register` 默认认证均有效，无需改代码 |
| 契约核对 | `guard` | `agent/pre-step` / `llm/stream` 仍为可拦截 waterfall，`EMPTY_RESPONSE` 仍在 `DEFAULT_RETRYABLE_CODES` |
| 契约核对 | `notify` | `uiSession:sessionStatus`、`api-session/status`、`webServer.register`、`clientModules` 契约不变 |
| 契约核对 | `notrace` | 7 条 `GUARDED_ROWS` 均在 0.4.1 基线 bundle 中，`cordis-plugin-loader` 仍保留 `store[id]` 与 `disabled` 读取路径 |

## 目录结构

```text
dsh-npie-hostkit/
├── .github/workflows/check.yml  # 七插件 CI
├── assets/hostkit-logo.svg      # 品牌标识
├── dsh-npie-fold/               # 对话流折叠
├── dsh-npie-guard/              # 空停守卫
├── dsh-npie-modeguide/          # 模式推荐
├── dsh-npie-notify/             # 系统通知
├── dsh-npie-notrace/            # 关闭遥测
├── dsh-npie-search/             # 会话搜索面板
├── dsh-npie-searchx/            # 会话搜索服务
├── install-all.sh               # 一键全装脚本（非 desktop profile）
├── CONTRIBUTING.md              # 新增插件时要同步的位置
├── LICENSE                      # MIT
└── README.md                    # 本文件
```

## 常见问题

**Q：全装和单装会冲突吗？**
不会。全装脚本执行的就是七条单装命令，每个插件独立注册自己的 loader id，没有第二个「集合包」参与。

**Q：只装了 `search` 没装 `searchx` 会怎样？**
面板正常工作，全文检索自动退回宿主 `sessions.searchStream`（受 20 条上限影响），也搜不到工具输出。建议补装 `searchx`。

**Q：`guard` 装了会不会打断模型自己的判断？**
会有一点代价，这是它设计上的取舍。DSH 默认把「想完就停、没有正文」当作合法结束，理由是不想让这类模型陷入重试循环；`guard` 反过来取舍，把这种情况当失败重试。所以极少数「本来就打算不说话」的回复会被重试一次。如果你更在意不打断模型，就别装。

**Q：`notrace` 会改 DSH 源码吗？**
不会。它向 profile 叠加 patch 把遥测相关 row 设为 `disabled`，并在宿主进程包一层 fetch guard。DSH 升级后跑一次 `npm test` 可验证 row 是否仍对得上。

**Q：0.4.1-alpha.1 需要授予 exact-version 豁免吗？**
不需要。顶层 `engines.dsh: ">=0.2.3-alpha.4"` 在桌面端兼容闸门（`includePrerelease: true`）下已经满足，不会被判为不兼容。

**Q：装完不生效？**
桌面端必须 `Cmd+Q` 完全退出再开，插件状态请在 **Plugins 面板**查看。CLI 不能读写 desktop profile：`dsh plugin --profile desktop list` 会报 `profile "desktop" is managed exclusively by the Electron application`。

## 许可

[MIT](./LICENSE) © Banny
