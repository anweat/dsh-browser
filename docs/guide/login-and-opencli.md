# 登录态复用与 OpenCLI

> 适用版本：`@anweat/dsh-browser` 0.2.3 ｜ [返回 README](../../README.md)

## 登录态复用

- `channel: chromium` + `storageStatePath` 指向一份 storageState JSON，即可用你已登录的身份抓受限页面。
- 新配置优先使用 `authProfiles`：按名称复用全局登录态，但必须用 `allowedDomains` 限域；默认只读，避免一次搜索意外改写 Cookie Vault。
- `target.open` 和 web-search-pro 的平台搜索可选择 `authProfile` / `rulePack`。`runtime.status` 只显示 profile 名称、域名和回写状态，不显示文件路径或 Cookie。
- RulePack 仍只允许有界动作；init script 必须是本地、SHA-256 固定且不超过 64KB。外部模型 JavaScript 使用独立的 UserScript 工具，不能冒充 RulePack；除 `unrestricted` 外需一次性审批。
- 回写（`persistState: true`）的规则见下一节：只写“这次改了什么”，不会拿一个被登出的结果覆盖好的登录。
- 生成登录态：`npx playwright codegen --save-storage=storageState.json`（或复用 `dsh-web-search-pro` 的 `scripts/save-login.mjs`），把产物路径填进 `storageStatePath`。
- opencli 的社交平台后端（小红书/推特/Reddit/IG/FB）仍需浏览器扩展 + 登录态在线，装好 opencli 也绕不开扩展。

## persistState 怎么回写

`persistState: true` 的 profile 在 context 关闭时把刷新后的状态写回文件（轮换的 refresh token、续期的 cookie、localStorage）。写法是**合并增量**，不是用 context 的全量状态覆盖文件：

- **增量**：context 创建时载入的（按 `allowedDomains` 过滤后的）状态是基线；关闭时只算出“相对基线改了什么”（cookie 的身份是 name + domain + path + partitionKey），再合并进**此刻的**文件内容。profile 域名之外的 cookie 和 origin 原样保留；context 里顺手收到的其他域名 cookie 一律不写；context 里没出现的 origin 不会删掉文件里的。所以一个文件里放两个站点、或两个 profile 共用一个文件，都不会互相丢数据。
- **独占**：render / snapshot / 平台搜索（`searchPage` / `searchResults`）/ 脚本 / 隔离 recipe 这类短操作，从读文件到写回结束，**同一个状态文件一次只允许一个**（按文件真实路径，两个 profile 共用一个文件也排队；`persistState: false` 的 profile 和不同文件互不阻塞）。这样并发的搜索不会拿着同一个一次性 token 各自刷新。等待遵从取消信号，最长 60 秒，超时报“login state … is in use by another operation”。`target.open` 开的交互会话是长期的，**不占这把锁**，只靠增量合并。
- **不拿坏结果覆盖好登录**：短操作遇到下面的情况**不写回**：平台搜索的结论是 `needs_login` / `captcha` / `blocked` / `rate_limited` / `site_error` / `network` / `timeout`；render / snapshot / 脚本的主文档状态是 401 / 403 / 429 / 5xx，或页面有登录 / 验证码信号且这次删掉了基线里的 cookie；任何短操作的增量会删掉基线里**全部**cookie。交互会话照写，因为用户可能是有意登出。
- **备份与保护**：内容有变化时，先把原文件留成 `<文件>.bak`（0600，只留一代，原子写），再原子替换；没有变化就不写。目录 0700、文件 0600。当前文件解析不了（损坏）时**不覆盖**，直接报错，不假装成功。
- **IndexedDB**：关闭时用 `storageState({ indexedDB: true })` 取状态，所以 IndexedDB 里的登录信息能活到下次。取失败或结果超过 5 MiB 时退回不含 IndexedDB 的状态，文件里已有的 IndexedDB 原样保留。
- **看结果**：`runtime.status` 的 `authProfiles[].writeBack` 给出该 profile 最近一次回写的结果：`written` / `unchanged` / `skipped`（带一句原因，如 `search page state needs_login`）/ `failed`（带原因：Windows 上状态文件被别的程序打开时写明“刷新后的登录没有保存”，其他情况带错误码）和时间；没有 cookie 名、值或路径。只反映本进程内的最近一次。

**不保证的事**：多个 DSH 进程同时用一个状态文件时，锁只在进程内；增量合并仍保证不丢别人的数据，但两个进程可能从同一个一次性 token 起步。站点端的设备绑定、IP 变化、行为风控不在这里的范围。

## 平台搜索页的结论：`searchPage`

web-search-pro 之类的调用方可用 `browser.searchPage(url, spec, opts)`，拿到的是**状态**而不是“空数组”（dsh-browser 提供，web-search-pro 可选使用；没有这个方法的旧版本服务，调用方退回 `searchResults`）：

| `state` | 含义 |
|---|---|
| `ok` | 取到结果（`items`，最多 20 条，形状同 `searchResults`） |
| `empty` | 页面明确说没有结果 |
| `empty_unconfirmed` | 没有结果，也没有任何说明 |
| `needs_login` / `captcha` / `blocked` / `rate_limited` / `site_error` | 登录墙或跳转登录 / 验证码 / HTTP 403 / HTTP 429 / HTTP 5xx |
| `network` / `timeout` | 连不上 / 导航没在时限内完成 |
| `contract_drift` | 页面上有列表，但 `spec` 的选择器读不到 |

判决是几个信号之间的**竞争**，不是固定睡眠：约每 150 ms 读一次页面；有结果且连续两次数量相同就是 `ok`，结果永远优先（哪怕同时有登录框）；验证码、登录、明确的“没有结果”要连续出现 1.2 秒才算数；`contract_drift` 至少 4 秒后、DOM 节点数 1 秒没变才判，导航、页脚、侧栏里的链接不算列表；到总时限（默认 12 秒，`opts.timeoutMs`）仍无信号就是 `empty_unconfirmed`。页面信号只看**可见**元素（隐藏的密码框不是登录信号），页头里的“登录”二字也不是。`PlatformSpec` 可选带 `emptySelector` / `loginSelector` / `captchaSelector`，站点自己的标记优先于通用判断。`detail` 是一句英文依据，不含 cookie、token 或页面正文；`finalUrl` 去掉了 query 和 hash。

补充规则：总时限（`opts.timeoutMs`）从**导航结束后**起算，用量限流器让导航等待的时间不计入；导航本身另有上限。限流器因更早的 429 / 5xx 要把这个主机再压住比 `timeoutMs` 更久时，`searchPage` 立即返回 `rate_limited`（`detail` 写明剩余冷却），不去睡；`searchResults` 仍然等待。除 401 / 403 / 429 外，主文档状态 ≥ 400（404、410……）一律按 `site_error` 处理，排在“没有结果”之前。“人机验证”只认真正的验证措辞（滑块、拼图、“Verifying you are human”、Cloudflare 挑战页）；“验证码登录 / 获取验证码 / 请输入验证码”是短信登录，判 `needs_login`，名字里带 captcha 的输入框和按钮也不算验证码。“共找到 0 条结果”这类计数算 `empty`。文字信号只读页面自己的正文（去掉 header / nav / footer / aside），页头链接或页脚一行字不会决定结论。

取消（`signal`）和配置错误（未知 profile、域名不允许）照旧抛出，站点与网络造成的失败一律是状态。`searchResults` 现在建在 `searchPage` 之上，公开行为不变：返回条目（没有就是空数组），`network` / `timeout` 仍抛 `browser platform search failed for …`；规则包步骤、`opts.waitMs`、`opts.cookies`、20 条上限、条数不足时滚动一次都保留。

## OpenCLI 的安装与查找

要用站点 adapter（`opencli.*`）或 Web Search Pro 的 `browser-opencli` 后端时：`npm i -g @jackwener/opencli@2`，装完重启 DSH，再调用 `opencli.status`。插件按这个顺序找它：环境变量 `DSH_BROWSER_OPENCLI`（`main.js`、`opencli` 启动器或包目录）→ profile 里自己装的 → `PATH` 上的 `opencli` → `npm root -g` → 常见全局目录（Homebrew、`~/.npm-global`、nvm / fnm / Volta 的各个 Node 版本）。从程序坞启动的桌面版没有 shell 的 `PATH`，所以最后两步专门兜这种情况；找不到时设 `DSH_BROWSER_OPENCLI`。`DSH_BROWSER_OPENCLI` 一旦设置就只认它：路径写错时不会悄悄改用别处的 OpenCLI，而是在 `opencli.status` 里点名报错。

**版本**：插件支持 OpenCLI `>=1.8.0 <3`（optional peer 同此范围），1.8.x 和 2.x 都可用；3.x 及以后在核实之前仍然拒绝：`opencli.status`、`opencli.catalog`、`opencli.run` 会说明“OpenCLI 3.x.y is installed, but dsh-browser supports OpenCLI >=1.8.0 <3 only”并给出 `npm i -g @jackwener/opencli@2`。版本从定位到的入口旁的 `package.json` 读出，判断时不启动 OpenCLI 进程；`runtime.status` 里 `opencliVersion` 是版本，`opencliUnsupported` 是拒绝的那句话（同时进 `runtimeWarnings`）。

两代的差别，插件已经处理：

- **目录**：1.8 的 `list -f json` 是一个数组，每项带 strategy 和参数；2.x 是分页信封 `{ok,data:{commands,total,nextOffset}}`，每项只有 `command`（`zhihu search`，空格分隔）、description、access。`opencli.catalog` 第一次调用时一页 100 条读完 2.x 的全部页并缓存；某一页失败、格式不对、翻页不前进或条数少于 `total` 都是错误，不会给出一个残缺的目录。2.x 的条目没有 strategy 和参数，所以**过滤后不超过 10 条时**，插件用 `<site> <name> --help -f json` 补上参数、`domain` 和 `example`（两版字段相同；同时最多 3 个；按命令缓存；某一条失败只是那一条没有参数）。
- **失败**：2.x 把失败打成 stdout 上的一行 JSON、退出码非零；`opencli.run` / `opencli.status` 除了原样的 `output`，还给 `error: {code, message, hint}`。成功信封（`{ok:true,data}`）原样透传，1.8 的文本失败（stderr）也不变。
- **`opencli browser` 的会话**：1.8 用位置参数（`["browser","research","open",URL]`），2.x 用 `--session`（`["browser","--session","research","open",URL]`）。模型按 `runtime.status` 的 `opencliVersion` 选写法，**插件不改写参数**。

**升级顺序**：先升级插件，再升级 OpenCLI（`npm i -g @jackwener/opencli@2`），重启 DSH。浏览器扩展 1.0.27 两个版本都能用，不用换。**不要混用两份 OpenCLI**：1.8.8 的 CLI 要求 daemon 版本与自己完全相同，否则把它停掉，所以终端里的 1.8 和 DSH 用的 2.x 会互相杀对方的 daemon；桌面版 DSH 和终端必须用同一份（`DSH_BROWSER_OPENCLI` 可以指定）。

想把 OpenCLI 装进 profile 里（而不是全局）：先在 profile 的 `pnpm-workspace.yaml` 写 `allowBuilds: { '@jackwener/opencli': false }`（它的安装脚本只做 shell 补全和清理测试文件，不运行也不影响功能），再 `dsh plugin --profile <name> add @jackwener/opencli@1.8.8`。

## OpenCLI 连接检查

OpenCLI 是可选组件，不随插件安装（见上一节）。先全局安装它，再用同一个 CLI 在终端排查 Browser Bridge：

```bash
npm i -g @jackwener/opencli@2
opencli daemon status
opencli doctor
```

健康状态应同时包含 daemon running、extension connected 和一个 connected Chrome profile。仅安装 npm 包不等于 Browser Bridge 可用；Chrome 扩展断开时，OpenCLI 社区搜索会明确失败，而普通 Playwright 浏览器工具不受影响。

在 DSH Desktop（Electron）中，插件会从 `PATH` 查找真正的 Node.js 可执行文件来运行 OpenCLI 和浏览器运行时 CLI。若 `opencli.status` 报告找不到 Node.js，可在启动 DSH Desktop 的环境中设置 `DSH_BROWSER_NODE` 为 Node.js 可执行文件（Windows 上是 `node.exe`）的绝对路径，然后重启 Desktop。

插件内先调用 `opencli.status`，不要只看 `runtime.status.opencliEnabled`。后者表示配置开关，
前者才是真实连接。通用调用以 argv 数组传入，不经过 shell，也不会自行拼接引号：

```json
{
  "profile": "chrome",
  "args": ["reddit", "search", "DeepSeek Harness", "-f", "json"]
}
```

不确定命令时先查目录，避免让模型猜 adapter：

```json
{ "query": "search", "site": "reddit", "access": "read", "limit": 10 }
```

`opencli.catalog` 从 `opencli list -f json` 读取并缓存目录，只暴露过滤后的最多 100 条；它不执行站点命令，也不读取站点登录数据。

优先级建议：已有站点 adapter（`opencli <site> <command>`）→ `opencli web read` / `extract` →
`browser network` → DOM state/find/action → 最后才是只读 `eval`。`opencli browser` 必须包含显式 session，写法按版本（看 `runtime.status` 的 `opencliVersion`）：1.8 是位置参数，2.x 是 `--session`。

```text
1.8.x
["browser", "research", "open", "https://example.com"]
["browser", "research", "state"]
["browser", "research", "network", "--filter", "title,url"]
["browser", "research", "extract", "--selector", "main"]
["browser", "research", "close"]

2.x
["browser", "--session", "research", "open", "https://example.com"]
["browser", "--session", "research", "state"]
["browser", "--session", "research", "network", "--filter", "title,url"]
["browser", "--session", "research", "extract", "--selector", "main"]
["browser", "--session", "research", "close"]
```

`opencli.run` 是通用高级入口，可能调用发布、删除、发帖等 adapter，因此无论命令看起来是否只读，
除 `unrestricted` 外都要求原生一次性审批。常规搜索仍优先走 `dsh-web-search-pro` 的只读工具。

## OpenCLI 登录 profile

可选。OpenCLI 通过 Browser Bridge 扩展驱动你的 Chrome，每个装了扩展的 Chrome profile 就是一个 OpenCLI profile（有 contextId，可起别名）。配置 `loginProfiles` 后，平台搜索（Web Search Pro）可以按平台选择在哪个 Chrome profile 里跑，而不是总用 OpenCLI 的默认 profile。`loginProfiles` 和 `defaultLoginProfile` 都为空时功能关闭，所有行为与以前完全一样。它与 `authProfiles`（Playwright storageState 文件）是两回事：这里只记 OpenCLI 的 profile 名，登录留在你的 Chrome 里。

每个 profile 有显示名、可选的 `opencliProfile`（别名或 contextId，传给 `opencli --profile`）和已登录的平台列表。给平台选 profile 的规则（`browser.loginProfileFor({ platform })`）：只有一个 profile 列了该平台就用它；有多个就用默认 profile（不在其中则取名称排第一的）；都没列就用默认 profile；没配任何 profile 则没有结果。写错的条目会被丢弃并出现在“需要注意”的配置警告里，不会让插件起不来。

**状态**：平台搜索把结果报给 `browser.reportLoginOutcome(...)`，插件把“可用 / 需要登录 / 未确认 / 被拦”连同时间记在数据目录的 `login-status.json` 里，设置卡片里显示。文件里只有状态、来源（搜索 / 检查）、时间和一个简短的错误代码，**没有账号名、身份信息或 cookie**；超过 2000 行丢最旧的，文件损坏时从空开始并把坏文件留作 `.bad`。连接状态是只读地问 OpenCLI daemon（`127.0.0.1:19825/status`）和读 OpenCLI 自己的别名文件得到的，daemon 不可达时显示“不知道”；这只在 OpenCLI 启用时进行。

**检查**：设置卡片里每个平台的“检查”按钮会运行一次 `opencli [--profile X] <平台> whoami -f json`（走与其他 OpenCLI 调用相同的限流，60 秒上限），只读取是否已登录，别的字段一律丢弃。**只有你点按钮才会检查**，模型没有对应的动作，也不会因此访问站点。没有 `whoami` 的站点会告诉你“不能在这里检查”，不改变状态；Chrome profile 没连上会说明哪个 profile 没连上。

### 策略、范围、限频与保留标签页（M2）

四个可选设置，都在设置卡片的同一个分组里改。都不写时，行为与上面一样。

- **`loginStrategies`**：`{ <平台>: { mode: 'fixed' | 'failover', profiles: [名称…] } }`（1–8 个已有的 profile 名称，不存在的名称被丢弃并警告）。`fixed` 只用列出的第一个；`failover` 按顺序试。没写策略的平台照上面的规则选一个 profile。**遇到验证码、风控或限流时不会换下一个 profile**：这样换账号等于绕开站点的保护，不做。只有 profile 没连接、或者没登录，才换下一个；换的动作由调用方（Web Search Pro）按 `loginPlan` 执行，本插件不替它换。目前只管搜索。
- **`loginScope`**：你设的默认范围（profile 名称列表，留空 = 不限定）。你设了它，就只在其中选 profile：策略里落在范围内的排在前面，范围内没有策略命中时按范围里的顺序（`fixed` 和没写策略的平台只取第一个）；范围外的 profile 一次都不会出现在计划里。模型传来的范围超出你的范围时，超出的部分被忽略并附说明；你没设时才用模型给的范围（不存在的名称同样被忽略）。
- **`siteRates`**：`{ <平台>: { minIntervalMs, maxIntervalMs? } }`，毫秒，0–600000，最大不能小于最小，省略最大就等于最小。同一个 profile 搜同一站点时，**两次开始之间**至少隔这么久（在最小和最大之间随机取）。没写的平台默认 2000–4000；0 和 0 表示这个平台不限。排队等超过 60 秒会报 `SITE_BUSY`。
- **`warmTabs`**：`{ enabled（默认开）, idleSeconds（30–3600，默认 300） }`。搜索时用 OpenCLI 的 `--site-session persistent` 保留该站点的标签页；一个 profile×站点空闲超过 `idleSeconds`，就向 OpenCLI daemon 发 `close-window` 释放 `site:<站点>` 会话（带上该 profile 的 contextId，查不到就不带）。正在搜索的会话不会被释放；插件关闭时全部释放；释放失败只记日志，不报错。OpenCLI 关闭或 `enabled` 为 false 时不发。
  **没配登录 profile 的平台也适用**：没有任何 profile 服务这个平台、也没限定范围时，`loginPlan` 给出一个隐含候选 `{ id: '@default', label: 'OpenCLI 默认', implicit: true }`（不带 `--profile`，用 OpenCLI 自己的默认 Chrome profile）。调用方照常用它取 `siteTurn`，于是保留标签页、站点间隔和空闲释放都照样生效；释放时 contextId 按 OpenCLI 默认 profile 查，查不到就不带，由 daemon 用默认。`@default` 只用于这三件事：不会被 `loginProbe`、`loginCheck`、`loginHelp`、`openLogin` 接受，不写状态行，也不出现在 `loginProfiles()` 里。限定了范围（`loginScope` 或模型给的范围）却没有匹配时不给隐含候选。macOS 上的发现：OpenCLI 扩展每次新建自动化窗口都会抢前台，复用已有窗口则不抢；一次性标签页还会让标签页不停开关。所以建议把自动化窗口最小化而不是关掉，让保留的标签页复用它。

### 搜前快速检查、登录帮助与“打开登录页”（M3a）

- **快速检查 `browser.loginProbe({ profile, platform, signal? })`**：运行 `opencli [--profile X] auth status --site <站点> -f json --timeout 8`（走统一限流，总共最多 10 秒）。它只读站点的关键 cookie，**不打开站点页面**，也不读、不存账号名。只有“未登录”是有把握的结论：状态记为“需要登录”，来源显示“快速检查”。“已登录”只说明 cookie 还在：已经是“可用”的不降级，其余记为“未确认”。站点没有快速检查时返回 `unsupported`，这次运行里不再对该站点检查；profile 没连接返回 `not_connected`，不改状态。模型没有对应的动作，只有 Web Search Pro 调用。
- **`loginPlan` 的 `probe` 标记**：候选带 `probe: true` 表示该先快速检查：没有记录；或状态为“不知道/未确认”且 30 分钟内没检查过；或“需要登录”已超过 6 小时（此时不再整段跳过，先便宜地问一次）。24 小时内搜索成功过的不检查；被跳过的候选不检查。
- **`browser.loginHelp({ profile?, platform })`**（同步）：返回登录页和注册页地址、建议的 profile、设置卡片能不能替你打开登录页（`canOpenLogin`）、你有没有对这个平台设“不再提示”（`muted`）。内置地址是常见地址，**没有逐个打开核对**，站点改版后用 `loginPages` 覆盖：`{ <平台>: { loginUrl?, registerUrl? } }`，只接受 https、每项最多 300 个字符，写错的一项被丢弃并警告。
- **“打开登录页”按钮**（设置卡片，每个平台一个，有登录页地址且 OpenCLI 启用时显示）：向 OpenCLI daemon 发一条 `navigate`，在那个 Chrome profile 的**前台窗口**打开该平台的登录页地址（内置地址或你在 `loginPages` 里设的），然后**不再控制这个页面**：账号和密码由你自己填。**为什么不用 `opencli <站点> login`**：它打开页面后会让 OpenCLI 附加调试器，并注入一段隐身脚本，替换 `window.Function`、`eval`、`Function.prototype.toString` 等；知乎的请求签名因此失败，登录时报错 10001（“客户端参数问题”）。`navigate` 会先断开调试器，只用普通的标签页跳转打开网址，页面不受影响。插件对这个登录窗口（会话 `site:<站点>-login`）**只发 `navigate` 和最后的 `close-window`**，不发 `exec`、`cdp` 或别的命令。你登录期间，每 3 秒做一次快速检查（`auth status --site <站点>`，走统一限流，不写状态），最多等 5 分钟：看到 cookie 后再用 `whoami` 确认并记下状态——确认了记为“可用（检查过）”，确认不了就记为“未确认”，下一次搜索会再确认；然后关掉登录窗口。5 分钟还没登录：关窗口，不改状态。**没有快速检查的站点**不轮询：窗口留给你，卡片提示“登完后点「检查」”，窗口在你再次点按钮或插件关闭时释放。profile 没连接（没打开那个 Chrome profile，或没装 OpenCLI Browser Bridge 扩展）时提示去打开它。这个按钮只在卡片里，不是服务方法，模型也调不到；它自己不占用量限流器的名额，每个 profile 同时只允许一个。
- **`loginSuggestions: { muted: [平台…] }`**：列在里面的平台不再给登录建议；卡片上每个平台旁的“不再提示”开关改的是同一项。

**`browser.loginPlan({ platform, scope? })`**（异步，最多等 800 毫秒读一次 daemon）返回这次搜索按什么顺序试哪些 profile：`candidates`（顺序即尝试顺序，每项 `id`、`label`、`opencliProfile?`、`implicit?`（`true` 即上面的 `@default`：没有 profile 服务该平台，只用于保留标签页和站点间隔，不检查、不上报），已知没连接的带 `skip: { reason: 'disconnected' }`，6 小时内搜索或检查确认过未登录的带 `skip: { reason: 'needs_login', since }`；“不知道”不算跳过，超过 6 小时会再试一次）、`mode`（`fixed` / `failover` / `single`，`single` = 这个平台没有策略）、`scope`（`source` 为 `user` / `model` / `none`，`profiles`，被忽略的 `ignored`）、`warm`（`warmTabs.enabled`）和有东西被忽略时的中文 `note`。连接状态：缓存冷了或超过 5 秒就先读一次 daemon（并发的计划共用同一次读取，最多等 800 毫秒）；超时或失败就用缓存里最多两分钟前的读数，再没有就当作“不知道”（不跳过）。

**`browser.siteTurn({ platform, profile, signal? })`** 先拿到再去调用 opencli：同一个 profile×站点一次只跑一个、先到先得，并保证两次开始之间的间隔；返回 `{ release(), waitedMs }`。`release()` 可重复调用；5 分钟没释放会被强制释放并记一条警告；等超过 60 秒以 `code: 'SITE_BUSY'` 失败；`signal` 取消时以 `AbortError` 失败，队列保持一致。
