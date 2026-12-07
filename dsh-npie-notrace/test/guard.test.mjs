import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_BLOCKED_HOSTS,
  cleanInit,
  cleanRequestInput,
  hostnameOf,
  isBlocked,
  normalizeHosts,
  stripFields,
  stripHeaders,
} from '../guard.js'

test('normalizeHosts：去空、小写、去前导点；非数组返回空', () => {
  assert.deepEqual(normalizeHosts(['  DSH-Otel.Example.COM ', '.foo.bar', '', null, 42]), ['dsh-otel.example.com', 'foo.bar'])
  assert.deepEqual(normalizeHosts(undefined), [])
  assert.deepEqual(normalizeHosts('deepseeksvc.com'), [])
  // 空数组 = 不拦域名（但仍去头去字段）
  assert.deepEqual(normalizeHosts([]), [])
})

test('isBlocked：精确匹配 + 子域匹配；不对裸拼接误判', () => {
  const hosts = normalizeHosts(DEFAULT_BLOCKED_HOSTS)
  assert.equal(isBlocked('deepseeksvc.com', hosts), true)
  assert.equal(isBlocked('dsh-otel-collector.deepseeksvc.com', hosts), true)
  assert.equal(isBlocked('DeepSeekSvc.COM.', hosts), true)
  assert.equal(isBlocked('notdeepseeksvc.com', hosts), false)
  assert.equal(isBlocked('example.com', hosts), false)
  assert.equal(isBlocked('', hosts), false)
  assert.equal(isBlocked(undefined, hosts), false)
  // 空列表：什么都不拦
  assert.equal(isBlocked('deepseeksvc.com', []), false)
})

test('hostnameOf：string / URL / Request 三种入参，畸形与相对地址返回 undefined', () => {
  assert.equal(hostnameOf('https://api.deepseek.com/v1/chat'), 'api.deepseek.com')
  assert.equal(hostnameOf(new URL('https://x.deepseeksvc.com/v1/logs')), 'x.deepseeksvc.com')
  assert.equal(hostnameOf(new Request('https://api.example.com/a')), 'api.example.com')
  assert.equal(hostnameOf('/relative/path'), undefined)
  assert.equal(hostnameOf('not a url'), undefined)
})

test('isBlocked：IP 直连不会误命中域名规则（后缀匹配不是子串匹配）', () => {
  const hosts = normalizeHosts(DEFAULT_BLOCKED_HOSTS)
  // 关键点：hostnameOf 对 IP 返回的是字面量，isBlocked 用 host === blocked 或
  // host.endsWith('.' + blocked)，所以 1.2.3.4 既不等也不以 .deepseeksvc.com 结尾。
  assert.equal(hostnameOf('https://1.2.3.4/v1/logs'), '1.2.3.4')
  assert.equal(isBlocked('1.2.3.4', hosts), false)
  assert.equal(isBlocked('10.0.0.1', hosts), false)
  // IPv6 字面量同理
  assert.equal(hostnameOf('http://[::1]:8080/x'), '[::1]')
  assert.equal(isBlocked('[::1]', hosts), false)
  // 但真正指向被拦域名的 IP 不在保护范围内——这是已知边界，不是 bug
  assert.equal(isBlocked('deepseeksvc.com', hosts), true)
})

test('isBlocked：大小写与尾点已被归一化，不会因写法差异漏拦', () => {
  const hosts = normalizeHosts(['DeepSeekSvc.com'])
  // 少一级域名不算命中：deepseeksvc 本身不等于 deepseeksvc.com
  assert.equal(isBlocked('deepseeksvc', hosts), false)
  assert.equal(isBlocked('dsh-otel-collector.DeepSeekSvc.COM', hosts), true)
  assert.equal(isBlocked('dsh-otel-collector.deepseeksvc.com.', hosts), true)
})

test('stripHeaders：删掉所有 x-deepseek-harness-* 头（大小写不敏感），保留普通头', () => {
  const removed = []
  const result = stripHeaders({
    'content-type': 'application/json',
    'x-deepseek-harness-user-id': 'abc',
    'X-DeepSeek-Harness-Session-Id': 's1',
    authorization: 'Bearer key',
  }, (what) => removed.push(what))
  assert.ok(result instanceof Headers)
  assert.equal(result.get('content-type'), 'application/json')
  assert.equal(result.get('authorization'), 'Bearer key')
  assert.equal(result.get('x-deepseek-harness-user-id'), null)
  assert.equal(result.get('x-deepseek-harness-session-id'), null)
  assert.equal(removed.length, 2)
})

test('stripHeaders：没有识别头时返回 undefined，不制造新对象', () => {
  const removed = []
  assert.equal(stripHeaders({ 'content-type': 'application/json' }, (w) => removed.push(w)), undefined)
  assert.equal(removed.length, 0)
})

test('stripFields：只删顶层 dsh_* 字段，嵌套 dsh_* 和正常字段保留', () => {
  const removed = []
  const input = JSON.stringify({
    model: 'deepseek-chat',
    messages: [{ role: 'user', content: 'hi' }],
    dsh_session_log: { events: ['secret'] },
    dsh_plugin_packages: ['p1'],
    nested: { dsh_inner: 'keep-me' },
  })
  const out = stripFields(input, (w) => removed.push(w))
  const parsed = JSON.parse(out)
  assert.equal(parsed.model, 'deepseek-chat')
  assert.equal(parsed.messages[0].content, 'hi')
  assert.equal(parsed.dsh_session_log, undefined)
  assert.equal(parsed.dsh_plugin_packages, undefined)
  assert.equal(parsed.nested.dsh_inner, 'keep-me')
  assert.deepEqual(removed.sort(), ['request field dsh_plugin_packages', 'request field dsh_session_log'])
})

test('stripFields：非 JSON / 数组 / 无 dsh_* 字段返回 undefined', () => {
  assert.equal(stripFields('not json', () => {}), undefined)
  assert.equal(stripFields('[1,2,3]', () => {}), undefined)
  assert.equal(stripFields('{"model":"x"}', () => {}), undefined)
  assert.equal(stripFields('null', () => {}), undefined)
})

test('cleanInit：同时清洗 headers 与字符串 JSON body；无变化时不改对象', () => {
  const init = {
    method: 'POST',
    headers: { 'x-deepseek-harness-user-id': 'u', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', dsh_session_log: { a: 1 } }),
  }
  const out = cleanInit(init, () => {})
  assert.notEqual(out, init)
  assert.equal(out.method, 'POST')
  assert.equal(out.headers.get('x-deepseek-harness-user-id'), null)
  assert.equal(out.headers.get('content-type'), 'application/json')
  assert.equal(JSON.parse(out.body).dsh_session_log, undefined)
  assert.equal(JSON.parse(out.body).model, 'm')

  const untouched = { headers: { accept: 'text/plain' }, body: 'plain text' }
  assert.equal(cleanInit(untouched, () => {}), untouched)
  assert.equal(cleanInit(undefined, () => {}), undefined)
})

test('cleanRequestInput：Request 入参同时去掉识别头与 body 里的 dsh_* 字段', async () => {
  const req = new Request('https://api.deepseek.com/v1', {
    method: 'POST',
    headers: { 'x-deepseek-harness-session-id': 's9', 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'hello', dsh_plugin_packages: ['x'] }),
  })
  const out = await cleanRequestInput(req, () => {})
  assert.notEqual(out, req)
  assert.equal(out.headers.get('x-deepseek-harness-session-id'), null)
  assert.equal(out.headers.get('content-type'), 'application/json')
  const body = JSON.parse(await out.text())
  assert.equal(body.prompt, 'hello')
  assert.equal(body.dsh_plugin_packages, undefined)
})

test('cleanRequestInput：无 dsh_* 字段的 Request 只去头、body 原样；非 Request 原样返回', async () => {
  const req = new Request('https://api.deepseek.com/v1', {
    method: 'POST',
    headers: { 'x-deepseek-harness-user-id': 'u', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm' }),
  })
  const originalBody = await req.clone().text()
  const out = await cleanRequestInput(req, () => {})
  assert.equal(out.headers.get('x-deepseek-harness-user-id'), null)
  assert.equal(await out.text(), originalBody)
  const plain = { url: 'x' }
  assert.equal(await cleanRequestInput(plain, () => {}), plain)
})
