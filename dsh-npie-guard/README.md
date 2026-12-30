<div align="center">

<img src="./icon.svg" alt="空停守卫" width="72" />

# 空停守卫

**模型想完就停、一个字没输出时，让它自动重试一次。可选，不是人人都需要。**

中文 · [English](README.en.md)

[![license](https://img.shields.io/badge/license-MIT-6d3bf5.svg)](./LICENSE)
[![dsh](https://img.shields.io/badge/dsh-0.4.1--alpha.1-6d3bf5.svg)](https://github.com/deepseek-ai/deepseek-harness)
[![tests](https://img.shields.io/badge/tests-passing-brightgreen.svg)](./test)

</div>

---

## 你会遇到这个情况吗

用带思考过程的模型时，偶尔会碰上这几种：

- 这一轮**什么都没出来**，光标闪一下就结束了
- 没有报错，没有提示，像什么都没发生
- 手动再发一次，又正常了

只要你用带思考能力的模型，都可能撞上，不分官方还是第三方。

这不是网络抖动，是模型真的提前结束了。

---

## 它做了什么

先说清楚：**这不是修 bug，是换一种取舍。**

模型有时候会**想完就停**——思考内容吐了，正文一个字没有，工具也没调。这种情况在 DSH 里是**合法**的：它算「正常结束，只是没说话」。

DSH 的设计是把它当正常结束，理由写在代码注释里：把这种回复误判成失败，会让那些本来就打算想完就停的模型陷入重试循环。所以 DSH 只在一个很窄的条件下才判空——**一个内容块都没有**。

问题在于：模型吐了思考内容，就有了一个内容块。于是「想完就停」和「正常结束」在 DSH 眼里长得一样。

这个插件换了个取舍：**把「只有思考、没有正文」也当失败来重试。**

| | 没装（DSH 默认） | 装了 |
|---|---|---|
| 模型想完就停 | 当作正常结束，没有正文 | 判为失败，交给 DSH 重试 |
| 代价 | 偶尔遇到没有正文的回合，得自己再发一次 | 极少数「本来就打算不说话」的回复会被重试 |
| 改写次数 | — | **每个会话只改写 1 次**，之后如实失败 |

> 注意区分两个数字：**改写 1 次**是本插件的闸门；**重试 5 次**是 DSH 自己的默认上限。改写发生后这一轮会失败并被 DSH 重试，所以从你的角度看，最多会看到 5 次重试，但插件只改写第一次。

**所以这是可选取舍，不是必装。** 你更在意「别出现没有正文的回合」，就装；更在意「绝不打断模型自己的判断」，就别装。

### 关于重试次数

改写后会交给 DSH 的重试机制，**默认配置下最多重试 5 次**（`dsh-llm` 的 `DEFAULT_MAX_RETRIES`）。

但这个数字取决于你的 provider 配置：

- 你可能改过 `maxRetries`
- `EMPTY_RESPONSE` 可能被移出可重试列表，那这一轮会直接报错、不重试
- 如果用 `always` mode，DSH 那边**没有重试上限**

最后一条最危险：遇到一个总是想完就停的模型，会无限重试、持续计费。

所以本插件自己加了闸门：**每个会话只改写 1 次**。用完配额后，后续的同样情况一律原样透传，让这一轮如实失败，并打一条 warn。

计数器按会话累计，跨请求持有——因为 DSH 的重试是重新发起一次请求，不是在同一轮流里重来。一轮真正开始或结束时清零。

---

## 安装

先确认你的 profile 目录。桌面端一般是 `desktop`，Web 端一般是 `web`：

```bash
cd ~/.dsh/profiles/<你的 profile 名>
```

不确定的话，`ls ~/.dsh/profiles/` 看一眼，哪个是你正在用的就进哪个。

**第一步**，把插件加进依赖。打开 `package.json`，在 `dependencies` 里加一行：

```json
"dsh-npie-guard": "link:/你的路径/dsh-npie-guard"
```

`/你的路径/` 换成你实际放插件的位置。比如插件放在家目录下的 `Documents/plugins/dsh-npie-guard`，就写 `link:~/Documents/plugins/dsh-npie-guard`。

**第二步**，在同一个文件的 `dsh.profile.bundles` 数组里加一行：

```json
"dsh-npie-guard"
```

**第三步**，装依赖：

```bash
pnpm install
```

**第四步**，重启 DSH。

> Host 半区的改动必须重启才生效，改完不重启等于没装。

---

## 装完怎么确认

重启后看启动日志，应该有一行：

```text
[npie-guard] 空停守卫已挂载（llm/stream）
```

没看到这行，按顺序排查：

1. `grep npie-guard ~/.dsh/profiles/<你的 profile 名>/package.json` —— 确认 `dependencies` 和 `dsh.profile.bundles` **两处都在**
2. 确认 `pnpm install` 没报错，且 `node_modules/dsh-npie-guard` 这个链接真实存在
3. 确认真的重启了（不是只关了窗口）

### ⚠️ 顺序很重要：先 install，再重启

DSH 启动时会**自动重写** `dsh.profile.bundles` 这个数组。它逐个检查每个条目能不能解析到真实包，**解析不到的直接从数组里删掉**（`dsh-plugin-manager` 的 `reconcile()`）。

所以如果你先加了 `bundles` 条目、没跑 `pnpm install` 就重启，那一条会被静默删除——不报错，就是没了。

**正确顺序：**

```bash
# 1. 改 package.json（dependencies + bundles 两处）
# 2. 先装依赖
pnpm install
# 3. 确认链接真的建好了
ls -l node_modules/dsh-npie-guard
# 4. 最后才重启 DSH
```

如果条目已经丢了，重新加回去、`pnpm install`、再重启即可。

---

## 配置

**没有可配置项**，装上就生效。

想关掉的话，在 profile 的 `cordis.patch.yml` 里加一条：

```yaml
- id: npie-guard
  disabled: true
```

这是 DSH 原生的开关，不用改插件代码。

---

## 什么情况下不用装

说清楚边界，省得你装了发现没用：

- **你的模型不输出思考过程** —— 没有思考内容就凑不齐触发条件，装了一样用不上。这类模型的空回复 DSH 自己能识别，不需要额外补
- **你遇到的是网络断开** —— 那是另一类错误，DSH 有自己的重试逻辑，和这个无关
- **你从没遇到过空白回合** —— 那就不用装，省点启动开销

---

## 原理

<details>
<summary>想看看它是怎么判断的，点这里</summary>

DSH 有**两套**独立的适配器，判定逻辑各写各的，但结论一样——都只看「有没有内容块」，不看内容块里是不是空的。

**路径一：`dsh-llm-pi-ai`**（OpenAI 兼容路由、第三方模型、pi-ai 内置的 `deepseek` provider 都走这条）

```js
case "stop":
  if (message.content.length === 0) return { kind: "error", failure: { code: EMPTY_RESPONSE_CODE } };
  return { kind: "stop" };
```

**路径二：`dsh-llm-deepseek`**（DeepSeek 原生 Messages 适配器）

```js
if (blocks.size === 0 && reason.kind === "stop") throw new LlmError("DeepSeek Messages returned no content", "EMPTY_RESPONSE");
```

两条路径的共同点：只数块的数量。

模型只吐思考内容时，`content` / `blocks` 里有一个 reasoning 块，**数量不是 0**。于是被判成正常结束。

插件挂在每次模型调用的出口上，逐个检查回来的数据块。判定「有产出」的标准是：

| 回来的东西 | 算不算有产出 |
|---|---|
| 有正文文字（哪怕只有空格） | ✅ 算 |
| 完全没有正文 | ❌ 不算 |
| 任意工具调用 | ✅ 算 |
| 思考内容 | ❌ 不算 |
| 图片 / 文件等其它内容 | ✅ 算 |

> 注意「哪怕只有空格也算」这一条：这是刻意和 DSH 对齐的。DSH 判的是 `content.length`，纯空白文本长度是 1，不算空。如果插件判得更严，就会误改「模型有意只回空白」的回合。

**一个已知边界**：如果某个 finish 块**同时**缺 `reason` 又只有思考内容，本插件会先给它补上 `reason: stop`，而「是否改写」的判断用的是补之前的原始块。所以这种回合**不会**被改写，会按正常结束处理。

影响很小——正常的适配器不会发缺 `reason` 的 finish（补的时候会打 warn 提示上游有问题）。这里记下来是因为它确实存在。

只有「结束原因是正常停止」+「一样产出都没有」两个条件同时成立，才改写成可重试的空响应。

`EMPTY_RESPONSE` 本来就在 DSH 的默认可重试列表里，所以改写完，重试会自动发生，不用另外配。

</details>

---

## 踩过的坑

都是我自己踩的，写下来免得你重复：

| 坑 | 后果 | 现在怎么处理的 |
|---|---|---|
| 导出 `Config` 用了 Standard Schema 格式 | 插件一加载就崩，报 `Cannot read properties of undefined (reading 'kind')` | 不导出 `Config`，配置在代码里自己判。DSH 只认 Schemastery 原生格式 |
| 把缺 `reason` 的结束块原样传下去 | DSH 组装回复时读到 `undefined.kind`，整轮失败 | 缺了就给补一个默认值 |
| 用 `ctx.effect` 手动清理 `ctx.on` | 卸载时重复清理，报错 | `ctx.on` 自己会清理，不用管 |

这三条都有测试守着，不会退回去。

---

## 测试

```bash
npm run check
```

49 个用例，覆盖：

- 各种数据块的产出判定（包括空对象、非法输入）
- 只有思考内容时会被改写
- 完全空的时候会被改写
- **有正文或工具调用时不会被改写**（这条最关键，防止误伤）
- 长度超限、工具调用、内容过滤等其它结束原因原样放行
- 错误结束不会被二次改写
- 中间的数据块不丢不增
- 缺 `reason` 的结束块会被补齐，且**会打 warn 留痕**
- **单轮改写上限**：达上限后原样透传并告警，不会无限重试
- 纯空白正文算有内容（与 DSH 口径一致，不误改）
- 畸形数据不抛异常
- 图标、本地化、manifest 的升级护栏

---

## 版本与适配

- **支持范围**：顶层 `engines.dsh` 声明为 `>=0.2.3-alpha.4`；桌面端 0.4.1-alpha.1 的兼容闸门以 `includePrerelease: true` 判定 semver，落在区间内。
- **0.4.1-alpha.1 适配**：已对照桌面端 0.4.1-alpha.1 的 `app.asar` 核对 `agent/pre-step` 与 `llm/stream` 仍为可拦截的 waterfall，`EMPTY_RESPONSE` 仍在 `DEFAULT_RETRYABLE_CODES`，流式分片仍包含 `text-delta` / `tool-call-delta` / `block-start`；全量测试 52 项通过。插件本身不监听已被 `agent/request-finish` 取代的 `agent/request-error`。

## 来源

思路来自网易有道的 [LobsterAI](https://github.com/netease-youdao/LobsterAI)（MIT 协议），`dsh-bundles/lobsterai-host/plugins/empty-stop-guard.mjs`。

它在真实产品里遇到过同样的问题，所以专门写了这个守卫。DSH 的设计记录也承认这类回复是「合法但无用」的，并没有说这种情况不会发生。

这个实现是重写的，不是直接拷。具体改了什么：

- 去掉了它对 `model-bridge`、`shared-state`、自有重试表的所有依赖
- 原版自己列了一份可重试错误码；核实后确认 `EMPTY_RESPONSE` 本来就在 DSH 默认列表里，所以省掉了
- **原版已有 `typeof chunk === 'object'` 这类畸形防护**，不是我的新增；我额外加的是「缺 `reason` 时补齐」，而且补的时候会打 warn
- **加了单轮改写上限**（原版没有）：DSH 的 `always` mode 没有重试上限，不加闸门会无限重试
- 判定口径与 DSH 对齐（纯空白文本算有内容），原版判得更严

原版重试上限 3 次，这里不设那个数字，跟随 DSH 自己的配置。

按 MIT 协议保留署名。

## License

[MIT](./LICENSE)
