# 变更记录

## 0.2.0 — 2026-12-06

- 新增 **patch 失效自检**（`audit.js`）：启动后向 loader 查每个被禁 row 的**有效** `disabled` 状态（含父级继承），三类分档上报——
  - 漏禁用（row 存在但仍启用）→ `logger.error`，这是真的隐私风险；
  - 缺失（row 不存在）→ `logger.warn`，上游改名或移除，需人工确认；
  - 已禁用 → `logger.info`。
- 修正 0.1.0 中一处**错误注释**：原文写「Loader 会报 "no matching row" 并跳过」，实测 loader（`applyPatches`）的真实行为是 `warn("patch: entry %C not found", id)`，既不抛错也不中断启动。正是这种「只警告、无中断」让失效难以察觉，故补自检。
- 自检**只读、不自动修补**：自动补 patch 会把「上游改名」变成静默猜测，比明确报错更危险。
- 新增 `auditPatches` 配置（默认 `true`，volatile）；关闭仅停自检，不放开任何遥测。
- 可选服务按项目规范处理：`loader` **不进** `inject`，走 `ctx.reflect.get('loader', false)` 现取；取不到则跳过自检，不影响 fetch guard。
- 测试从 14 项增至 **30 项**，新增覆盖：
  - 自检在缺失／启用／禁用／可选 row 四种情形下的判定与分级；
  - `disabled` 只认严格 `true`，防止上游改成 `1` / `'true'` 时误判为已禁用；
  - **与真实 `cordis.patch.yml` 对账**：文件禁用的 row 必须与 `GUARDED_ROWS` 完全一致，改了 YAML 忘改常量会红；
  - 每条禁用必须带 `config: {}`。
- 测试辅助函数 `makeCtx` 修复：原来只保存最后一个 effect 的 cleanup，`apply` 新增第二个 effect 后会覆盖掉 fetch guard 的 cleanup，导致 fetch 还原失败。改为数组 + 逆序执行。
- 基线更新为 DSH 0.2.3-alpha.4；已实测该版本下 7 条禁用全部生效。
- 已知限制不变：不覆盖 Electron 主进程更新检查、账号登录设备信息、服务端本就可见的内容、已上传历史数据。

## 0.1.0 — 2026-11-26

- 初版：自制插件 `dsh-npie-notrace`，先做桌面端。
- 基线核实：DSH 0.2.3-alpha.2（运行时 `Runtime.getVersion` 实测）；`dsh-base` + `dsh-web-app` 两个 bundle 的 7 个 row id 全部存在。
- `cordis.patch.yml`：禁用 `deepseek-llm-api-extensions` / `session-log-deepseek` / `plugin-package-inventory-deepseek` / `session-telemetry-otel` / `product-analytics` / `desktop-product-telemetry` / `otel`；插入 fetch guard 行。
- fetch guard：去 `x-deepseek-harness-*` 头、去顶层 `dsh_*` 字段、拦配置域名；`blockedHosts` 改为可配置、volatile 热更新。
- 按项目规范：不写死 `@deepseek-ai/dsh-*` peer，`engines.dsh` 用宽松范围；逻辑拆到无依赖的 `core.js` / `guard.js`，14 项单元测试全绿。
- 自审补漏：fetch guard 同时覆盖 `init.body` 字符串与 `Request` 对象 body 两种形态（先 clone 读 body 再重建，避免 bodyUsed 误判）；修正 volatile 配置解包（读 `{get()}` 而非裸值）。
- 组合实测发现并修复：基线 row 自带 `config` 时，patch 只写 `disabled: true` 不生效；全部 7 行改为带 `config: {}` 后在真实 `dsh --dump-config` 组合中确认全部禁用。
- 已知限制：不覆盖 Electron 主进程更新检查、账号登录设备信息、服务端本就可见的内容、已上传历史数据。
