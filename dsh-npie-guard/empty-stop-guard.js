/**
 * 空停守卫 —— 把「只有 reasoning、零可见文本、零工具调用」的 stop 结束
 * 重新分类成可重试的 EMPTY_RESPONSE。
 *
 * 为什么需要：
 *   dsh-llm-pi-ai 的 mapStopReason 只在 `message.content.length === 0` 时判
 *   EMPTY_RESPONSE。而 reasoning-only 时 content 里有一个 reasoning 块，
 *   长度非 0，于是漏过去了 —— 用户看到一个空白回合，没有任何提示。
 *
 * EMPTY_RESPONSE 本来就在 dsh-llm 的 DEFAULT_RETRYABLE_CODES 里，所以这里
 * 只负责把 finish 块改写掉，重试由 dsh-llm-retry 自动接手。
 *
 * ── 安全约束 ────────────────────────────────────────────────────────────
 * 这是插在每一次模型调用上的代码。任何异常都会让整轮失败，所以：
 *   1. 每个嵌套字段访问都先判存在，绝不裸读
 *   2. 判定逻辑包在 try 里，判定失败就原样透传
 *   3. 只改写「明确是空停」的那一种，其余一律不动
 *
 * 本文件零外部依赖，纯函数，可直接单测。
 */

export const EMPTY_RESPONSE_CODE = 'EMPTY_RESPONSE';

/**
 * 判断单个 StreamChunk 是否携带「有意义的产出」。
 *
 * 有意义的产出 = 非空白可见文本 / 任意工具调用 / 非 reasoning 的其它内容块。
 * reasoning 块一律不算 —— 这正是本守卫要治的那种「看起来跑了其实没输出」。
 *
 * @param {unknown} chunk
 * @returns {boolean}
 */
export function chunkHasActionableOutput(chunk) {
  if (!chunk || typeof chunk !== 'object') return false;
  switch (chunk.type) {
    case 'text-delta':
      // 与 DSH 对齐：只判「有没有文本」，不判文本是不是空白。
      // DSH 的 mapStopReason 用 message.content.length === 0，
      // 纯空白文本的 content 长度是 1，不算空。这里跟随同一口径，
      // 否则会误改「模型有意只回空白」的回合。
      return typeof chunk.text === 'string' && chunk.text.length > 0;
    case 'tool-call-delta':
      return true;
    case 'block-start':
      return typeof chunk.blockType === 'string'
        && chunk.blockType !== 'reasoning'
        && chunk.blockType !== 'text';
    case 'block-end': {
      const block = chunk.block;
      if (!block || typeof block !== 'object') return false;
      if (block.type === 'reasoning') return false;
      if (block.type === 'text') {
        // 同上：与 DSH 的 content.length 口径对齐，纯空白也算有内容。
        return typeof block.text === 'string' && block.text.length > 0;
      }
      return typeof block.type === 'string';
    }
    default:
      return false;
  }
}

/**
 * 判断一个 chunk 是否属于「空停」——即应当被改写的那种。
 *
 * 只有 reason.kind === 'stop' 才算。length / tool-calls / aborted / error
 * 等其他结束原因一律不算，原样透传。
 *
 * @param {unknown} chunk
 * @param {boolean} hasActionableOutput
 * @returns {boolean}
 */
export function isEmptyStop(chunk, hasActionableOutput) {
  if (hasActionableOutput) return false;
  if (!chunk || typeof chunk !== 'object') return false;
  if (chunk.type !== 'finish') return false;
  const reason = chunk.reason;
  if (!reason || typeof reason !== 'object') return false;
  return reason.kind === 'stop';
}

/**
 * 包装一个 DSH `llm/stream` 异步可迭代对象。
 *
 * 边透传边记账；遇到「空停」时把这一块替换成可重试的错误 finish，
 * 并 continue（原 finish 不再透出去）。
 *
 * 任何内部异常都不向外抛：判定失败就原样透传，绝不因为守卫本身
 * 让一轮对话失败。
 *
 * @param {AsyncIterable<object>} source
 * @param {{provider?: string, model?: string}} [options]
 * @param {{warn?: Function}} [logger]
 * @param {{maxRewrites?: number}} [limits]
 *   单轮最多改写几次。默认 1。
 *
 *   为什么需要上限：DSH 的 llm-retry 在 `always` mode 下**没有重试上限**
 *   （dsh-llm-retry/lib/index.js:164 直接 settleDownstream，不查 maxRetries）。
 *   遇到一个总是思考完就停的模型，不加闸门会无限重试、持续计费。
 *
 *   ⚠️ 计数器**不能**放在本函数里。DSH 的重试是重新发起一次请求
 *   （llm-retry 挂在 `agent/request-error` 上，返回 retry 后主循环重发），
 *   每次重试都会新建一个 guardEmptyStopStream 调用，局部计数会归零。
 *   所以真实配额由调用方通过 `consumeRewrite` 提供，跨请求持有。
 * @param {{consumeRewrite?: () => boolean}} [limits]
 *   consumeRewrite: 申请一次改写配额。返回 false 表示配额用尽，不再改写。
 *   缺省时退化为「不限制」，仅用于单测。
 * @returns {AsyncGenerator<object>}
 */
export const DEFAULT_MAX_REWRITES = 1;

export async function* guardEmptyStopStream(source, options, logger, limits) {
  let hasActionableOutput = false;
  let hasReasoningOutput = false;
  const consumeRewrite = typeof limits?.consumeRewrite === 'function'
    ? limits.consumeRewrite
    : () => true;

  for await (const chunk of source) {
    // 记账：任何一步抛错都不影响透传
    try {
      if (chunk && typeof chunk === 'object') {
        if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string' && chunk.text.length > 0) {
          hasReasoningOutput = true;
        } else if (
          chunk.type === 'block-end'
          && chunk.block
          && typeof chunk.block === 'object'
          && chunk.block.type === 'reasoning'
          && typeof chunk.block.text === 'string'
          && chunk.block.text.length > 0
        ) {
          hasReasoningOutput = true;
        }
        if (!hasActionableOutput && chunkHasActionableOutput(chunk)) {
          hasActionableOutput = true;
        }
      }
    } catch {
      // 记账失败无所谓，继续透传
    }

    // 判定与改写：同样整段包住，失败就透传
    let rewrite = false;
    try {
      rewrite = isEmptyStop(chunk, hasActionableOutput);
    } catch {
      rewrite = false;
    }

    // 兜底：DSH 的 BlockAssembler 用 `this._finish = chunk.reason` 记录结束原因，
    // assembled() 再读 `this.finish.kind`。若透传出去的 finish 缺 reason，
    // 就会报 "Cannot read properties of undefined (reading 'kind')"。
    // 所以任何 finish 都必须带 reason —— 缺了就补一个 stop。
    let outChunk = chunk;
    try {
      if (chunk && typeof chunk === 'object' && chunk.type === 'finish'
        && (!chunk.reason || typeof chunk.reason !== 'object')) {
        // DSH 的 BlockAssembler 会执行 `this._finish = chunk.reason`，
        // 后续 assembled() 读 `this.finish.kind`。缺 reason 会直接崩。
        // 但缺 reason 说明上游本身有问题，静默补会把问题藏起来 ——
        // 所以补的同时必须留痕，让人能查到。
        logger?.warn?.(
          '[npie-guard] 收到缺 reason 的 finish 块（上游适配器可能有问题），'
          + '已补成 stop 以避免崩溃',
        );
        outChunk = { ...chunk, reason: { kind: 'stop' } };
      }
    } catch {
      // 补不了就原样
    }

    if (rewrite) {
      // 向调用方申请配额。跨请求持有的计数器在这里判断，
      // 所以重试导致的多次调用能正确累计。
      let allowed = false;
      try {
        allowed = consumeRewrite() !== false;
      } catch {
        allowed = false;
      }
      if (!allowed) {
        try {
          logger?.warn?.(
            '[npie-guard] 本会话改写配额已用尽，本轮不再改写；'
            + '该模型可能总是思考完就停，请检查模型或 provider 配置',
          );
        } catch { /* 日志失败不影响透传 */ }
        rewrite = false;
      }
    }

    if (rewrite) {
      let model = 'unknown';
      try {
        const provider = (options && options.provider) || 'unknown';
        model = (options && options.model) || 'unknown';
        const detail = hasReasoningOutput
          ? '只有 reasoning，没有可见文本或工具调用'
          : '完全空停，没有可见文本或工具调用';
        if (logger && typeof logger.warn === 'function') {
          logger.warn(
            `[npie-guard] ${provider}/${model} ${detail}；改写为 ${EMPTY_RESPONSE_CODE} 触发自动重试`,
          );
        }
      } catch {
        // 日志失败不影响改写
      }
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: `model "${model}" returned a completed response with no visible text or tool calls`,
            code: EMPTY_RESPONSE_CODE,
          },
        },
      };
      continue;
    }

    yield outChunk;
  }
}
