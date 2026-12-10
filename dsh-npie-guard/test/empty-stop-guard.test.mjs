import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EMPTY_RESPONSE_CODE,
  chunkHasActionableOutput,
  guardEmptyStopStream,
  isEmptyStop,
} from '../empty-stop-guard.js';

async function* from(chunks) {
  for (const chunk of chunks) yield chunk;
}

async function collect(iterable) {
  const out = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

test('可见文本算有产出', () => {
  assert.equal(chunkHasActionableOutput({ type: 'text-delta', text: 'hi' }), true);
});

test('空白文本算有产出（与 DSH 的 content.length 口径对齐）', () => {
  // DSH 的 mapStopReason 判 message.content.length === 0；
  // 纯空白文本的 content 长度是 1，不算空。本插件跟随同一口径，
  // 否则会误改「模型有意只回空白」的回合。
  assert.equal(chunkHasActionableOutput({ type: 'text-delta', text: '   \n\t ' }), true);
  assert.equal(chunkHasActionableOutput({ type: 'text-delta', text: '' }), false);
});

test('工具调用算有产出', () => {
  assert.equal(chunkHasActionableOutput({ type: 'tool-call-delta', name: 'bash' }), true);
});

test('reasoning 块不算有产出', () => {
  assert.equal(chunkHasActionableOutput({ type: 'block-end', block: { type: 'reasoning', text: '想了很久' } }), false);
});

test('非 reasoning 的 block-start 算有产出', () => {
  assert.equal(chunkHasActionableOutput({ type: 'block-start', blockType: 'image' }), true);
  assert.equal(chunkHasActionableOutput({ type: 'block-start', blockType: 'reasoning' }), false);
});

test('空对象与非法输入不算有产出', () => {
  for (const bad of [null, undefined, 42, 'str', {}]) {
    assert.equal(chunkHasActionableOutput(bad), false);
  }
});

test('reasoning-only 的 stop 被改写成可重试错误', async () => {
  const out = await collect(guardEmptyStopStream(
    from([
      { type: 'reasoning-delta', text: '我在想…' },
      { type: 'block-end', block: { type: 'reasoning', text: '我在想…' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    { provider: 'p', model: 'm' },
  ));
  const finish = out.at(-1);
  assert.equal(finish.type, 'finish');
  assert.equal(finish.reason.kind, 'error');
  assert.equal(finish.reason.failure.code, EMPTY_RESPONSE_CODE);
});

test('完全空停也被改写', async () => {
  const out = await collect(guardEmptyStopStream(
    from([{ type: 'finish', reason: { kind: 'stop' } }]),
    {},
  ));
  assert.equal(out.at(-1).reason.kind, 'error');
  assert.equal(out.at(-1).reason.failure.code, EMPTY_RESPONSE_CODE);
});

test('有可见文本的正常结束不被改写', async () => {
  const out = await collect(guardEmptyStopStream(
    from([
      { type: 'text-delta', text: '答案' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    {},
  ));
  assert.equal(out.at(-1).reason.kind, 'stop');
});

test('有工具调用的结束不被改写', async () => {
  const out = await collect(guardEmptyStopStream(
    from([
      { type: 'tool-call-delta', name: 'read' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    {},
  ));
  assert.equal(out.at(-1).reason.kind, 'stop');
});

test('非 stop 的结束原因一律不动（如 length / tool-calls）', async () => {
  for (const kind of ['length', 'tool-calls', 'content-filter']) {
    const out = await collect(guardEmptyStopStream(
      from([{ type: 'finish', reason: { kind } }]),
      {},
    ));
    assert.equal(out.at(-1).reason.kind, kind);
  }
});

test('错误结束原样透传，不被二次改写', async () => {
  const original = { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } };
  const out = await collect(guardEmptyStopStream(from([original]), {}));
  assert.deepEqual(out.at(-1), original);
});

test('中间块全部原样透传，不丢不增', async () => {
  const chunks = [
    { type: 'reasoning-delta', text: 'a' },
    { type: 'text-delta', text: 'b' },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collect(guardEmptyStopStream(from(chunks), {}));
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], chunks[0]);
  assert.deepEqual(out[1], chunks[1]);
});

// ── 回归：守卫绝不能因为畸形输入让整轮失败 ─────────────────────────────
// 2026-12-10 实机报错「Cannot read properties of undefined (reading 'kind')」，
// 下面这批用例专门守住这类畸形 chunk 不得抛出。

async function runSafe(chunks, options = {}, logger) {
  return collect(guardEmptyStopStream(from(chunks), options, logger));
}

test('回归：reason 缺失的 finish 不抛，且被补成 stop', async () => {
  const out = await runSafe([{ type: 'finish' }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].reason.kind, 'stop');
});

test('回归：reason 为 null 的 finish 不抛', async () => {
  const out = await runSafe([{ type: 'finish', reason: null }]);
  assert.equal(out.length, 1);
});

test('回归：reason 不是对象时不抛', async () => {
  for (const reason of ['stop', 42, [], true]) {
    const out = await runSafe([{ type: 'finish', reason }]);
    assert.equal(out.length, 1);
  }
});

test('回归：chunk 为 null / 字符串 / 数字都不抛且原样透传', async () => {
  for (const bad of [null, undefined, 'x', 42, true]) {
    const out = await runSafe([bad]);
    assert.equal(out.length, 1);
    assert.equal(out[0], bad);
  }
});

test('回归：block-end 缺 block 时不抛', async () => {
  const out = await runSafe([{ type: 'block-end' }, { type: 'finish', reason: { kind: 'stop' } }]);
  assert.equal(out.length, 2);
  assert.equal(out[1].reason.kind, 'error');
});

test('回归：block-end 的 block 为 null 时不抛', async () => {
  const out = await runSafe([{ type: 'block-end', block: null }]);
  assert.equal(out.length, 1);
});

test('回归：block-start 缺 blockType 时不抛', async () => {
  const out = await runSafe([{ type: 'block-start' }]);
  assert.equal(out.length, 1);
});

test('回归：options 为 undefined / null 时不抛', async () => {
  for (const opts of [undefined, null]) {
    const out = await runSafe([{ type: 'finish', reason: { kind: 'stop' } }], opts);
    assert.equal(out.at(-1).reason.kind, 'error');
  }
});

test('回归：logger 为 undefined 或 warn 抛错时不影响改写', async () => {
  for (const logger of [undefined, null, {}, { warn: () => { throw new Error('boom'); } }]) {
    const out = await runSafe([{ type: 'finish', reason: { kind: 'stop' } }], {}, logger);
    assert.equal(out.at(-1).reason.kind, 'error');
  }
});

test('回归：source 迭代中途抛错时原样向上传播（不吞真实错误）', async () => {
  async function* boom() {
    yield { type: 'text-delta', text: 'a' };
    throw new Error('provider died');
  }
  await assert.rejects(
    async () => { for await (const _ of guardEmptyStopStream(boom(), {}, undefined)) { /* drain */ } },
    /provider died/,
  );
});

test('isEmptyStop 对各类畸形输入返回 false 而不抛', () => {
  for (const bad of [null, undefined, 0, '', 'x', {}, { type: 'finish' }, { type: 'finish', reason: null }]) {
    assert.equal(isEmptyStop(bad, false), false);
  }
  assert.equal(isEmptyStop({ type: 'finish', reason: { kind: 'stop' } }, true), false);
  assert.equal(isEmptyStop({ type: 'finish', reason: { kind: 'stop' } }, false), true);
});

// ── 回归：finish 必须始终带 reason ─────────────────────────────────────
// 2026-12-10 实机报错「Cannot read properties of undefined (reading 'kind')」。
// 根因链：dsh-llm 的 BlockAssembler 执行 `this._finish = chunk.reason`，
// assembled() 再读 `this.finish.kind`。若透传出去的 finish 缺 reason，
// 就是 undefined.kind → 整轮失败。

test('回归：缺 reason 的 finish 被补成 stop，不再透出 undefined', async () => {
  const out = await runSafe([{ type: 'finish' }]);
  assert.equal(out.length, 1);
  assert.ok(out[0].reason, 'finish 必须带 reason');
  assert.equal(out[0].reason.kind, 'stop');
});

test('回归：reason 为 null 的 finish 被补成 stop', async () => {
  const out = await runSafe([{ type: 'finish', reason: null }]);
  assert.ok(out[0].reason);
  assert.equal(out[0].reason.kind, 'stop');
});

test('回归：reason 非对象的 finish 被补成 stop', async () => {
  // 注意 [] 的 typeof 也是 'object'，不会被补；但它也没有 kind，
  // 所以只对「明显非对象」的值断言补齐行为。
  for (const reason of ['stop', 42, true]) {
    const out = await runSafe([{ type: 'finish', reason }]);
    assert.ok(out[0].reason, `reason=${JSON.stringify(reason)} 时应补上`);
    assert.equal(out[0].reason.kind, 'stop');
  }
});

test('回归：reason 为空数组时不抛（不补，但下游读 kind 得 undefined）', async () => {
  // 这是已知边界：typeof [] === 'object'，本插件无法区分。
  // 真实 provider 不会发这种形状；记录在此以免误以为覆盖了。
  const out = await runSafe([{ type: 'finish', reason: [] }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].reason.kind, undefined);
});

test('回归：所有透出的 finish 都带 reason（全场景扫描）', async () => {
  const streams = [
    [{ type: 'finish' }],
    [{ type: 'finish', reason: { kind: 'stop' } }],
    [{ type: 'text-delta', text: 'hi' }, { type: 'finish', reason: { kind: 'stop' } }],
    [{ type: 'finish', reason: { kind: 'length' } }],
    [{ type: 'finish', reason: { kind: 'error', failure: { code: 'X' } } }],
    [{ type: 'reasoning-delta', text: 'x' }, { type: 'finish', reason: { kind: 'stop' } }],
  ];
  for (const chunks of streams) {
    const out = await runSafe(chunks);
    const finishes = out.filter((c) => c && c.type === 'finish');
    assert.ok(finishes.length >= 1, '每个流都应有 finish');
    for (const f of finishes) {
      assert.ok(f.reason !== undefined && f.reason !== null, `finish 缺 reason: ${JSON.stringify(f)}`);
    }
  }
});

test('回归：保留原 finish 的其它字段（如 replayState）', async () => {
  const out = await runSafe([{ type: 'finish', replayState: { blocks: [] } }]);
  assert.deepEqual(out[0].replayState, { blocks: [] });
  assert.equal(out[0].reason.kind, 'stop');
});

// ── 改写上限：防 always mode 无限重试 ──────────────────────────────────
// DSH 的 llm-retry 在 always mode 下没有重试上限（dsh-llm-retry:164
// 直接 settleDownstream，不查 maxRetries）。遇到总是思考完就停的模型，
// 不加闸门会无限重试、持续计费。

test('默认单轮最多改写 1 次', async () => {
  const out = await runSafe([{ type: 'finish', reason: { kind: 'stop' } }]);
  assert.equal(out.at(-1).reason.failure.code, 'EMPTY_RESPONSE');
});

test('maxRewrites=0 时完全不改写', async () => {
  const out = await collect(guardEmptyStopStream(
    from([{ type: 'finish', reason: { kind: 'stop' } }]), {}, undefined, { maxRewrites: 0 },
  ));
  assert.equal(out.at(-1).reason.kind, 'stop');
});

test('达到上限后原样透传并告警', async () => {
  const warns = [];
  const logger = { warn: (m) => warns.push(m) };
  // 一个流里塞两个空停 finish（模拟被反复改写的情形）
  const out = await collect(guardEmptyStopStream(
    from([
      { type: 'finish', reason: { kind: 'stop' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]), {}, logger, { maxRewrites: 1 },
  ));
  const finishes = out.filter((c) => c.type === 'finish');
  // 第一个被改写，第二个原样
  assert.equal(finishes[0].reason.failure.code, 'EMPTY_RESPONSE');
  assert.equal(finishes[1].reason.kind, 'stop');
  assert.ok(warns.some((w) => w.includes('上限')), '达上限时应告警');
});

test('缺 reason 补齐时会告警（不静默掩盖上游问题）', async () => {
  const warns = [];
  await collect(guardEmptyStopStream(
    from([{ type: 'finish' }]), {}, { warn: (m) => warns.push(m) },
  ));
  assert.ok(warns.some((w) => w.includes('缺 reason')), '补 reason 时必须留痕');
});
