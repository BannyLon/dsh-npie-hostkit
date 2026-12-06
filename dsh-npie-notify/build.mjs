/**
 * build.mjs — 把 `notify-core.js` + `wire.js` + `adapter.js` 内联进浏览器半区的 `client.js`。
 *
 * 为什么要有这一步：决策逻辑必须**只有一份**。让浏览器那边另抄一遍，
 * 两边迟早漂移（本项目有实测教训：同一判据在两处各写一遍 ⇒ 两个数字对不上）。
 * 这里做的就是把 ESM 的 `import`/`export` 剥掉、按顺序拼进同一个作用域，
 * 再套上 Web 加载器要的 `window.__ModuleLoader__.load({ id, factory })` 外壳。
 *
 * 适配层从 `adapter.js` **读文件**，不再写成模板字符串：模板串里只要出现一个反引号
 * （比如注释里给 `apply` 加个反引号），字符串就提前闭合，产物变成一段语法合法的
 * 减法链 —— 构建能过、用例全绿、App 起不来。
 *
 * 零依赖：不装 esbuild，也不借用别的包的 node_modules。
 *
 * 产物头部写一行 `source-sha1`，测试据此判断 client.js 是不是拿旧源码生成的
 * （不重建就跑测试 ⇒ 断言在给上一版代码发合格证）。
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PKG = 'dsh-npie-notify'
const MODULES = ['notify-core.js', 'wire.js']
const ADAPTER_FILE = 'adapter.js'

/**
 * 剥掉模块语法，让文件内容能直接拼进同一个函数作用域。
 * @param source - 一个 ESM 源文件的内容。
 * @returns 去掉 `import` 行与 `export` 关键字的等价代码。
 */
function inlineModule(source) {
  return source
    .replace(/^import\s[^\n]*?from\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '')
    .replace(/^export\s+(const|let|var|function|class)\s/gm, '$1 ')
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, '')
    .trim()
}

/** 缩进两格，空行保持为空。 */
function indent(text) {
  return text
    .split('\n')
    .map((line) => (line === '' ? '' : `  ${line}`))
    .join('\n')
}

/** 参与 `source-sha1` 的全部输入（含适配层：它变了产物也变了）。 */
const INPUTS = [...MODULES, ADAPTER_FILE]
const sources = INPUTS.map((name) => ({ name, text: readFileSync(join(ROOT, name), 'utf8') }))
const hash = createHash('sha1').update(sources.map((file) => file.text).join('\n')).digest('hex')

const body = sources
  .map((file) => `  // ── ${file.name} ──\n${indent(inlineModule(file.text))}`)
  .join('\n\n')

const output = `/**
 * ${PKG} — 浏览器半区（由 build.mjs 生成，不要手改）。
 * source-sha1: ${hash}
 *
 * 改逻辑请改 notify-core.js / wire.js / adapter.js，然后 node build.mjs。
 */
window.__ModuleLoader__.load({
  id: "${PKG}",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

${body}

    return module.exports;
  }
});
`

writeFileSync(join(ROOT, 'client.js'), output)
console.log(`[build] client.js written (source-sha1 ${hash})`)
