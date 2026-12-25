<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-searchx — 会话搜索的宿主侧 Remote 服务：跨会话分页、事件检索、工具输出定位

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.0--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

「会话搜索面板」（`dsh-npie-search`）的宿主侧能力服务。它通过 DSH 的 Typert Remote 机制，把宿主内部 `sessionQuery` 的能力暴露给浏览器端的搜索面板。

[← 返回 dsh-npie-hostkit](../README.md)

> 本插件是 dsh-npie-hostkit 的成员：为 search 面板提供宿主侧检索服务。

## 安装

本插件**必须配合** `dsh-npie-search` 一起用。单独装它没有界面。

**桌面端（desktop profile）**：desktop profile 由 Electron 独占管理，CLI 会报 `error: profile "desktop" is managed exclusively by the Electron application`，因此请在 DSH 的 **Plugins 面板 → Add plugin** 里填写：

```text
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
```

**Web 等非 desktop profile** 才用 CLI 安装：

```bash
# 单装本插件（非 desktop profile）
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
# 一键装齐七个插件（仅非 desktop profile）
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

桌面端装完后需要 **Cmd+Q 完全退出 DeepSeek Harness 再打开**，强刷浏览器不够（宿主侧改动必须重启）。

卸载：桌面端在 Plugins 面板移除；非 desktop profile 用 `dsh plugin --profile web remove dsh-npie-searchx`

## 它能做什么

三个 Remote 方法，浏览器通过 `globalThis.__npieSearchX` 调用：

| 方法 | 作用 |
|---|---|
| `searchSessions` | 跨会话全文检索，循环 cursor 翻页，突破浏览器侧 `sessions.search()` 的 20 条硬上限 |
| `searchEvents` | 会话内检索事件，命中包括 `tool/result` 在内的全类型事件（工具输出检索） |
| `readEvent` | 读取指定事件及前后上下文，用于定位到具体某一轮 |

## 怎么用

浏览器 Console 里执行：

```js
globalThis.__npieSearchX.ready   // 应为 true
await globalThis.__npieSearchX.searchSessions({ query: '搜索', limit: 60 })
```

返回 `count > 20` 即说明突破 20 条生效。完整的三项能力自检脚本见 `dsh_web/docs/searchx-selfcheck.js`。

## 版本与适配

- **支持范围**：顶层 `engines.dsh` 声明为 `>=0.2.3-alpha.4`；桌面端 0.4.0-alpha.1 的兼容闸门以 `includePrerelease: true` 判定 semver，落在区间内。
- **0.4.0-alpha.1 适配**：客户端注入键迁移到 `remote:npieSearchX`，宿主侧 `sessionQuery` 与 `TypertRemoteService` 契约经桌面端核对仍有效；全量测试 9 项通过，暴露 `searchSessions` / `searchEvents` / `readEvent` 三个 Remote 方法。
- **0.2.3-alpha.4 兼容修复**：早期版本把 `@deepseek-ai/dsh-typert-protocol` 写成锁死版本的 `peerDependencies`，被 DSH 兼容性闸门判为「不兼容」。现改为插件自带副本（协议包在 alpha.3 → alpha.4 源码逐字节相同，跨副本类型判断走 `Symbol.for`），版本声明统一走 `dsh.engines.dsh`，并加了 `npm test` 版本门护栏。
- **API 移除规避**：0.2.3-alpha.1 移除了 `ctx.sessionQuery.inspectSession`；本插件只用 `searchSessions` / `searchEvents` / `readEvent` / `listSessions`，不触碰被移除的 API。

## 工作方式

- 宿主侧依赖 `sessionQuery`（由 `@deepseek-ai/dsh-session-query-sqlite` 提供），不在浏览器侧使用。
- `@deepseek-ai/dsh-typert-protocol` 由插件自带 `node_modules` 里的副本提供（`devDependencies` 锁具体版本），**刻意不写进 `peerDependencies`**。
  写成 peer 并锁死版本号时，DSH 的兼容性闸门会拿这条声明跟内核版本比对，内核一升级插件就被判「不兼容」。
  协议包在 0.2.3-alpha.3 → alpha.4 之间源码逐字节相同，跨副本的类型判断走 `Symbol.for`，所以自带副本能直接跑在新内核上。
- 权限口径照抄官方 `dsh-api-session-controller/src/list.ts`：只返回 `cwd` 存在且 `origin` 不存在的侧栏可见会话，排除子会话与侧边会话。
- 设了工作预算：最多翻 3 页、单次 800ms 时间上限，避免大会话卡死 UI。

## 变更记录

- 2026-12-06 0.0.2：修掉被 DSH 0.2.3-alpha.4 判「不兼容」的问题——删掉写死版本的 `@deepseek-ai/dsh-typert-protocol` peer，版本声明统一走 `dsh.engines.dsh` 宽松范围；新增 `npm test` 版本门护栏。
- 2026-12-03 初版：三个 Remote 方法 + 权限过滤 + 翻页/时间预算；补标准图标与中文名。

## 许可

[MIT](../LICENSE) © Banny
