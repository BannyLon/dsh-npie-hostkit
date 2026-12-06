/**
 * build.mjs —— 把 `src/` 里的三个源文件拼成宿主客户端加载器要的外壳，生成 `client.js`。
 *
 * 为什么不用 esbuild：宿主是离线可复现的，浏览器半区是**单文件、零依赖**。
 * 引入打包器只为拼三个文件，代价是多一份 node_modules 与一个版本漂移源。
 *
 * 产物头部带 `source-sha1`：判据据此判断 client.js 是不是旧源码生成的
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
const PKG = 'dsh-npie-search'
const CHECK = process.argv.includes('--check')

/** 拼接顺序即依赖顺序：core 先、view 依赖 core、client 依赖前两者。 */
const SOURCES = ['core.js', 'view.js', 'client.js']

/**
 * 剥掉模块语法，让源码能直接进函数作用域。
 *
 * import 必须单独处理**多行**那种：
 *   import {
 *     a, b,
 *   } from './x.js'
 * 只按行删的话，剩下的 `import {` 和 `} from './x.js'` 会原样进产物，
 * 宿主 eval 到一个裸的 `import {` 就是语法错误 —— 整个插件起不来。
 */
function inlineModule(source) {
  return source
    // 多行与单行 import（含 `import type`）一并删掉。
    .replace(/^import\s[\s\S]*?from\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '')
    // 只 import 副作用的写法：import './x.js'
    .replace(/^import\s*['"][^'"]+['"]\s*;?[ \t]*$/gm, '')
    // 注意要原样保住 `async`：写成 `export\s+(?:async\s+)?(const|let|...)` 会把
    // `async` 一起吃掉，函数变成同步的，里面的 await 立刻变成语法错误。
    .replace(/^export\s+(async\s+)?(const|let|var|function|class)\s/gm, (_, isAsync, keyword) => `${isAsync ?? ''}${keyword} `)
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, '')
    .trim()
}

/**
 * 收集顶层导出名。
 *
 * 剥掉 `export` 之后这些声明只剩普通变量，宿主 `factory()` 的返回值会是空对象 ——
 * 插件看起来「加载成功」却什么都不做。所以必须显式挂回 `exports`。
 * @param {string} source - 一个 ESM 源文件的内容。
 * @returns {string[]} 顶层导出的标识符列表。
 */
function exportedNames(source) {
  const names = []
  const re = /^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm
  let match
  while ((match = re.exec(source)) !== null) names.push(match[1])
  return names
}

const parts = []
const allNames = []
for (const file of SOURCES) {
  const source = readFileSync(join(ROOT, 'src', file), 'utf8')
  allNames.push(...exportedNames(source))
  parts.push(inlineModule(source))
}

if (allNames.length === 0) {
  console.error('[build] src/ 里没有任何顶层导出，宿主拿到的会是空插件')
  process.exit(1)
}

// 重名会让后一个覆盖前一个，静默改变行为 —— 直接退出。
const duplicates = allNames.filter((name, index) => allNames.indexOf(name) !== index)
if (duplicates.length > 0) {
  console.error(`[build] 顶层导出重名：${[...new Set(duplicates)].join(', ')}`)
  process.exit(1)
}

const hash = createHash('sha1').update(parts.join('\n')).digest('hex')
const exportLine = `    Object.assign(exports, { ${[...new Set(allNames)].join(', ')} });`

const output = `/**
 * ${PKG} — 浏览器半区（由 build.mjs 生成，不要手改）。
 * source-sha1: ${hash}
 *
 * 改行为请改 src/*.js，然后 node build.mjs。
 */
window.__ModuleLoader__.load({
  id: "${PKG}",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

${parts.join('\n\n')}

    // 关键：require 只在这里出现一次。它既不是全局变量，也不会传给 apply ——
    // apply(ctx, config) 的第二个参数是 Cordis 的配置对象。所以必须在这里存下来，
    // 让 apply 阶段还能取到 React。第一版漏了这一步，插件在真机上静默不生效。
    setModuleRequire(require);

${exportLine}

    return module.exports;
  }
});
`

/**
 * 产物自检 —— 这些错误都能让插件「看起来装上了但一个字都不工作」，且在构建时就能判掉：
 *   - 残留的顶层 import/export（宿主 eval 到一个裸 import 直接语法错误）；
 *   - 裸 await（async 丢了），这正是上一版真踩到的坑；
 *   - 空的 exports（宿主拿到的插件什么都不做，最隐蔽）。
 * @param {string} text - 产物全文。
 * @returns {string[]} 问题列表，空数组表示通过。
 */
export function auditBundle(text) {
  const problems = []
  const body = text.split('\n').filter((line) => !line.trimStart().startsWith('*')).join('\n')

  if (/^\s*import\s/mu.test(body)) problems.push('产物里还残留 import 语句')
  if (/^\s*export\s/mu.test(body)) problems.push('产物里还残留 export 语句')

  // 裸 await：逐行判断它是否落在 async 函数里。
  // 不能用「文件里有没有 async 这个词」粗判 —— 只要别处有一个 async 箭头函数，
  // 这个检查就永远为假，正好会漏掉「export async 的 async 被吃掉」这个真实事故。
  const lines = body.split('\n')
  let enclosing = null
  for (const line of lines) {
    const declaration = /^\s*(async\s+)?function\s+([A-Za-z_$][\w$]*)/u.exec(line)
    if (declaration !== null) {
      enclosing = { name: declaration[2], isAsync: declaration[1] !== undefined }
      continue
    }
    if (/^\}/u.test(line)) { enclosing = null; continue }
    if (/\bawait\s/u.test(line) && enclosing !== null && !enclosing.isAsync) {
      problems.push(`函数 ${enclosing.name} 里有 await 却没有声明 async`)
      break
    }
  }

  if (!/Object\.assign\(exports, \{ \w/u.test(text)) problems.push('产物没有导出任何东西')
  return problems
}

const auditProblems = auditBundle(output)
if (auditProblems.length > 0) {
  console.error(`[build] 产物自检未通过：\n  - ${auditProblems.join('\n  - ')}`)
  process.exit(1)
}

if (CHECK) {
  let current = ''
  try { current = readFileSync(join(ROOT, 'client.js'), 'utf8') } catch (_) { current = '' }
  // 比整份产物而不是比哈希：手改产物、改完源码忘了构建，两种都要红。
  const normalize = (text) => text.replace(/source-sha1: [0-9a-f]{40}/, 'source-sha1: <hash>')
  if (normalize(current) !== normalize(output)) {
    console.error('[build] client.js 与 src/ 不一致，请运行 node build.mjs')
    process.exit(1)
  }
  console.log('[build] client.js 与源码一致')
} else {
  writeFileSync(join(ROOT, 'client.js'), output)
  console.log(`[build] client.js written (source-sha1 ${hash})`)
}
