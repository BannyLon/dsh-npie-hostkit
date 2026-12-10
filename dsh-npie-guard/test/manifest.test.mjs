/**
 * manifest 护栏 —— 防「升级即拒载」。
 *
 * 依据 docs/plugin-dev-rules.md §4：DSH 内核每次升级会把全部 @deepseek-ai/dsh-*
 * 包统一重编号。写死版本号会让插件在升级后被集体标「异常」。硬性口径：
 *   1. peerDependencies / dependencies 不得出现 @deepseek-ai/dsh-* 条目
 *   2. 判定字段是顶层 engines.dsh；写进 dsh.engines.dsh 宿主不读
 *   3. 不能是精确版本
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

test('peerDependencies 不含内核包', () => {
  const peers = Object.keys(manifest.peerDependencies ?? {});
  const kernel = peers.filter((name) => name.startsWith('@deepseek-ai/dsh'));
  assert.deepEqual(kernel, [], `peer 里出现内核包会导致升级即拒载: ${kernel.join(', ')}`);
});

test('dependencies 不含内核包', () => {
  const deps = Object.keys(manifest.dependencies ?? {});
  const kernel = deps.filter((name) => name.startsWith('@deepseek-ai/dsh'));
  assert.deepEqual(kernel, [], `dependencies 里出现内核包: ${kernel.join(', ')}`);
});

test('engines.dsh 不是精确版本', () => {
  const range = manifest.engines?.dsh;
  if (range === undefined) return; // 不写也算合规（靠「无内核 peer」守闸门）
  assert.equal(typeof range, 'string');
  assert.ok(!/^\d+\.\d+\.\d+/.test(range), `engines.dsh 不能是精确版本: ${range}`);
});

test('声明了 bundle patch 入口', () => {
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
});

test('主入口与 patch 文件真实存在', async () => {
  const { access } = await import('node:fs/promises');
  await access(new URL('../index.js', import.meta.url));
  await access(new URL('../cordis.patch.yml', import.meta.url));
});

test('patch 里的 id 与包名一致', async () => {
  const yaml = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.ok(yaml.includes("id: npie-guard"), 'patch 缺少 id: npie-guard');
  assert.ok(yaml.includes("name: 'dsh-npie-guard'"), 'patch 缺少正确的包名');
});

test('不得导出 Config —— DSH 只接受 Schemastery 原生 schema', async () => {
  // 2026-12-10 实机报错「Cannot read properties of undefined (reading 'kind')」。
  // 根因：dsh-app-boot 的 isNativeConfigSchema() 要求
  //   Symbol.for('schemastery') === true 且 type 为 string、meta 为 object。
  // 导出非 Schemastery 的 Config 会让该 entry 变成 status: 'unsupported'，
  // 后续读 entry.native.kind 直接崩。所以本插件不导出 Config。
  const mod = await import('../index.js');
  assert.equal(mod.Config, undefined, '导出 Config 会让插件在 DSH 里崩，不能导出');
});

// ── 插件页展示三件套：名称 / 图标 / 描述 ────────────────────────────────
// dsh-plugin-manager 的 PluginLocalizedMeta 读 { title, description, icon }：
//   - title / description 来自 locale/<lang>.json 的 meta 段
//   - icon 来自 manifest 或导出的 `<specifier>/icon`
// 三样缺任何一样，插件页就是空白或包名，所以用测试守住。

test('导出了 ./icon 且文件存在', async () => {
  const { access } = await import('node:fs/promises');
  assert.equal(manifest.exports['./icon'], './icon.svg');
  await access(new URL('../icon.svg', import.meta.url));
});

test('图标符合现有插件规范（1000 网格、36px、圆角底）', async () => {
  const { readFile } = await import('node:fs/promises');
  const svg = await readFile(new URL('../icon.svg', import.meta.url), 'utf8');
  assert.match(svg, /viewBox="0 0 1000 1000"/, '应为 1000×1000 网格');
  assert.match(svg, /width="36"/, '宽度应为 36');
  assert.match(svg, /height="36"/, '高度应为 36');
  assert.match(svg, /rx="217\.21"/, '圆角应与其它插件一致');
  assert.match(svg, /#1D1D1D/, '底色应使用 #1D1D1D');
  assert.match(svg, /role="img"/, '应有 role="img"');
  assert.match(svg, /aria-label="/, '应有 aria-label');
});

test('导出了 locale 通配并含中英两份', async () => {
  const { access } = await import('node:fs/promises');
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');
  await access(new URL('../locale/zh.json', import.meta.url));
  await access(new URL('../locale/en.json', import.meta.url));
});

test('两份 locale 都含非空 title 与 description', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const lang of ['zh', 'en']) {
    const raw = await readFile(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8');
    const json = JSON.parse(raw);
    assert.ok(json.meta, `${lang}.json 缺 meta 段`);
    assert.equal(typeof json.meta.title, 'string');
    assert.ok(json.meta.title.trim().length > 0, `${lang} title 不能为空`);
    assert.equal(typeof json.meta.description, 'string');
    assert.ok(json.meta.description.trim().length > 0, `${lang} description 不能为空`);
  }
});

test('两份 locale 的 title 不相同（确实做了本地化）', async () => {
  const { readFile } = await import('node:fs/promises');
  const zh = JSON.parse(await readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'));
  const en = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'));
  assert.notEqual(zh.meta.title, en.meta.title);
});

test('files 白名单覆盖 icon 与 locale', () => {
  const files = manifest.files;
  assert.ok(files.includes('icon.svg'), 'files 要含 icon.svg，否则打包会丢图标');
  assert.ok(files.includes('locale/*.json'), 'files 要含 locale/*.json');
});

test('apply 不声明配置参数（本插件无可配置项）', async () => {
  // 曾自造过 config.enabled，属于重复造轮子：DSH 原生支持
  //   - id: npie-guard
  //     disabled: true
  // 用测试守住「不再引入第二套开关」，避免出现两份真源。
  const mod = await import('../index.js');
  assert.equal(mod.apply.length, 1, 'apply(ctx) 应只有一个参数');
});

test('inject 为空数组（不直读任何业务服务）', async () => {
  const mod = await import('../index.js');
  assert.deepEqual(mod.inject, []);
});
