<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-search — 会话搜索面板：标题 + 全文、按工作区分组、键盘操作、命中高亮

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

把 DeepSeek Harness 左侧栏那个「原地展开的小搜索框」换成居中的**会话搜索面板**：支持标题搜索、正文全文检索、按工作区分组、键盘操作、命中高亮，并能定位到会话里的具体某一轮。全文检索通过配套的宿主侧服务 `dsh-npie-searchx` 跨会话分页；不装它也会自动降级到宿主自带的搜索，仍然可用。

> 这是给 **DeepSeek Harness 桌面端**用的插件。装完需要 `Cmd+Q` 完全退出再打开，浏览器强刷不够。

[← 返回 dsh-npie-hostkit](../README.md)

> 本插件是 dsh-npie-hostkit 的成员：把左侧搜索换成居中会话搜索面板。

## 它能做什么

- **居中面板，打开即聚焦**：按 `⌘K`（或点侧栏的「搜索会话」按钮）弹出；大输入框打开即聚焦，点左上角放大镜可以看「最近搜索」，不想看就不点（默认不弹）。
- **四个分类 + 按工作区分组**：全部 / 会话 / 工作区 / 归档；结果按工作区分组，每组标题带命中数量。
- **每条结果带相对时间与命中片段**：如「3 天前」，关键词高亮；归档会话只在「归档」分类出现，标灰，回车可恢复。
- **空查询也有内容看**：显示最近 10 个会话。
- **只留真实命中**：宿主全文索引会把注入到消息里的记忆块一并索引，造成大量假命中；面板按摘要特征识别并剔除这类结果（会话级、事件级都过滤），命中数按净化后的结果重算，展示片段以关键词为锚点开窗，首行即可看到高亮。
- **三个进阶能力**（依赖 `dsh-npie-searchx`，见下）：正文检索突破宿主 20 条上限（最多 100 条）、搜工具输出（`tool/result`）、定位到会话里的具体某一轮。
- **失败不出事**：任何一步失败都只是「某个功能不生效」，不会白屏、不会把 App 搞挂。

## 安装

**桌面端（推荐）**：desktop profile 由 Electron 独占管理，用 CLI 安装会报 `error: profile "desktop" is managed exclusively by the Electron application`。在 DSH 的 **Plugins 面板 → Add plugin** 里填：

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-search
```

**CLI（仅 web 等非 desktop profile）**：

```bash
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-search
```

进阶能力依赖同目录的兄弟插件 **`dsh-npie-searchx`**（宿主侧 Remote 服务），两个都要装、都要启用：

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-searchx
```

一键装齐七个插件（该脚本**只适用于非 desktop profile**，默认装到 desktop 会失败，桌面端别用）：

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

桌面端装完需要 **Cmd+Q 完全退出 DeepSeek Harness 再打开**，强刷浏览器不够。

卸载：非 desktop profile 用 `dsh plugin --profile web remove dsh-npie-search`；桌面端在 Plugins 面板里移除。

如果只想用基础面板（不要那三个进阶能力），可以只装 `dsh-npie-search`——它会降级到宿主自带的搜索，仍然能用。

## 怎么用

按 `⌘K`（或点侧栏的「搜索会话」按钮），屏幕中央弹出面板：

- **大输入框**，打开即聚焦；点左上角放大镜可以看「最近搜索」，不想看就不点（默认不弹）
- **四个分类**：全部 / 会话 / 工作区 / 归档
- **按工作区分组**，每组标题带命中数量
- 每条结果带**相对时间**（如「3 天前」）和**命中片段**，关键词高亮
- 归档会话只在「归档」分类出现，标灰；回车可恢复
- 空查询时显示最近 10 个会话，打开就有东西看

**键盘操作**：

| 键 | 作用 |
|---|---|
| `↑` / `↓` | 上下切换结果 |
| `↵` | 打开选中的会话 |
| `⌘↵` | 切换分类 |
| `Esc` | 先清空搜索词，再按一次关闭面板 |
| `Tab` | 焦点只在面板内循环 |

## 配置

三个进阶能力依赖同目录的兄弟插件 **`dsh-npie-searchx`**（宿主侧 Remote 服务）。两个都要装、都要启用。

| 能力 | 怎么用 | 效果 |
|---|---|---|
| **突破 20 条** | 正常搜就行 | 正文检索不再卡在宿主的 20 条上限，最多取 100 条 |
| **工具输出检索** | 搜到会话后，点结果行右侧的「⌕ 事件」 | 在该会话内搜事件，能搜到 `tool/result`（工具输出） |
| **定位到具体某一轮** | 展开事件列表后，点其中一条 | 显示「第 N 条 · 类型 · 上下文 X/Y」，定位到那一条消息 |

### 怎么确认这三个真的生效了

最可靠的方法是用自检脚本，绕过 UI 直接调底层接口：

1. 打开 App，按 `F12` 打开开发者工具，点 **Console（控制台）**
2. 打开 `docs/searchx-selfcheck.js`，把全文复制粘贴进控制台，回车
3. 看三段输出，每段都有 `✓ 成功` / `⚠` / `✗` 的判断

如果 `__npieSearchX 不存在` 或 `Remote 未就绪`，先 `Cmd+Q` 重启 App 再试。

（日常使用不用跑这个脚本，它只是验收时确认用的。该自检脚本与专题报告不随本开源仓库发布，只在工作区 `dsh_web/docs/` 下。）

## 版本与适配

- **支持范围**：`package.json` 的 `dsh.engines.dsh` 声明为 `>=0.1.2-alpha.2 || >=0.1.5-rc.2 || >=0.1.7-alpha.2`。
- **支持范围**：顶层 `engines.dsh` 声明为 `>=0.2.3-alpha.4`；桌面端 0.4.1-alpha.1 的兼容闸门以 `includePrerelease: true` 判定 semver，落在区间内。
- **0.4.1-alpha.1 适配**：0.4.1 移除了 `sessions.search`，全文检索迁移到 `sessions.searchStream`（`matches` / `done` 帧）；已核对桌面端 `app.asar` 中 `slots`、`locale`、`sessions`、`workspaces`、`uiWorkspace`、`shortcuts`、`shell.overlay` 及快捷键协议语义仍有效；全量测试 76 项与面板探针 49 条断言通过。
- **依赖服务**：全文检索通过配套的宿主侧服务 `dsh-npie-searchx`（Typert Remote）跨会话分页；远端未就绪、失败、超时或返回空结果时自动退回宿主 `sessions.searchStream`，功能不中断。两者建议同装。
- **构建产物**：`client.js` 由 `build.mjs` 生成，头部带 `source-sha1`；Git 安装拉仓库内已提交的产物，不跑构建。改源码后 `node build.mjs --check` 自检。
- **已知边界**：窄屏/触屏未做真机验证；面板会缩到 `100vw - 32px`。

## 工作方式

### ⌘K 是怎么接管的

桌面端主进程在 `before-input-event` 里就拦了快捷键，渲染层收不到 `keydown`，所以**必须**走宿主自己的快捷键系统。

插件注册了一条新命令 `npie.searchPanel.open`，默认不占键位（避免和宿主 `session.search` 撞车），首次启动时通过宿主的「显式改键」把 `⌘K` 挪过来，同时把宿主那条设为未绑定。只做一次（`dsh.npie-search.claimed.v1` 记账），之后你自己在设置页改键，插件不再插手。

> 注意：如果你把宿主搜索改回 `⌘K`，两条命令会冲突，其中一条会失效。要用本插件就别改回去。

0.3.0-rc.1 的宿主把这条路收得更窄，下面四条都是这轮实测的结论 —— 写在这里，免得下次重新踩一遍：

- **revision 一直在动。** 宿主每次注册命令都会走 `syncDefinitions()` → `setDefinitions()` → `accept()`，而 `accept()` 每次都换一个新 revision。启动期各插件陆续注册，**手里那份 revision 到下一次调用时必然过期**，`edit` 直接回 `stale`。所以每次投递前都要重读发布快照，且只在「读到的 revision ≠ 上一次实际投出去的」时才重投（上限 6 次、间隔 120ms）；同一个值再撞一遍还是 `stale`，重投没有意义。
- **顺序不能反。** 想抢占别人**默认**键位的 `set` 会被判 `conflict`（`conflicts: ['session.search']`），所以必须**先把宿主那条 `set null` 让开、再占位**。「先占位、再让开」在 0.3.0 上永远失败。
- **抢不到要回滚。** 占位失败就把 `session.search` 复位，不让你白丢 `⌘K`。
- **浏览器版不接管。** 宿主对 `runtime === 'web'` 有浏览器保留键白名单，`⌘K` 不在内，`bindingIssue()` 直接判 `unsupported-browser`（这不是"被别的命令占了"，`conflicts` 是空数组）。桌面端 Electron 不受此限 —— 在 `dsh web` 里 ⌘K 抢不到是宿主策略，不是插件坏了。

### 它不做什么

- 不改宿主源码
- 不改会话数据（一个字节都不动）
- 不用 CSS 类名 hack（只认宿主自己的锚点和按钮 `aria-label`）
- 不抢宿主已有的命令 id

任何一步失败都只是「某个功能不生效」，不会白屏、不会把 App 搞挂：

| 失败点 | 表现 |
|---|---|
| 命令注册失败 | 面板照常，只是 `⌘K` 打不开；侧栏按钮仍可点开 |
| 改键被拒 | 同上，`⌘K` 仍归宿主 |
| searchx 没装/没就绪 | 正文检索回退到宿主接口（限 20 条），其余功能照常 |
| 远端检索超时 | 1.5 秒后自动回退到宿主接口，不会一直「正在搜索」 |
| React 不兼容 | 面板不出现，控制台一条 warning |

## 已知边界

- **语义检索**不做：收益/成本不划算，同类工具也都是默认关闭。
- **代码 blame 到会话**不做：超出搜索插件范围。
- **窄屏/触屏**没专门适配：面板会缩到 `100vw - 32px`，但没在真机上测过触屏。

## 开发

```bash
npm run build        # 从 src/ 生成 client.js
npm run build:check  # 校验 client.js 与 src/ 一致（交付前必跑）
npm test             # 构建校验 + 76 项测试 + 49 条面板探针断言
npm run probe        # 只跑浏览器探针
```

三个源文件各管一层：

- `src/core.js` — 纯函数：匹配、符号分词、时间过滤、排序、分组、键盘下标。不碰 DOM，可直接单测。
- `src/view.js` — 面板视图。**没有 JSX**（宿主加载器直接 eval 单文件，没有 Babel），一律 `createElement`。
- `src/client.js` — 触发与宿主对接：命令注册、改键、按钮拦截、远端检索接入与回退。

`build.mjs` 除了拼接还做产物自检（残留 import/export、`await` 不在 `async` 里、导出为空都会让构建失败）——这是用一次事故换来的，别关掉。

专题报告 `docs/session-search-comparison.md`：与 GitHub 同类方案的逐项对比、宿主限制的技术依据、踩坑记录。该报告不随本开源仓库发布，只在工作区 `dsh_web/docs/` 下。

## 许可

[MIT](../LICENSE) © Banny
