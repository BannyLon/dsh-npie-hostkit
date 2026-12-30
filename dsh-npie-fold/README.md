<div align="center">

<img src="../assets/hostkit-logo.svg" alt="NPIE Hostkit" width="72" />

# dsh-npie-fold — 对话流折叠：超长用户消息限高渐隐，长文本粘贴成引用胶囊

[![check](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml/badge.svg)](https://github.com/BannyLon/dsh-npie-hostkit/actions/workflows/check.yml)
[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](../LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![suite](https://img.shields.io/badge/part%20of-dsh--npie--hostkit-6d3bf5.svg)](../README.md)

</div>

---

把撑满整屏的超长用户消息收起来，并把长文本粘贴收成一枚「只露正文开头、悬停能滚看全文」的胶囊：超长气泡限高渐隐，超长粘贴只占一枚引用贴片，全文随消息一起发出去 —— 不动会话记录。dsh 桌面端有两个相邻的体验缺口：用户消息气泡在宿主里**没有任何高度限制**（助手过程会折叠、工具结果会折叠，唯独你自己发的那几千字整段平铺），输入框也**照单全收**任何长度的粘贴；这个插件只补这两处，别的一概不碰。

[← 返回 dsh-npie-hostkit](../README.md)

> 本插件是 dsh-npie-hostkit 的成员：只折叠超长用户消息，不改变会话记录。

## 它能做什么

- **气泡按真实高度判定，不按字符数猜**：字符数只是前置门槛（默认 800 字），真正决定折的是渲染高度。一行 900 字符的代码在宽列里可能只有 3 行，不该折。
- **限高 + 底部渐隐 + 一键展开**：折叠高度随视口自适应（视口的 32%，夹在 180–280px，约 10 行正文）；按钮写明字数（`展开全文 · 共 3.2 千字`），语言跟随宿主 locale 服务而不是启动时的 `<html lang>`；`aria-expanded` 同步；DOM 被重渲染换掉后按文本指纹还原展开态。
- **长文本粘贴收成一枚小贴片，只露正文开头**：超过 1200 字或 16 行时，正文交给宿主的引用节点（`input.insertQuote(text, summary)`）——输入框里只多一枚**灰底圆角、左侧实心小方块图标**的贴片，文字是「正文前十四个字…」，**没有序号前缀、也不是整枚刷蓝的超链接**；正文原样随消息发出去，不落盘、不变成要模型再读一遍的文件。
- **悬停即预览，小卡也能滚到底**：宿主的悬停气泡只装得下几行，这里补一张**贴在胶囊正上方、宽 380px、最高 320px** 的全文卡（字数、行数、可滚动、可选中复制）。鼠标停 140ms 弹出，移进卡里继续滚不会被打断，移开 240ms 收起；点一下则钉住，方便点「展开到输入框编辑」。浮层期间宿主那层小气泡被临时压掉，两层不叠。卡小之后才不会把下面的对话整片盖住。
- **绝不吞内容**：会话定位失败、控制器不可用、宿主拒插、写入失败任一情况，都把原文还原给编辑器；附件被拒时会先释放刚造的草稿，不留隐形上传。老宿主没有 `insertQuote` 才退到 `.md` 附件 chip，再退到落盘 + `@path` 引用。

## 安装

**桌面端（推荐）**：desktop profile 由 Electron 独占管理，CLI 直接操作它会报 `error: profile "desktop" is managed exclusively by the Electron application`。请在 DSH 的 **Plugins 面板 → Add plugin** 里填写：

```
github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
```

**CLI（仅 web 等非 desktop profile）**：

```bash
dsh plugin --profile web add github:BannyLon/dsh-npie-hostkit#path:/dsh-npie-fold
```

一键装齐七个插件的脚本（**面向非 desktop profile**；脚本默认 desktop 不可用，请勿在桌面端用）：

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/BannyLon/dsh-npie-hostkit/main/install-all.sh)
```

桌面端装完后需要 **Cmd+Q 完全退出 DeepSeek Harness 再打开**，强刷浏览器不够。

卸载（web 等非 desktop profile）：`dsh plugin --profile web remove dsh-npie-fold`；桌面端在 Plugins 面板里移除。

## 怎么用

- 超长用户消息气泡按渲染高度限高、底部渐隐；点按钮展开全文，再点折回，重渲染后展开态按文本指纹还原。
- 一次粘贴超过 1200 字或 16 行时，输入框里只留一枚灰底圆角贴片（显示正文前十四字…），**正文原样随消息发出去**，不用再开文件。
- 鼠标停在胶囊上 140ms 弹出全文卡（可滚动、可选中复制）；移进卡里继续滚不会被打断，移开 240ms 收起；点一下钉住，方便点「展开到输入框编辑」把正文改回普通文本（草稿里有别的内容时该按钮禁用）。
- 老宿主没有 `insertQuote` 时自动退到 `.md` 附件 chip，再退到落盘 + `@path` 引用；哪一步失败都会把原文还原到输入框。

## 版本与适配

- **支持范围**：顶层 `engines.dsh` 声明为 `>=0.2.3-alpha.4`；桌面端 0.4.1-alpha.1 的兼容闸门以 `includePrerelease: true` 判定 semver，落在区间内。
- **0.4.1-alpha.1 适配**：已对照桌面端 0.4.1-alpha.1 的 `app.asar` 核对 DOM 语义锚点与插槽（`data-message-bubble`、`data-composer-card`、`data-composer-quote`、`data-quote-popover`、`data-quote-preview`、`conversation.input.overlay`、`conversation.composer.dock`、`conversation.input.left`）以及 `insertQuote` / `createDrafts` / `addAttachments` 契约均仍存在；`webServer.register` 的 `auth` 默认 `required`，本插件的粘贴路由照常走默认认证；全量测试 62 项通过。另清理了 `package.json` 中 0.4.1 内核从不读取的过期 `dsh.compat` 字段。
- **React 19 与 0.3.0**：0.2.3-alpha.2 起宿主客户端改为 React 19；**0.3.0 起宿主不再把 React 挂到全局**，`window.React` 恒为 `undefined`。气泡按钮那条链路仍然只碰 DOM：在气泡父节点追加按钮、从 fiber 链读 `sessionId`，不调用 React API。但**粘贴接管要注册插槽组件**，必须真拿到 React —— 所以 `build.mjs` 的外壳把 `require` 传给 factory（`factory: (require) => …`），优先 `require('react')`，全局变量只作老宿主的兜底。少了这一步插槽链路恒为 `null`，粘贴转文件会静默不生效（0.3.0 现场实测），因此配了一条反向判据：把外壳改成 `factory: ()` 时必须取不到 React。
- **构建产物**：`client.js` 由 `build.mjs` 生成，头部带 `source-sha1`。从 Git 安装时不会跑构建，仓库内提交的 `client.js` 即最终产物；改源码后须 `node build.mjs --check` 自检一致性。

## 工作方式

| 能力接缝 | 宿主提供 | 本插件负责 |
|---|---|---|
| 气泡锚点 | `[data-message-bubble]`（`UserContent.tsx` 写在元素上） | 只认这个属性，不碰类名 |
| 输入框锚点 | `[data-composer-card]`（`InputBar.tsx`） | 只认这个属性；会话 id 经插槽写成 `data-npie-fold-session` |
| 会话作用域 | `conversation.input.overlay` / `conversation.composer.dock`（session 作用域，组件 props 带 `sessionId`） | 注册一枚 `hidden` 标记组件，把 id 写到最近的输入框卡片上，并在卡片上挂捕获阶段粘贴监听（不依赖属性是否还在） |
| 引用胶囊（主路径） | `input.insertQuote(text, summary)`（`contract/input.ts`）— 正文进消息，`summary` 只负责输入框里的显示 | 造 `{ label, title, detail, body }` 摘要（`label` = 正文前 14 字）；按 `[data-quote-preview]` / `[data-quote-preview-text]` 等语义锚点把默认的「一行蓝字」改成灰底圆角贴片；`[data-composer-quote]` 上补悬停/点击预览 |
| 附件插入（老宿主） | `actx.get('conversation').createDrafts(id, [File], false)` → `input.addAttachments([draftId])` | 用原文造 markdown `File`，拒收时 `releaseDraftAttachment` 释放 |
| 兜底落盘 | `ctx.webServer.register({ kind: 'exact' })` | POST `/api/npie-fold/paste` 写文件，插 file 外观的 `@path` 引用 |
| 预览浮层 | 宿主 `QuotePreview` 的 `[data-quote-popover]`（只有 `title`/`detail`/短摘录） | 浮层挂 `document.body`、按**胶囊** rect 贴在其正上方，宽 380px / 高 ≤320px；开着时用 `body.npie-quote-hover` 压掉宿主那层 |

**数据流**：`paste` 捕获 → 超阈值 → 会话 id（卡片监听闭包 → 卡片属性 → React fiber 兜底）→ `preventDefault()` → `insertQuote(原文, 摘要)` → 输入框里出现胶囊、正文交给草稿；没有 `insertQuote` 才退到 `createDrafts` + `addAttachments`，再退到 `@path`，全失败就 `replayPaste()` 还原原文。悬停胶囊时从草稿投影（`> ` 前缀）反解出原文，投影读不到才用粘贴时登记的内存副本，弹出全文卡。

**状态机**：`折叠` —点击→ `展开` —点击→ `折叠`；粘贴链路是 `待判 → 已拦下 → 已插胶囊／已挂附件／已插引用` 或 `已还原`，没有第三种中间态；预览卡是 `关 —悬停 140ms→ 开（离开 240ms 收）`、`关 —点击→ 钉住`，草稿里有别的内容时只读不展开。

**落盘**：正常路径（引用胶囊）不写盘：正文就在草稿里，`insertQuote` 之后由宿主随消息发出去。只有在没有 `insertQuote` 的老宿主上，落盘的兜底贴片才出现在 `~/.dsh/dsh-npie-fold/pastes/`（跟随 `DSH_HOME`），每次写入顺手清掉 14 天前的旧文件。附件路径的文件由宿主自己的上传服务保存，插件不碰它的存储。

## 回滚

标准卸载命令见「安装」一节。若当初是手动 `link:` 安装，还需删掉 `dsh.profile.bundles` 里的 `dsh-npie-fold` 一行、`dependencies` 里的 link 行、`node_modules/dsh-npie-fold` 链接，重启即可。插件卸载时会主动摘掉自己写过的属性、按钮、预览浮层与标记，不需要清缓存。已经发出去的消息与附件由宿主保存，卸载插件不会删除。

## 已知边界

- **只处理用户消息**，不碰助手回复与工具卡片 —— 那些宿主自己已有折叠。
- **折叠不改变模型看到的上下文**：几千字的正文照样进 prompt（想让它不进，用粘贴贴片）。
- **胶囊是按「引用」形态发出去的**：正文在消息里是 Markdown 引用块（每行带 `> `）。这是宿主唯一「正文进消息、输入框只显示摘要」的原生载体；用不着引用语义时，点开胶囊用「展开到输入框编辑」改成普通文本再发。
- **只接管粘贴，不拦逐字输入**：一次粘贴超过阈值才转贴片；手动敲进去的长文本仍留在草稿里（中途改写用户输入风险太高）。
- **贴片需要会话已存在**：冷启动时还没有会话 id（宿主这时也不给 session 作用域插槽），此时粘贴按原样进入输入框；发出第一条消息后恢复正常。
- **「展开到输入框编辑」只在草稿里没有别的内容时可用**：它替换整个草稿，所以有别的文字或贴片时按钮禁用，避免把用户写的东西冲掉。
- **预览正文从草稿投影反解**：所以 App 重启后草稿恢复、胶囊照样能悬停看全文；投影读不到时才用粘贴时登记的内存副本。两者都读不到（宿主改了投影格式 + 重启过）就不弹，退回宿主自己的悬停气泡，不给半张空卡。
- **预览浮层期间宿主的小气泡被临时压掉**：否则两层叠在一起正好盖住正文。浮层收起后立刻恢复。
- **悬停预览需要鼠标**：触屏 / 键盘没有 hover，点一下胶囊同样能打开（点开是钉住的）。
- 判定依赖 `scrollHeight`，`display: none` 的会话（例如切到别的 tab）量不到高度，会在切回来时补判。

## 开发

```bash
node build.mjs             # 由 src/client.js 生成 client.js
node build.mjs --check     # 校验产物与源码一致
node --test test/*.test.mjs # 纯函数 + 宿主写盘/路由判据
node test/bubble-probe.mjs  # 真 Chrome：折叠 / 展开 / 重建
node test/paste-probe.mjs   # 真 Chrome：胶囊 / 悬停预览与滚动 / 展开编辑 / 附件与兜底 / 三种还原
node test/paste-probe.mjs --self-check  # 拆掉拦截守卫，判据必须变红
```

## 许可

[MIT](../LICENSE) © Banny
