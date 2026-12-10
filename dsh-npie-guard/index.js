/**
 * dsh-npie-guard —— 空停守卫。
 *
 * 治一个具体的坑：带思考能力的模型偶尔只流出半截 reasoning_content，
 * 然后以 finish_reason:"stop" 收尾，可见文本与工具调用都是零。
 * 用户看到的是一个空白回合，没有任何提示。
 *
 * 触发条件（三者同时成立）：模型带思考能力 + 这轮吐了思考内容 + 思考完直接停。
 *
 * 为什么 DSH 自己没兜住：
 *   dsh-llm-pi-ai 的 mapStopReason 只在 `message.content.length === 0` 时判
 *   EMPTY_RESPONSE。而 reasoning-only 时 content 里有一个 reasoning 块，
 *   长度非 0，于是漏过去了。
 *
 * 本插件把这种 finish 块改写成可重试的 EMPTY_RESPONSE。因为 EMPTY_RESPONSE
 * 本来就在 dsh-llm 的 DEFAULT_RETRYABLE_CODES 里，重试由 dsh-llm-retry
 * 自动接手，不需要改重试表。
 *
 * 零外部依赖，纯函数，可独立单测。
 */

import { DEFAULT_MAX_REWRITES, guardEmptyStopStream } from './empty-stop-guard.js';

/** 单轮最多改写几次。可用 profile 配置覆盖，见 cordis.patch.yml。 */
const MAX_REWRITES = DEFAULT_MAX_REWRITES;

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
  // ctx.on 注册的监听随插件 fiber 自动清理，不需要手动 effect + dispose。
  // 之前多套了一层 ctx.effect 去 dispose，卸载时会重复清理导致报错。
  ctx.on('llm/stream', (options, next) => {
    try {
      return guardEmptyStopStream(next(), options, ctx.logger, { maxRewrites: MAX_REWRITES });
    } catch {
      // 连包装都失败时，退化成完全不干预
      return next();
    }
  });

  ctx.logger?.info?.('[npie-guard] 空停守卫已挂载（llm/stream）');
}
