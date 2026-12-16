// What is configured, which public entries of the search plugin are called, and what must be true afterwards.
// Every check on a new method of the browser plugin looks at the recorded service calls, not only at the answer: when a method is
// missing the search plugin silently falls back to its old behaviour, and the answer alone would still look right.
import assert from 'node:assert/strict'
import { SAVED } from './fixtures/servers.mjs'

export const web = (k, action, args = {}) => ({ k, tool: 'web_call', args: { action, args } })
export const search = (k, platform, query, more = {}) => web(k, 'search.run', { query, platform, ...more })

const PROFILES = {
  work: { label: '工作', opencliProfile: 'op-work', platforms: ['zhihu'] },
  home: { label: '个人', opencliProfile: 'op-home', platforms: ['twitter', 'reddit'] },
  media: { label: '媒体', opencliProfile: 'op-media', platforms: ['weibo'] },
  spare: { label: '备用', opencliProfile: 'op-spare', platforms: [] },
  gone: { label: '离线', opencliProfile: 'op-gone', platforms: [] },
}
/** Only the OpenCLI leg: the other legs of these chains would open the real sites. */
const BACKENDS = { ...Object.fromEntries(['zhihu', 'weibo', 'reddit', 'twitter', 'xiaohongshu', 'douyin', 'tieba'].map(id => [id, ['opencli']])), instagram: ['browser-opencli'] }

/** What the fixture's search page shows for a query word -> the state of `searchPage` and what the search plugin says. */
const PUB = { nothing: ['empty', /没有结果/], wall: ['needs_login', /要求登录/], captcha: ['captcha', /验证码/], limited: ['rate_limited', /限流/], broken: ['site_error', /服务端出错/], hang: ['timeout', /超时/] }

export const browserRow = (env, config = {}) => ({ id: 'browser', name: '@anweat/dsh-browser', config: {
  automationMode: 'unrestricted', args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE *.localhost , EXCLUDE 127.0.0.1'],
  authProfiles: { wiki: { storageStatePath: env.loginFile, allowedDomains: ['wiki.localhost'], persistState: false } }, ...config,
} })
export const wspRow = (env, config = {}) => ({ id: 'web-search-pro', name: 'dsh-web-search-pro', config: {
  searxngUrl: `http://127.0.0.1:${env.sitePort}/searxng`, engines: ['searxng'], platformBackends: BACKENDS,
  // One platform per answer: after a rate limit or a site error the search plugin leaves a platform alone for a while.
  customPlatforms: Object.fromEntries(['pub', ...Object.keys(PUB).map(word => `pub${word}`)].map(id => [id, { name: '公开站', url: `http://pub.localhost:${env.sitePort}/search?q={query}`, item: 'li.result', title: 'h3', link: 'a', text: 'p' }])), ...config,
} })
export const LOGIN = { loginProfiles: PROFILES, defaultLoginProfile: 'home', loginStrategies: {
  zhihu: { mode: 'failover', profiles: ['work', 'home'] }, douyin: { mode: 'failover', profiles: ['work', 'home'] },
  xiaohongshu: { mode: 'failover', profiles: ['gone', 'home'] }, ...Object.fromEntries(['reddit', 'tieba', 'twitter'].map(id => [id, { mode: 'failover', profiles: ['home', 'spare'] }])),
}, siteRates: { zhihu: { minIntervalMs: 0, maxIntervalMs: 0 }, weibo: { minIntervalMs: 3000, maxIntervalMs: 3000 }, reddit: { minIntervalMs: 0, maxIntervalMs: 0 } }, warmTabs: { enabled: true, idleSeconds: 30 } }

// ---------------------------------------------------------------------------------------------------------------------

const wiki = env => `http://wiki.localhost:${env.sitePort}`

/** Questions to what was recorded, limited to the time of one step. */
export class Evidence {
  constructor({ log, cli, hits, daemon, files }) { Object.assign(this, { log, cli, hits, daemon, files }) }
  step(k) { const row = this.log.steps[k]; assert.ok(row, `step ${k} did not run`); return row }
  in(k, rows) { const { from, to } = this.step(k); return rows.filter(row => row.at >= from - 5 && row.at <= to + 5) }
  calls(k, method) { return this.in(k, this.log.service).filter(row => row.method === method) }
  used(k, method, test = () => true) { const rows = this.calls(k, method).filter(test); assert.ok(rows.length > 0, `${k}: the search plugin did not call browser.${method}`); return rows }
  /** Site commands of the fake OpenCLI (no version, help or list calls). */
  runs(k, rows = this.in(k, this.cli)) {
    return rows.filter(row => row.event === 'start').map(row => {
      const rest = [...row.argv], profile = rest[0] === '--profile' ? rest.splice(0, 2)[1] : undefined
      return { at: row.at, pid: row.pid, profile, site: rest[0], command: rest[1], query: rest[2], argv: row.argv }
    }).filter(row => !row.argv.includes('--help') && !row.argv.includes('--version') && row.site !== 'list')
  }
  searches(k) { return this.runs(k).filter(row => row.command === 'search') }
  /** A refused action comes back as an ordinary answer `{"ok":false,...}`. */
  failed(k) { const row = this.step(k); return row.isError || /^\s*\{"ok":\s*false/.test(row.text ?? '') }
  good(k) { assert.equal(this.failed(k), false, `${k} failed: ${this.any(k).slice(0, 700)}`); return this.step(k).text }
  bad(k) { assert.ok(this.failed(k), `${k} should have failed: ${this.any(k).slice(0, 300)}`); return this.any(k) }
  any(k) { const row = this.step(k); return `${row.text ?? ''}${row.error ?? ''}` }
}
const seen = (text, pattern) => assert.match(text, pattern)
const unseen = (text, pattern) => assert.doesNotMatch(text, pattern)
const same = (a, b) => assert.deepEqual(a, b)

const loginSteps = () => [
  web('status-before', 'sources.status', { detail: true }),
  search('weibo', 'weibo', 'first'),
  search('twitter', 'twitter', 'first'),
  search('instagram', 'instagram', 'first'),
  search('zhihu-failover', 'zhihu', 'first'),
  search('douyin-failover', 'douyin', 'first'),
  search('gone-failover', 'xiaohongshu', 'first'),
  search('captcha', 'reddit', 'captcha one'),
  search('risk', 'reddit', 'risk one'),
  search('limited', 'tieba', 'limited one'),
  search('slow', 'twitter', 'slow one'),
  search('scope-home', 'zhihu', 'scoped', { loginScope: ['home'] }),
  search('scope-work', 'zhihu', 'scoped work', { loginScope: ['work'] }),
  web('status-after', 'sources.status', { detail: true }),
  [search('pace-a', 'weibo', 'pace a'), search('pace-b', 'weibo', 'pace b')],
]

const loginChecks = version => [
  ['M1.1', '按平台选对 Chrome 档案：微博 → 媒体，X → 个人', e => {
    for (const [k, profile] of [['weibo', 'op-media'], ['twitter', 'op-home']]) {
      e.good(k); e.used(k, 'loginPlan'); same(e.searches(k).map(run => run.profile), [profile])
    }
  }],
  ['M1.2', '经 dsh-browser 自己的 OpenCLI（browser-opencli）也带上档案', e => {
    e.good('instagram'); e.used('instagram', 'opencli'); same(e.searches('instagram').map(run => [run.profile, run.site]), [['op-home', 'instagram']])
  }],
  ['M1.3', 'sources.status 按档案归组', e => {
    const text = e.good('status-before'); e.used('status-before', 'loginProfiles')
    for (const label of ['工作', '个人', '媒体', '备用', '离线']) seen(text, new RegExp(label))
  }],
  ['M1.4', '搜索结果更新登录状态（微博：未检查 → 可用）', e => {
    const reports = e.used('weibo', 'reportLoginOutcome').map(call => call.args[0])
    assert.ok(reports.some(report => report.profile === 'media' && report.platform === 'weibo' && report.outcome === 'ok'), JSON.stringify(reports))
    const state = k => e.calls(k, 'loginProfiles').at(-1).raw.profiles.find(profile => profile.id === 'media').status.find(row => row.platform === 'weibo' && row.action === 'search')?.state
    assert.equal(state('status-after'), 'ready'); assert.notEqual(state('status-before'), 'ready')
  }],
  ['M1.5', '状态和结果里不出现 OpenCLI 返回的账号名', e => { for (const k of Object.keys(e.log.steps)) unseen(e.any(k), /IDENTITY-MUST-NOT-APPEAR/) }],
  ['M2.1', 'loginScope 范围外的档案一次都不调用', e => {
    e.good('scope-home'); same([...new Set(e.runs('scope-home').map(run => run.profile))], ['op-home'])
    e.bad('scope-work'); assert.ok(e.runs('scope-work').every(run => run.profile === 'op-work'))
    assert.ok(e.used('scope-work', 'loginPlan').some(call => JSON.stringify(call.args).includes('"work"')))
  }],
  ['M2.2', '未登录时换下一个档案（搜索本身报未登录）', e => { e.good('douyin-failover'); same(e.searches('douyin-failover').map(run => run.profile), ['op-work', 'op-home']) }],
  ['M2.3', '没连接时换下一个档案，没连接的那个不搜索', e => {
    e.good('gone-failover'); same(e.searches('gone-failover').map(run => run.profile), ['op-home'])
  }],
  ['M2.4', '验证码、风控、限流、超时都不换档案', e => {
    for (const k of ['captcha', 'risk', 'limited', 'slow']) { e.bad(k); same([...new Set(e.runs(k).map(run => run.profile))], ['op-home']); assert.ok(e.used(k, 'loginPlan')[0].result.includes('spare')) }
  }],
  ['M2.5', '同一站点排队并隔开 3 秒以上，不重叠', e => {
    e.good('pace-a'); e.good('pace-b'); e.used('pace-a', 'siteTurn')
    const runs = [...new Map([...e.searches('pace-a'), ...e.searches('pace-b')].map(run => [run.pid, run])).values()].sort((a, b) => a.at - b.at)
    assert.equal(runs.length, 2)
    const firstEnd = e.cli.find(row => row.pid === runs[0].pid && row.event === 'end').at
    assert.ok(runs[1].at - firstEnd >= 0 && runs[1].at - runs[0].at >= 2_950, `gap ${runs[1].at - runs[0].at} ms`)
  }],
  ['M3a.1', '搜前快速检查：未登录的档案不搜索，直接用下一个', e => {
    e.good('zhihu-failover'); e.used('zhihu-failover', 'loginProbe')
    const runs = e.runs('zhihu-failover')
    same(runs.filter(run => run.site === 'auth').map(run => [run.profile, run.command]).slice(0, 1), [['op-work', 'status']])
    same(runs.filter(run => run.command === 'search').map(run => run.profile), ['op-home'])
  }],
  ['M3a.2', '登录建议在结果最前，给出登录页', e => {
    e.used('zhihu-failover', 'loginHelp')
    const text = e.good('zhihu-failover'), at = text.indexOf('建议登录'), first = text.indexOf('zhihu first 1')
    assert.ok(at >= 0 && at < first, text.slice(0, 400)); seen(text, /zhihu\.com\/signin/); seen(text, /工作/)
  }],
  ['M3a.3', '用不到的平台不提', e => {
    unseen(e.good('weibo'), /建议登录/); unseen(e.good('twitter'), /建议登录/)
    unseen(e.good('zhihu-failover'), /小红书|抖音|reddit/i)
  }],
  ['M3a.4', '快速检查不打开页面', e => { assert.ok(!e.daemon.some(call => call.body && call.body.action !== 'close-window')) }],
  ['OpenCLI', `OpenCLI ${version} 的输出能用`, e => { for (const k of ['weibo', 'twitter', 'zhihu-failover']) seen(e.good(k), / 1/); assert.ok(e.cli.some(row => row.argv.includes('--version'))) }],
]

const WARM_CHECK = ['M2.6', '保留标签页：用持久会话搜索，闲置 30 秒后只关一次', e => {
  for (const run of [...e.searches('weibo'), ...e.searches('pace-b')]) assert.ok(run.argv.join(' ').includes('--site-session persistent'), run.argv.join(' '))
  const last = Math.max(...['pace-a', 'pace-b'].map(k => e.step(k).to))
  const closes = e.daemon.filter(call => call.body?.action === 'close-window' && call.body.session === 'site:weibo' && call.body.contextId === 'ctx-media')
  assert.equal(closes.length, 1, JSON.stringify(closes)); assert.ok(closes[0].at - last >= 28_000, `closed after ${closes[0].at - last} ms`)
}]

const pubSteps = () => [search('pub-ok', 'pub', 'hello'), ...Object.keys(PUB).map(word => search(`pub-${word}`, `pub${word}`, `${word} one`))]
const pubChecks = [
  ['searchPage.ok', '正常结果', e => { seen(e.good('pub-ok'), /hello 结果 1/); assert.match(e.used('pub-ok', 'searchPage')[0].result, /"state":"ok"/) }],
  ...Object.entries(PUB).map(([word, [state, message]]) => [`searchPage.${state}`, `搜索页判为 ${state}，搜索结果里说得对`, e => {
    assert.match(e.used(`pub-${word}`, 'searchPage')[0].result, new RegExp(`"state":"${state}"`)); seen(e.any(`pub-${word}`), message)
  }]),
]

const DIRECTION = { find: '部署文档', paths: '首页和搜索', login: '用户自己登录', traffic: '每次隔两秒' }
/** The steps that create the own platform `wiki` through the public actions. */
export const createWiki = env => [
  web('create', 'platforms.create', { id: 'wiki', name: '内部文档', summary: '设计文档', domains: ['wiki.localhost'], authProfile: 'wiki', loginUrl: `${wiki(env)}/login` }),
  web('direction', 'platforms.direction', { id: 'wiki', ...DIRECTION }),
  web('entry-html', 'platforms.entry', { id: 'wiki', name: 'pages', kind: 'html', url: `${wiki(env)}/search?q={query}`, item: 'li.result', title: 'h3', link: 'a' }),
  web('entry-json', 'platforms.entry', { id: 'wiki', name: 'api', kind: 'json', url: `${wiki(env)}/api/search?q={query}`, items: 'data.hits', title: 'title', link: 'url', text: 'excerpt' }),
  web('rate', 'platforms.rate', { id: 'wiki', concurrency: 1, minGapMs: 2000 }),
]
const wikiSteps = env => [
  web('create-outside', 'platforms.create', { id: 'outside', name: '越界', summary: 'x', domains: ['pub.localhost'], authProfile: 'wiki' }),
  ...createWiki(env),
  search('wiki-html', 'wiki', '部署', { entry: 'pages' }),
  search('wiki-json', 'wiki', '部署', { entry: 'api' }),
  [web('wiki-read', 'read.fetch', { url: `${wiki(env)}/page/1` }), web('wiki-snapshot', 'read.snapshot', { url: `${wiki(env)}/page/2`, screenshot: false })],
  web('outside-read', 'read.snapshot', { url: `http://pub.localhost:${env.sitePort}/page/9`, screenshot: false }),
  web('leave', 'read.fetch', { url: `${wiki(env)}/leave` }),
  web('wiki-limited', 'read.fetch', { url: `${wiki(env)}/limited` }),
  { sleep: 31_000 },
  { edit: { file: env.loginFile, from: '"good"', to: '"expired"' } },
  search('wiki-expired', 'wiki', '过期', { entry: 'pages' }),
  web('wiki-status', 'sources.status', { detail: true }),
]
const own = (e, k) => e.in(k, e.hits).filter(hit => hit.host === 'wiki.localhost')
const wikiChecks = [
  ['M3b.1', '新建自有平台：登录文件以外的域名被拒绝', e => { seen(e.bad('create-outside'), /allowedDomains|domains|域名/); e.good('create'); e.used('create', 'authProfileView') }],
  ['M3b.2', '搜索（网页入口和接口入口）带上登录档案', e => {
    seen(e.good('wiki-html'), /部署 结果 1/); seen(e.good('wiki-json'), /api 部署 1/)
    e.used('wiki-html', 'searchPage', call => JSON.stringify(call.args).includes('"authProfile":"wiki"'))
    e.used('wiki-json', 'render', call => JSON.stringify(call.args).includes('"authProfile":"wiki"'))
    for (const k of ['wiki-html', 'wiki-json']) assert.ok(own(e, k).length && own(e, k).every(hit => hit.login), k)
  }],
  ['M3b.3', 'read.fetch 和 read.snapshot 带上登录档案', e => {
    for (const [k, method] of [['wiki-read', 'render'], ['wiki-snapshot', 'snapshot']]) {
      seen(e.good(k), /正文/); e.used(k, method, call => JSON.stringify(call.args).includes('"authProfile":"wiki"'))
    }
    assert.ok(['/page/1', '/page/2'].every(path => e.hits.some(hit => hit.path === path && hit.login)))
  }],
  ['M3b.4', '登录档案只用在允许的域名：别的站点和跳出去以后都不带登录', e => {
    e.used('outside-read', 'snapshot', call => !JSON.stringify(call.args).includes('authProfile'))
    assert.ok(e.hits.filter(hit => hit.host !== 'wiki.localhost').every(hit => !hit.cookie))
  }],
  ['finalUrl', 'render 和 snapshot 给出页面最后停留的网址（跳出去时也是）', e => {
    const end = (k, method) => new URL(e.used(k, method)[0].finalUrl)
    assert.equal(end('wiki-read', 'render').pathname, '/page/1'); assert.equal(end('wiki-snapshot', 'snapshot').pathname, '/page/2')
    assert.deepEqual([end('leave', 'render').hostname, end('leave', 'render').pathname], ['pub.localhost', '/landing'])
    for (const [k, method] of [['wiki-read', 'render'], ['wiki-snapshot', 'snapshot'], ['leave', 'render']]) assert.doesNotMatch(e.used(k, method)[0].finalUrl, /[?#@]/)
  }],
  ['M3b.5', 'pacedBy：平台的每次访问都标成由调用方限速，两次访问隔开 2 秒', e => {
    for (const [k, method] of [['wiki-html', 'searchPage'], ['wiki-json', 'render'], ['wiki-read', 'render'], ['wiki-snapshot', 'snapshot']]) e.used(k, method, call => JSON.stringify(call.args).includes('"pacedBy":"caller"'))
    const [a, b] = ['/page/1', '/page/2'].map(path => e.hits.find(hit => hit.path === path).at)
    assert.ok(Math.abs(a - b) >= 1_950, `gap ${Math.abs(a - b)} ms`)
  }],
  ['M3b.6', '限流（429）只访问一次，浏览器不自己重试', e => { seen(e.any('wiki-limited'), /限流|429/); assert.equal(e.hits.filter(hit => hit.path === '/limited').length, 1) }],
  ['M3b.7', '登录失效：建议在最前，带重新保存登录文件的命令', e => {
    const text = e.any('wiki-expired'); e.used('wiki-expired', 'loginHelp')
    e.used('wiki-expired', 'reportLoginOutcome', call => call.args[0].profile === 'auth:wiki' && call.args[0].outcome === 'needs_login')
    seen(text.slice(0, 400), /建议登录/); seen(text, /save-login\.mjs/); seen(text, /wiki\.localhost/)
  }],
  ['M3b.8', 'sources.status 写明自有平台需要登录', e => seen(e.good('wiki-status'), /需要登录/)],
]

// One platform and one login file per host: what the search plugin leaves alone after one answer must not hide the next.
const SAVED_IDS = Object.keys(SAVED).map(host => [host.split('.')[0], host])
const savedProfiles = env => ({ authProfiles: Object.fromEntries(SAVED_IDS.map(([id, host]) => [id, { storageStatePath: env.savedFiles[host], allowedDomains: [host], persistState: true }])) })
const savedSteps = env => SAVED_IDS.flatMap(([id, host]) => {
  const site = `http://${host}:${env.sitePort}`
  return [
    web(`${id}-create`, 'platforms.create', { id, name: `站点 ${id}`, summary: '文档', domains: [host], authProfile: id, loginUrl: `${site}/login` }),
    web(`${id}-direction`, 'platforms.direction', { id, ...DIRECTION }),
    web(`${id}-entry`, 'platforms.entry', { id, name: 'pages', kind: 'html', url: `${site}/search?q={query}`, item: 'li.result', title: 'h3', link: 'a' }),
    // The search first: after a 503 on a read the search plugin leaves the platform alone for a while.
    search(`${id}-search`, id, '部署', { entry: 'pages' }),
    web(`${id}-read`, 'read.fetch', { url: `${site}/page/1` }),
  ]
})
const saved = (id, title, check) => [`persist.${id}`, title, e => {
  const host = `${id}.localhost`, hits = e.hits.filter(hit => hit.host === host)
  e.used(`${id}-read`, 'render', call => JSON.stringify(call.args).includes(`"authProfile":"${id}"`))
  assert.match(e.used(`${id}-search`, 'searchPage', call => JSON.stringify(call.args).includes(`"authProfile":"${id}"`))[0].result, /"state":"ok"/)
  for (const path of ['/page/1', '/search']) assert.ok(hits.some(hit => hit.path.startsWith(path) && hit.login), `${path} was not opened with the login`)
  check(e.files.before[host], e.files.after[host], Object.fromEntries(JSON.parse(e.files.after[host]).cookies.map(cookie => [cookie.name, cookie.value])))
}]
const savedChecks = [
  saved('fine', '200：登录文件照常更新，网站删掉的项也删掉（对照）', (_, __, cookies) => same(cookies, { sid: 'good', theme: 'new' })),
  saved('deny', '403 的页面上有结果：结果照给，登录文件一个字节都不改', (before, after) => assert.equal(after, before)),
  saved('down', '503 的页面上有结果：只写入新的值，原有的项一个都不删', (_, __, cookies) => same(cookies, { sid: 'good', keep: 'old', theme: 'new' })),
]

const ordinarySteps = () => [web('plain-search', 'search.run', { query: 'ordinary words' }), web('plain-read', 'read.fetch', { url: 'http://plain.fixture.test/doc/1' })]
const ordinaryChecks = [['ordinary', '普通搜索和普通读取照常', e => { seen(e.good('plain-search'), /ordinary words plain 1/); seen(e.good('plain-read'), /正文/) }]]
const plainOpencli = ['opencli', 'OpenCLI 平台照常搜索，不带 --profile', e => { e.good('weibo'); same(e.searches('weibo').map(run => run.profile), [undefined]) }]

export const SCENARIOS = [
  ...[['1.8.8', 'opencli-1.8'], ['2.1.0', 'opencli-2']].map(([opencli, id]) => ({
    id, home: 'new', opencli, title: `登录档案，OpenCLI ${opencli}`, browser: LOGIN,
    steps: () => [...loginSteps(), ...id === 'opencli-1.8' ? [{ sleep: 33_000 }] : [], ...ordinarySteps()],
    checks: [...loginChecks(opencli), ...id === 'opencli-1.8' ? [WARM_CHECK] : [], ...ordinaryChecks],
  })),
  { id: 'user-scope', home: 'new', opencli: '1.8.8', title: '用户在设置里限定了范围', browser: { ...LOGIN, loginScope: ['home'] },
    steps: () => [search('asks-work', 'zhihu', 'first', { loginScope: ['work'] }), search('asks-nothing', 'douyin', 'first'), search('weibo', 'weibo', 'first')],
    checks: [['M2.7', '用户的范围优先于模型给的：范围外的档案一次都不调用，包括快速检查', e => { for (const k of ['asks-work', 'asks-nothing', 'weibo']) e.good(k); same([...new Set(e.runs('', e.cli).map(run => run.profile))], ['op-home']) }]] },
  { id: 'empty-scope', home: 'new', opencli: '1.8.8', title: '范围里的档案都已经不存在', browser: { ...LOGIN, loginScope: ['removed'] },
    steps: () => [search('weibo', 'weibo', 'first'), search('zhihu', 'zhihu', 'first'), search('instagram', 'instagram', 'first'), search('asks-home', 'twitter', 'first', { loginScope: ['home'] })],
    checks: [['M2.8', '搜索停止并说明原因，任何档案（包括默认档案）一次都不调用', e => {
      for (const k of ['weibo', 'zhihu', 'instagram', 'asks-home']) { seen(e.bad(k), /removed/); assert.ok(e.used(k, 'loginPlan').every(call => call.result.includes('"missing":true'))) }
      same(e.runs('', e.cli), [])
    }]] },
  { id: 'saved-login', home: 'new', opencli: '1.8.8', title: '会写回的登录文件：站点拒绝或临时出错', browser: savedProfiles, steps: savedSteps, checks: savedChecks },
  { id: 'own-platform', home: 'new', opencli: '1.8.8', title: '自有平台和搜索页的判断', browser: {},
    steps: env => [...pubSteps(), ...wikiSteps(env)], checks: [...pubChecks, ...wikiChecks] },
  { id: 'no-profiles', home: 'new', opencli: '1.8.8', title: '回归：没有配置登录档案', browser: {},
    steps: () => [search('weibo', 'weibo', 'first'), search('zhihu', 'zhihu', 'first'), search('pub-ok', 'pub', 'hello'), web('status', 'sources.status', { detail: true }), ...ordinarySteps()],
    checks: [plainOpencli, ['pub', '自定义平台照常', e => seen(e.good('pub-ok'), /hello 结果 1/)], ['status', 'sources.status 照常，没有档案分组', e => { e.good('status'); unseen(e.good('status'), /工作|媒体/) }], ...ordinaryChecks] },
  { id: 'old-browser', home: 'old', opencli: '1.8.8', title: '回归：搭配已发布的 dsh-browser 0.3.2', browser: {},
    steps: env => [search('weibo', 'weibo', 'first'), search('pub-ok', 'pub', 'hello'), web('snapshot', 'read.snapshot', { url: `http://pub.localhost:${env.sitePort}/page/1`, screenshot: false }), web('status', 'sources.status', { detail: true }), ...ordinarySteps()],
    checks: [['missing', '0.3.2 确实没有这些新方法', e => { for (const method of ['searchPage', 'loginPlan', 'siteTurn', 'loginProbe', 'loginHelp', 'authProfileView', 'loginProfiles', 'reportLoginOutcome']) assert.ok(e.log.missing.includes(method), method) }],
      plainOpencli, ['pub', '自定义平台退回 searchResults', e => { seen(e.good('pub-ok'), /hello 结果 1/); e.used('pub-ok', 'searchResults') }], ['read', 'read.snapshot 照常', e => seen(e.good('snapshot'), /正文/)], ['status', 'sources.status 照常', e => e.good('status')], ...ordinaryChecks] },
  { id: 'no-browser', home: 'none', opencli: '1.8.8', title: '回归：没有安装浏览器插件', browser: null,
    steps: () => [search('weibo', 'weibo', 'first'), search('pub', 'pub', 'hello'), web('status', 'sources.status', { detail: true }), ...ordinarySteps()],
    checks: [['absent', '没有 browser 服务', e => assert.equal(e.log.browser, false)], plainOpencli, ['pub', '需要浏览器的平台说明缺什么', e => seen(e.bad('pub'), /dsh-browser|浏览器/)], ['status', 'sources.status 照常', e => e.good('status')], ...ordinaryChecks] },
]
