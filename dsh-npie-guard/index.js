/**
 * dsh-npie-guard —— 空停守卫。
 *
 * 场景：带思考能力的模型偶尔只流出半截 reasoning_content，然后以
 * finish_reason:"stop" 收尾，可见文本与工具调用都是零。这一轮就没有正文。
 *
 * 触发条件（三者同时成立）：模型带思考能力 + 这轮吐了思考内容 + 思考完直接停。
 *
 * DSH 为什么这样设计：
 *   dsh-llm-pi-ai 的 mapStopReason 只在 `message.content.length === 0` 时判
 *   EMPTY_RESPONSE；dsh-llm-deepseek 用 `blocks.size === 0`。两条都只数内容块
 *   数量。reasoning-only 时数量非 0，于是被判成正常结束。
 *
 *   这是有意为之的取舍：把这种回复误判成失败，会让本来就打算想完就停的模型
 *   陷入重试循环。
 *
 * 本插件换一种取舍：把「只有思考、没有正文」也当失败来重试。
 * EMPTY_RESPONSE 本来就在 dsh-llm 的 DEFAULT_RETRYABLE_CODES 里，重试由
 * dsh-llm-retry 自动接手，不需要改重试表。
 *
 * 零外部依赖，纯函数，可独立单测。
 */

import { DEFAULT_MAX_REWRITES, guardEmptyStopStream } from './empty-stop-guard.js';

export const name = 'npie-guard';

// 铁律：ctx.<service> 直读前必须在根 inject 声明。本插件不直读任何业务服务。
export const inject = [];

// 本插件没有可配置项，也刻意不导出 Config：
// dsh-app-boot 的 isNativeConfigSchema() 只接受 Schemastery 原生 schema
// （要求 Symbol.for('schemastery') === true 且 type 为 string、meta 为 object）。
// 导出 Standard Schema 会让该 entry 变成 status: 'unsupported'，插件加载即崩，
// 报 "Cannot read properties of undefined (reading 'kind')"。
//
// 要关闭本插件，用 DSH 原生的 disabled 机制：
//   - id: npie-guard
//     disabled: true
export function apply(ctx) {
  /**
   * 按会话累计的改写次数。
   *
   * 为什么必须放在 apply 的闭包里：DSH 的重试不是在同一轮流里重来。
   * dsh-llm-retry 挂在 `agent/request-error` 上（llm-retry/lib/index.js:185），
   * 返回 { kind: 'retry' } 后主循环会重新发起一次请求，于是触发一次全新的
   * `llm/stream`，插件也跟着重建所有局部变量。
   *
   * 计数器若定义在 guardEmptyStopStream 内部，每次重试都从 0 开始，闸门
   * 永远不触发 —— 这正是初版的问题：always mode 下会无限重试。
   *
   * @type {Map<string, number>}
   */
  const rewritesBySession = new Map();

  // 清零时机：一轮开始时清掉该会话的配额，让新的一轮重新有 1 次改写机会。
  //
  // 用 `agent/pre-step` 而不是 `step/start`：后者是**会话事件类型**（记录在
  // session/event 里），不是可 ctx.on 挂载的钩子。dsh-agent 暴露的钩子只有
  // agent/pre-step、agent/turn-stopping 等（见 runtime-types.d.ts:333/423）。
  // payload 形如 { agent, messages, turn, step }，会话标识取 agent.session.id。
  //
  // ⚠️ `agent/pre-step` 是 **waterfall** 模式（类型定义上有 @mode waterfall）：
  // 签名是 (payload, next) => Promise<PreStepDecision>，hook 必须调用 next()
  // 并把结果返回，否则整条链断掉，后续插件拿不到 next，就会报
  // "next() called multiple times"。初版漏了 next，就是这个错。
  ctx.on('agent/pre-step', (payload, next) => {
    const sessionId = payload?.agent?.session?.id;
    if (typeof sessionId === 'string') rewritesBySession.delete(sessionId);
    return next();
  });

  ctx.on('llm/stream', (options, next) => {
    // 注意：不能在这里 try/catch 包住整个返回。async generator 函数被调用时
    // 不会同步抛错，catch 永远进不去；真进去了还会导致 next() 被调用两次，
    // 等于向模型多发一次请求。异常处理放在 generator 内部逐块兜。
    const sessionId = typeof options?.sessionId === 'string' ? options.sessionId : '';
    return guardEmptyStopStream(next(), options, ctx.logger, {
      maxRewrites: DEFAULT_MAX_REWRITES,
      consumeRewrite: () => {
        const used = rewritesBySession.get(sessionId) ?? 0;
        if (used >= DEFAULT_MAX_REWRITES) return false;
        rewritesBySession.set(sessionId, used + 1);
        return true;
      },
    });
  });

  ctx.logger?.info?.('[npie-guard] 空停守卫已挂载（llm/stream）');
}
