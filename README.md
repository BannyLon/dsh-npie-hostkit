# dsh-npie-hostkit

**补齐和增强 DeepSeek Harness 宿主功能的插件套件。** 一个仓库，六个插件：想装哪个装哪个，也能一条命令全部装齐。

> 面向 DeepSeek Harness **0.2.3-alpha.4**（macOS 桌面端）实测；只通过 profile 挂载，不改 DSH 源码。

## 插件一览

| 插件 | 目录 | 作用 |
|---|---|---|
| 对话流折叠 | [`fold/`](./fold/) | 超长用户消息气泡限高渐隐、长文本粘贴收成可悬停查看的引用贴片 |
| 模式推荐 | [`modeguide/`](./modeguide/) | 一句话判断该用哪个 Agent 预设，给两句可复核理由 |
| 系统通知 | [`notify/`](./notify/) | 回合结束 / 等待你操作时发真正的系统通知，点击叫回窗口 |
| 关闭遥测 | [`notrace/`](./notrace/) | 关掉会话日志上传、插件清单上报、反馈遥测与桌面埋点 |
| 会话搜索面板 | [`search/`](./search/) | 居中会话搜索面板：标题+全文、工作区分组、键盘操作、命中高亮 |
| 会话搜索服务 | [`searchx/`](./searchx/) | `search` 的宿主侧能力服务，跨会话分页与事件级检索 |

`search` 与 `searchx` 互为搭档：面板通过服务突破浏览器侧 20 条上限并检索工具输出；服务未装上面板也能用（自动退回宿主搜索）。

## 安装

### 单装某一个

```bash
dsh plugin --profile desktop add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
```

把 `fold` 换成 `modeguide` / `notify` / `notrace` / `search` / `searchx` 即可。装 `search` 时建议连 `searchx` 一起装。

### 一键全装（推荐）

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

脚本只是把上面那条单装命令对 6 个目录各跑一次——全装和单装用的是**完全相同的机制**（每个插件独立注册），所以不会产生冲突，你之后想卸载其中某一个也直接：

```bash
dsh plugin --profile desktop remove dsh-npie-fold
```

## 从源码安装（开发）

```bash
git clone https://github.com/BannyLon/dsh-npie-hostkit.git
cd dsh-npie-hostkit
bash install-all.sh --local "$PWD"
```

`--local` 会用 `link:<绝对路径>` 装本地目录，改完源码强刷/重开即可生效，适合开发调试。

## 版本与适配

每个插件目录的 README 都有独立的「版本与适配」段（中英双语），写明支持的 DSH 版本、实测版本和升级注意事项。统一结论：6 个插件均已在 **DSH 0.2.3-alpha.4** 跑通测试。

##  License

MIT © Banny
