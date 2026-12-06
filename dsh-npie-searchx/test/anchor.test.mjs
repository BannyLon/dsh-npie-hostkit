/**
 * anchor.test.mjs —— 事件 → 精确 DOM 行的 anchorKey 算法护栏。
 *
 * 这个 key 必须与宿主 @deepseek-ai/dsh-client-ui-conversation 的
 * conversationContextKey(kind, id) 完全一致，否则 scrollIntoView 找不到行，
 * 定位就退化成「滚到轮首」——用户看到的还是错位置。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextKey, anchorKeyForEvent } from '../index.js'

test('contextKey：与宿主 conversationContextKey 拼接规则一致', () => {
  assert.equal(contextKey('tool-call', 'abc'), '9:tool-callabc')
  assert.equal(contextKey('input-message', 'm1'), '13:input-messagem1')
  // 反向：长度前缀算错，宿主永远匹配不到。
  assert.notEqual(contextKey('tool-call', 'abc'), '10:tool-callabc')
})

test('anchorKeyForEvent：tool/call 与 tool/result 落到同一个 tool-call 行', () => {
  const call = { type: 'tool/call', seq: 10, data: { callId: 'call-42' } }
  const result = { type: 'tool/result', seq: 12, data: { message: { source: { callId: 'call-42' } } } }
  assert.equal(anchorKeyForEvent(call), '9:tool-callcall-42')
  assert.equal(anchorKeyForEvent(result), '9:tool-callcall-42')
})

test('anchorKeyForEvent：user/message 落到 input-message 行', () => {
  assert.equal(anchorKeyForEvent({ type: 'user/message', data: { id: 'msg-7' } }), '13:input-messagemsg-7')
})

test('anchorKeyForEvent：无法归属的事件返回 null，调用方降级到轮首', () => {
  assert.equal(anchorKeyForEvent({ type: 'turn/start', data: { turn: 1 } }), null)
  assert.equal(anchorKeyForEvent({ type: 'assistant/message', data: { id: 'a1' } }), null)
  assert.equal(anchorKeyForEvent({ type: 'tool/call', data: {} }), null)
  assert.equal(anchorKeyForEvent({ type: 'tool/result', data: { message: {} } }), null)
  assert.equal(anchorKeyForEvent(null), null)
  assert.equal(anchorKeyForEvent({}), null)
})
