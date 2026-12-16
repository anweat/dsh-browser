// The fixture site (several hosts, one port) and the fake OpenCLI daemon. Both listen on 127.0.0.1 only and keep what they were asked.
import http from 'node:http'

export const LOGIN_COOKIE = 'good'
/** Hosts with a login file that is written back, and the status they answer with; the page itself always looks right. */
export const SAVED = { 'fine.localhost': 200, 'deny.localhost': 403, 'down.localhost': 503 }

const page = (res, body, status = 200, headers = {}) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(`<!doctype html><html><head><title>fixture</title></head><body>${body}</body></html>`)
}
const results = query => `<ul>${[1, 2, 3, 4].map(i => `<li class="result"><a href="/page/${i}"><h3>${query} 结果 ${i}</h3></a><p>摘要 ${i}</p></li>`).join('')}</ul>`
const article = path => `<article><h1>文档 ${path}</h1><p>${'这一段是夹具文档的正文，用来确认读取到了内容。'.repeat(30)}</p></article>`
const LOGIN = '<h1>登录</h1><form action="/login"><input type="text" name="user"><input type="password" name="password"><button>登录</button></form>'

const listen = handler => new Promise(resolve => {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => { server.closeAllConnections(); server.close() } }))
})

export async function startSite() {
  const hits = []
  const server = await listen((req, res) => {
    const url = new URL(req.url, 'http://fixture'), host = (req.headers.host ?? '').split(':')[0], query = url.searchParams.get('q') ?? ''
    const login = new RegExp(`sid=${LOGIN_COOKIE}`).test(req.headers.cookie ?? '')
    if (url.pathname === '/favicon.ico') { res.writeHead(404); return res.end() }
    hits.push({ at: Date.now(), host, path: url.pathname + url.search, login, cookie: !!req.headers.cookie })

    // SearXNG's JSON interface, for the ordinary search.
    if (url.pathname === '/searxng/search') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ query, results: [1, 2, 3].map(i => ({ title: `${query} plain ${i}`, url: `http://plain.fixture.test/doc/${i}`, content: `about ${query} ${i}`, engine: 'fixture' })) }))
    }
    if (host === 'plain.fixture.test') return page(res, article(url.pathname))

    // A site anyone may search; the query chooses what its search page is.
    if (host === 'pub.localhost' && url.pathname === '/search') {
      const word = query.split(' ')[0]
      if (word === 'nothing') return page(res, '<p class="no-result">没有找到相关结果</p>')
      if (word === 'wall') return page(res, LOGIN)
      if (word === 'captcha') return page(res, '<div id="captcha" class="geetest_captcha">请完成安全验证</div>')
      if (word === 'limited') return page(res, '<p>Too Many Requests</p>', 429)
      if (word === 'broken') return page(res, '<p>Internal Server Error</p>', 500)
      if (word === 'hang') return
      return page(res, results(query))
    }
    if (host === 'pub.localhost') return page(res, article(url.pathname))

    // Sites whose login file may be written back. Every page hands out a new cookie and takes one away; a refusal hands out an anonymous login.
    if (SAVED[host]) {
      const change = ['theme=new; Max-Age=86400', 'keep=; Max-Age=0', ...SAVED[host] === 403 ? ['sid=anonymous; Max-Age=86400'] : []]
      return page(res, url.pathname === '/search' ? results(query) : article(url.pathname), SAVED[host], { 'set-cookie': change })
    }

    // The site that needs a login (own platform `wiki`).
    if (url.pathname === '/login') return page(res, LOGIN)
    if (!login) { res.writeHead(302, { location: '/login' }); return res.end() }
    if (url.pathname === '/limited') return page(res, '<p>Too Many Requests</p>', 429, { 'retry-after': '1' })
    if (url.pathname === '/leave') { res.writeHead(302, { location: `http://pub.localhost:${server.port}/landing?ticket=one-time#part` }); return res.end() }
    if (url.pathname === '/search') return page(res, results(query))
    if (url.pathname === '/api/search') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ data: { hits: [1, 2].map(i => ({ title: `api ${query} ${i}`, url: `/page/${i}`, excerpt: 'x' })) } }))
    }
    return page(res, article(url.pathname))
  })
  return { ...server, hits }
}

/** The OpenCLI daemon's two routes the browser plugin uses. `op-gone`'s Chrome is not connected. */
export async function startDaemon() {
  const calls = []
  const server = await listen((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      calls.push({ at: Date.now(), path: req.url, ...body ? { body: JSON.parse(body) } : {} })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(req.url === '/status'
        ? { ok: true, profiles: ['work', 'home', 'media', 'spare'].map(id => ({ contextId: `ctx-${id}`, extensionConnected: true })).concat({ contextId: 'ctx-gone', extensionConnected: false }) }
        : { ok: true, data: {} }))
    })
  })
  return { ...server, calls }
}
/** What OpenCLI keeps in ~/.opencli/browser-profiles.json. */
export const ALIASES = { aliases: Object.fromEntries(['work', 'home', 'media', 'spare', 'gone'].map(id => [`op-${id}`, `ctx-${id}`])), defaultContextId: 'ctx-home' }
