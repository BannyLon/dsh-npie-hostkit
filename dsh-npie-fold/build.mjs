/**
 * build.mjs — 把 `src/client.js` 套上宿主 Web 加载器要的外壳，生成 `client.js`。
 *
 * 为什么不用 esbuild：宿主离线可复现，浏览器半区是**单文件、零依赖**，引入打包器
 * 只为拼一个文件，代价是多一份 node_modules 与一个版本漂移源。
 *
 * 产物头部带 `source-sha1`：测试据此判断 client.js 是不是旧源码生成的
 * （不重建就跑测试 ⇒ 断言在给上一版代码发合格证）。
 *
 * 用法：
 *   node build.mjs            # 生成 client.js
 *   node build.mjs --check    # 只比对，不写（CI / 安装前用）
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PKG = 'dsh-npie-fold'
const SRC = join(ROOT, 'src', 'client.js')
const OUT = join(ROOT, 'client.js')
const CHECK = process.argv.includes('--check')

/** 剥掉模块语法，让源码能直接进函数作用域。 */
function inlineModule(source) {
  return source
    .replace(/^import\s[^\n]*?from\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '')
    .replace(/^export\s+(const|let|var|function|class|async function)\s/gm, '$1 ')
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, '')
    .trim()
}

/**
 * 收集顶层导出名。
 *
 * 剥掉 `export` 之后这些声明只剩普通变量，宿主 `factory()` 的返回值会是空对象 ——
 * 插件看起来"加载成功"却什么都不做。所以必须显式挂回 `exports`。
 * @param source - 一个 ESM 源文件的内容。
 * @returns 顶层导出的标识符列表。
 */
function exportedNames(source) {
  const names = []
  const re = /^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm
  let match
  while ((match = re.exec(source)) !== null) names.push(match[1])
  return names
}

const source = readFileSync(SRC, 'utf8')
const hash = createHash('sha1').update(source).digest('hex')
const names = exportedNames(source)
if (names.length === 0) {
  console.error('[build] src/client.js 没有任何顶层导出，宿主拿到的会是空插件')
  process.exit(1)
}
const exportLine = `    Object.assign(exports, { ${names.join(', ')} });`

const output = `/**
 * ${PKG} — 浏览器半区（由 build.mjs 生成，不要手改）。
 * source-sha1: ${hash}
 *
 * 改行为请改 src/client.js，然后 node build.mjs。
 */
window.__ModuleLoader__.load({
  id: "${PKG}",
  // ★ 形参 \`require\` 必须收：dsh 0.3.0 起宿主不再把 React 挂到全局
  // （rc.1 实测 \`window.React\` = undefined，页面只剩 \`__ModuleLoader__\`），
  // 模块工厂的 \`require('react')\` 才是宿主预映射的那一份 React。旧外壳写成
  // \`factory: () =>\`，源里再读全局 React ⇒ 粘贴转文件整块静默失效。
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

${inlineModule(source)}

${exportLine}

    return module.exports;
  }
});
`

if (CHECK) {
  let current = ''
  try { current = readFileSync(OUT, 'utf8') } catch (_) { current = '' }
  // 比整份产物而不是比哈希：手改产物、改完源码忘了构建，两种都要红。
  const normalize = (text) => text.replace(/source-sha1: [0-9a-f]{40}/, 'source-sha1: <hash>')
  if (normalize(current) !== normalize(output)) {
    console.error('[build] client.js 与 src/client.js 不一致，请运行 node build.mjs')
    process.exit(1)
  }
  console.log('[build] client.js 与源码一致')
} else {
  writeFileSync(OUT, output)
  console.log(`[build] client.js written (source-sha1 ${hash})`)
}
