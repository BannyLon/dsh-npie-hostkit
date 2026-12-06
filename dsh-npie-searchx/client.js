window.__ModuleLoader__.load({
  id: "dsh-npie-searchx",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
/**
 * dsh-npie-searchx —— 浏览器侧：挂载 Remote 并暴露三个检索方法给主面板。
 * 照抄已实测通过的 dsh-npie-rprobe + dsh-plugin-starter 范式。
 */

const PKG = 'dsh-npie-searchx'
const inject = ['slots']
const NS = 'npieSearchX'

function strictCodec(typeSymbol, parse) {
  return { mode: 'strict', typeSymbol, create: () => ({ parse }) }
}
const pass = (v) => v

const REQ_SEARCH = strictCodec(`${PKG}#${NS}/searchSessions:req`, pass)
const RES_SEARCH = strictCodec(`${PKG}#${NS}/searchSessions:res`, pass)
const REQ_EVENTS = strictCodec(`${PKG}#${NS}/searchEvents:req`, pass)
const RES_EVENTS = strictCodec(`${PKG}#${NS}/searchEvents:res`, pass)
const REQ_READ = strictCodec(`${PKG}#${NS}/readEvent:req`, pass)
const RES_READ = strictCodec(`${PKG}#${NS}/readEvent:res`, pass)

/** 给主面板用的全局句柄。 */
const API = {
  ready: false,
  error: null,
  searchSessions: async () => ({ items: [], hasMore: false, count: 0 }),
  searchEvents: async () => ({ items: [], count: 0 }),
  readEvent: async () => null,
}
globalThis.__npieSearchX = API

const CONTRIBUTION = {
  package: PKG,
  descriptors: [
    { id: `${PKG}#${NS}/searchSessions`, service: NS, namespace: NS, method: 'searchSessions',
      invocation: { kind: 'direct' }, parameters: [{ name: 'request', wire: 'request', source: 'json', codec: REQ_SEARCH }], result: RES_SEARCH },
    { id: `${PKG}#${NS}/searchEvents`, service: NS, namespace: NS, method: 'searchEvents',
      invocation: { kind: 'direct' }, parameters: [{ name: 'request', wire: 'request', source: 'json', codec: REQ_EVENTS }], result: RES_EVENTS },
    { id: `${PKG}#${NS}/readEvent`, service: NS, namespace: NS, method: 'readEvent',
      invocation: { kind: 'direct' }, parameters: [{ name: 'request', wire: 'request', source: 'json', codec: REQ_READ }], result: RES_READ },
  ],
}

/** 调 remote 的辅助：remote 返回 {ok,value} 信封。 */
function call(face, method, request) {
  return Promise.resolve(face[method](request)).then((r) => {
    if (r && typeof r === 'object' && 'ok' in r) {
      if (r.ok) return r.value
      throw new Error(r.error?.message ?? `${method} failed`)
    }
    return r
  })
}

function apply(ctx) {
  try {
    if (typeof ctx.inject !== 'function') return
    ctx.inject(['remote'], (scope) => {
      const remote = scope?.remote
      if (remote === undefined || typeof remote.$mount !== 'function') return
      void remote.$mount(CONTRIBUTION).catch((error) => {
        API.error = 'mount failed: ' + String(error && error.message || error)
      })
    })
    ctx.inject(['remote', `remote.${NS}`], (scope) => {
      const face = scope?.remote?.[NS]
      if (face === undefined) return
      API.ready = true
      API.searchSessions = (req) => call(face, 'searchSessions', req)
      API.searchEvents = (req) => call(face, 'searchEvents', req)
      API.readEvent = (req) => call(face, 'readEvent', req)
      console.info('[dsh-npie-searchx] client ready')

    })
  } catch (error) {
    API.error = String(error && error.message || error)
  }
}
    Object.assign(exports, { PKG, inject, CONTRIBUTION, apply });
    return module.exports;
  }
});
