# 登录态复用与 OpenCLI

> 适用版本：`@anweat/dsh-browser` 0.3.2 ｜ [返回 README](../../README.md)

## 登录态复用

- `channel: chromium` + `storageStatePath` 指向一份 storageState JSON，即可用你已登录的身份抓受限页面。
- 新配置优先使用 `authProfiles`：按名称复用全局登录态，但必须用 `allowedDomains` 限域；默认只读，避免一次搜索意外改写 Cookie Vault。
- `target.open` 和 web-search-pro 的平台搜索可选择 `authProfile` / `rulePack`。`runtime.status` 只显示 profile 名称、域名和回写状态，不显示文件路径或 Cookie。
- RulePack 仍只允许有界动作；init script 必须是本地、SHA-256 固定且不超过 64KB。外部模型 JavaScript 使用独立的 UserScript 工具，不能冒充 RulePack；除 `unrestricted` 外需一次性审批。
- 生成登录态：`npx playwright codegen --save-storage=storageState.json`（或复用 `dsh-web-search-pro` 的 `scripts/save-login.mjs`），把产物路径填进 `storageStatePath`。
- opencli 的社交平台后端（小红书/推特/Reddit/IG/FB）仍需浏览器扩展 + 登录态在线，装好 opencli 也绕不开扩展。

## `persistState` 怎么回写

`persistState: true` 的 profile **只在 context 关闭时写盘**：`target.close`、最后一个页面关闭、context 重建、`maxSessions` 逐出、插件卸载，以及 render / snapshot / 搜索 / 脚本这类一次性 context 用完时。平时的动作不写盘，所以浏览器崩溃、进程被杀或直接退出时，上次写盘之后的变化会丢。

写的是**合并增量**，不是用 context 的全量状态覆盖文件：

- **多个会话共用一个 profile**：关闭时只把“这个 context 相对它载入时改了什么”合并进此刻的文件，所以两边新增的 cookie 和 localStorage 都在，与关闭顺序无关。
- **冲突**：两边都收到同一个 cookie 的新值时，后关闭的为准；先关闭的那个保存得慢、落在后面时也一样。先后按每个 cookie、每个 localStorage 键分别判断（删除也算），所以它只让出后关闭的会话真正改过的那几项，其余照常写入。删除、以及只更新有效期的变化，只在文件里仍是本 context 载入时的那个值时才生效；别的会话已经换掉或删掉它时，以文件里的为准，不会把旧值或已删的写回来。合并按单个 cookie 进行，不会识别账号：两个会话用同一个 profile 登录不同账号，得到的是混合状态，请分成两个 profile。
- **profile 域名之外**的 cookie 不写入；文件里原有的其他域名和过期条目原样保留。
- **IndexedDB 也保存**（给 token 放在 IndexedDB 里的站点用），按数据库合并：本 context 改过的整库写入，没改过的保留文件里的。总量超过 5 MiB、或某个库无法序列化时，这一次不采集 IndexedDB，文件里原有的库不动，cookie 和 localStorage 照常保存。
- **一次性操作按状态文件排队**：render、snapshot、平台搜索、脚本和隔离配方用同一个 `persistState` 文件时依次执行（爬取不带任何登录，不参加），后一个载入的是前一个保存的结果。否则同一个一次性 token 会被用两次，有的站点会因此注销整个登录。两个 profile 用不同写法指向同一个文件也算同一个。最多等 60 秒，超时报错，错误的 `code` 是 `RATE_LIMITED`，什么都没执行；取消或超时只退出自己的位置。只读 profile 和不用 profile 的调用不排队。
- **一次性操作看站点的应答决定写什么**。每次主文档应答到达时就记下来，包括脚本、配方步骤和页面自己发起的跳转；几次应答不一致时取最严格的，后面的正常页面、页面上有结果、操作随后失败或被取消，都不会放宽它：
  - 登录没被接受：什么都不写，`writeBack` 记 `skipped` 和原因。包括状态 401、403；搜索页判为 `needs_login`、`captcha`、`blocked`；页面被带到了登录地址（路径或主机名像 `/login`、`/signin`、`passport.` 这类，而你请求的不是登录地址）并停在那里；页面是登录或验证码页，而且 context 丢了 cookie。
  - 临时故障：状态 429、5xx；搜索页判为 `rate_limited`、`site_error`、`network`、`timeout`；操作中途失败、被取消，或隔离配方没有跑完。新增和换发的值照常写入，丢掉的 cookie 不从文件里删。站点可能在出错之前已经换发了 token，这时旧的已经作废。IndexedDB 的库按记录的键核对，文件里的旧记录都还在才换成新的；少了一条，或者认不出键，就保留文件里的库。
  - 其他情况照上面的规则保存。**页面上只是有登录框、没有丢 cookie 时按正常应答处理**，站点若在这种页面上把登录 cookie 换成匿名值，会被写入，上一版在 `.bak` 里。被带到登录页、在那里登录成功又回到站点的配方，会保存新的登录。
  - 弹出窗口的应答只在登录档案覆盖它的主机时才算。交互会话（`target.open`、`target.download` 等）不分这几类，照上面的规则保存。
- **空态保护**：文件里还有可用的 cookie（未过期、值非空）时，下面两种情况保留文件里的全部 cookie：正在关闭的 context 一个可用的都不剩；或者合并完文件里一个都不剩（例如两个会话各删了一部分）。这时 localStorage 也只加入文件里还没有的键，不删除、不改写已有的，因为退出登录往往会同时清掉它们。因此在页面上退出登录不会清掉保存的登录态；**要真正清除，请删除状态文件和它的 `.bak`**（先关掉正在用它的会话）。站点退出时若还留着统计类 cookie，就不算空态，退出会照常写入，这时靠备份找回。
- **备份**：内容有变化时，原文件存成 `<状态文件>.bak`（只留上一版，权限与主文件同为 `0600`）。恢复就是把 `.bak` 复制回去。主文件和备份要么都换，要么都不动：主文件换不掉时，原来的备份不受影响；备份换不掉时，主文件退回原样。只有连退回也失败，才会在旁边留下一个 `.bak.tmp-…` 文件，里面是上一版。
- **格式检查**：文件不是合法 JSON，或者 `cookies`、`origins` 等字段写了但类型不对（包括 `null`）时，载入和回写都会拒绝，文件和备份都不动。
- **看结果**：`runtime.status` 的 `authProfiles[].writeBack` 是本进程最近一次回写的结果：`written`、`unchanged`、`kept`（触发了空态保护，cookie 没动）`skipped`（站点没接受登录，什么都没写，带原因）或 `failed`（带原因：写不进去、浏览器没有返回状态、关闭浏览器前没存完），不含 cookie 名、值或路径。`target.close` 写失败会报错；逐出时写失败不影响别的会话，只在这里看得到。

被逐出或刚关闭的会话还在写盘时，再次打开同一个 profile 会等它写完（最多 5 秒）。等待期间这个会话自己又被 `maxSessions` 挤掉，或者插件被卸载，打开会报错并且不留下页面，重新打开即可。插件卸载（`service.close()`）最多等 10 秒，没存完的登录态记为 `failed`，`service.close()` 也会报错，而且这份保存就此作废，之后不会再写文件或改状态。存好了、只是 context 关得慢的不算失败。正在使用的一次性 context（render、脚本等）也会保存。插件卸载时在控制台写一行警告，只含 profile 名和原因。多个**进程**共用一个状态文件时没有跨进程锁，两边若在同一瞬间写，仍可能丢一方的变化。

## 使用 AuthProfile 前要知道的

- **明文凭据**：状态文件和 `.bak` 都是明文 JSON，拿到它就等于拿到登录。写出的文件权限是 `0600`，但在 Windows 上这不构成访问控制，请用系统 ACL 保护所在目录；不要提交到仓库，也不要放进同步盘。不用了就两个都删掉。
- **存了哪些东西**：cookie（含 HttpOnly）、localStorage 和 IndexedDB（`persistState` 回写时采集，限制见上）。**不含** sessionStorage、Service Worker、只在页面内存里的登录值；登录信息只放在这些地方的站点，不能靠 AuthProfile 恢复。
- **过期 cookie 不会载入**：浏览器创建 context 时直接丢掉它们，页面和服务器都看不到，所以看起来像“登录丢了”。插件回写时把它们留在文件里，但它们不是有效登录。把 `expires` 改成 `-1` 只会让浏览器把它当会话 cookie 收下，并不延长有效期，服务器仍可能拒绝。
- **父域 cookie**：登录 cookie 常设在父域（`.example.com`）。`allowedDomains` 只写 `www.example.com` 会把它们静默滤掉，要写 `example.com`。代价是匹配按后缀：写了父域，它的**所有**子域都能用这份登录态，包括别人托管内容的子域。
- **`defaultAuthProfile` 对整个实例生效**：每个没有指名 profile 的会话都会用它，不只是某一个会话。多个会话各用各的登录时不要设它，在 `target.open` 里逐次指名。
- **交互会话不参加排队**：它是长期打开的，和一次性操作同时用一个 profile 时，仍可能两边用到同一个一次性 token，站点可能因此注销登录。这类站点请先 `target.close` 再搜索或渲染，或者分成两个 profile。两个 dsh 进程共用一个文件时也不排队。
- **临时故障时换来的值分不出好坏**：站点在出错的应答里把登录 cookie 换成匿名值，和正常换发 token 看起来一样，会被写入。上一版在 `.bak` 里。
- **已登录的临时会话转不成 AuthProfile**：没有导出当前 context 登录态的动作。要持久化，就用 `persistState` 的 profile 重新打开并登录一次。

## 不写 `authProfile` 时用哪个

| 情况 | 用哪个 profile |
|---|---|
| 会话还没有 context | `defaultAuthProfile`（没设就没有） |
| 还没有页面时先调用了不带 URL 的动作（如 `observe.read`） | 同上。空白页没有域名可查，先载入 profile；第一次 `target.open` 再检查域名，不允许就拒绝（`POLICY_DENIED`） |
| 会话已有 context，目标域名在它的 profile 允许范围内 | 沿用，不重建 |
| 会话已有 context，目标域名**不在**允许范围内 | 登录态不跟过去：先按上面的规则保存，再关闭旧 context，按“还没有 context”处理。结果里 `contextRebuilt.changed` 含 `authProfile`，`note` 写明原因；若 `defaultAuthProfile` 也不允许该域名，则拒绝，当前页面不动 |

`rulePack` 同理：省略就沿用，目标域名不匹配时不带过去。显式写了 `authProfile` / `rulePack` 而不允许该域名时直接拒绝，当前页面不动。想在同一个域名上去掉 profile，先 `target.close`。

**配方（recipe）里的 `goto`**：一个配方从头到尾用同一个 context，登录态和规则包不能中途换掉，所以 `goto` 只能去两者都允许的域名。超出时这一步失败（`POLICY_DENIED`），不发请求；被重定向到范围外时在落地后停下，不执行规则包的步骤。省略 `authProfile` / `rulePack` 时，沿用的条件是它覆盖起始 URL 和**所有** `goto` 的域名，否则按上表“不在允许范围内”处理，从干净的 context 开始。需要跨站的配方，请让 profile 的 `allowedDomains` 和规则包的 `matches` 覆盖这些域名，或者拆成几个配方。

**规则包的步骤**只在页面当前域名匹配时执行，每一步之前都会检查：`target.open` 等被重定向到别处时不执行，某一步点击后离开了匹配的域名，后面的步骤也不再执行。`initScriptPath` 的脚本不同，它属于整个 context，重定向或点击去到的其他站点也会运行它，需要限制时请在脚本里自己判断 `location.hostname`。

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

判决是几个信号之间的**竞争**，不是固定睡眠：约每 150 ms 读一次页面；有结果且连续两次数量相同就是 `ok`，结果永远优先（哪怕同时有登录框）；验证码、登录、明确的“没有结果”要连续出现 1.2 秒才算数；`contract_drift` 至少 4 秒后、DOM 节点数 1 秒没变才判，导航、页脚、侧栏里的链接不算列表；到总时限（默认 12 秒，`opts.timeoutMs`）仍无信号就是 `empty_unconfirmed`，有结果但数量一直在变就按当时读到的给 `ok`。`state` 以结果优先，和是否保存登录态是两回事：403 页面上有结果时 `state` 是 `ok`，登录文件仍然不写（见[上文](#persiststate-怎么回写)）。页面信号只看**可见**元素（隐藏的密码框不是登录信号），页头里的“登录”二字也不是。`PlatformSpec` 可选带 `emptySelector` / `loginSelector` / `captchaSelector`，站点自己的标记优先于通用判断。`detail` 是一句英文依据，不含 cookie、token 或页面正文；`finalUrl` 只有协议、主机、端口和路径（见[服务接口](service-and-sessions.md)）。

补充规则：总时限（`opts.timeoutMs`）从**导航结束后**起算，用量限流器让导航等待的时间不计入；导航本身另有上限。限流器因更早的 429 / 5xx 要把这个主机再压住比 `timeoutMs` 更久时，`searchPage` 立即返回 `rate_limited`（`detail` 写明剩余冷却），不去睡；`searchResults` 仍然等待。除 401 / 403 / 429 外，主文档状态 ≥ 400（404、410……）一律按 `site_error` 处理，排在“没有结果”之前。“人机验证”只认真正的验证措辞（滑块、拼图、“Verifying you are human”、Cloudflare 挑战页）；“验证码登录 / 获取验证码 / 请输入验证码”是短信登录，判 `needs_login`，名字里带 captcha 的输入框和按钮也不算验证码。“共找到 0 条结果”这类计数算 `empty`。文字信号只读页面自己的正文（去掉 header / nav / footer / aside），页头链接或页脚一行字不会决定结论。

取消（`signal`）和配置错误（未知 profile、域名不允许）照旧抛出，站点与网络造成的失败一律是状态。`searchResults` 现在建在 `searchPage` 之上，签名和返回形状不变：返回条目（没有就是空数组），`network` / `timeout` 仍抛 `browser platform search failed for …`；规则包步骤、`opts.waitMs`、`opts.cookies`、20 条上限都保留。**等待方式变了**：以前固定等网络空闲（最多 8 秒）、滚动一次、再等 0.8 秒后读一次；现在按上面的判断轮询，数量稳定就返回，只在条数不足时滚动一次。结果分批出现、中间停顿较长的页面，可能比以前少拿几条；出现得晚的页面则能等到总时限。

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

可选。OpenCLI 通过 Browser Bridge 扩展驱动你的 Chrome，每个装了扩展的 Chrome profile 就是一个 OpenCLI profile（有 contextId，可起别名）。配置 `loginProfiles` 后，平台搜索（Web Search Pro）可以按平台选择在哪个 Chrome profile 里跑，而不是总用 OpenCLI 的默认 profile。`loginProfiles` 和 `defaultLoginProfile` 都为空时，不选 profile，也没有状态和检查；**仍然生效的**有：同一站点的搜索间隔和保留标签页（对 OpenCLI 的默认 profile，见下面的 `siteRates`、`warmTabs`）、`loginHelp` 的登录地址、自有平台在登录文件名下的状态（`auth:`），以及和登录 profile 无关的变化（见 [CHANGELOG](../../CHANGELOG.md)）。它与 `authProfiles`（Playwright storageState 文件）是两回事：这里只记 OpenCLI 的 profile 名，登录留在你的 Chrome 里。

每个 profile 有显示名、可选的 `opencliProfile`（别名或 contextId，传给 `opencli --profile`）和已登录的平台列表。给平台选 profile 的规则（`browser.loginProfileFor({ platform })`）：只有一个 profile 列了该平台就用它；有多个就用默认 profile（不在其中则取名称排第一的）；都没列就用默认 profile；没配任何 profile 则没有结果。写错的条目会被丢弃并出现在“需要注意”的配置警告里，不会让插件起不来。

**状态**：平台搜索把结果报给 `browser.reportLoginOutcome(...)`，插件把“可用 / 需要登录 / 未确认 / 被拦”连同时间记在数据目录的 `login-status.json` 里，设置卡片里显示。文件里只有状态、来源（搜索 / 检查）、时间和一个简短的错误代码，**没有账号名、身份信息或 cookie**；超过 2000 行丢最旧的，文件损坏时从空开始并把坏文件留作 `.bad`。连接状态是只读地问 OpenCLI daemon（`127.0.0.1:19825/status`）和读 OpenCLI 自己的别名文件得到的，daemon 不可达时显示“连接未知”；这只在 OpenCLI 启用时进行。

**检查**：设置卡片里每个平台的“检查”按钮会运行一次 `opencli [--profile X] <平台> whoami -f json`（走与其他 OpenCLI 调用相同的限流，60 秒上限），只读取是否已登录，别的字段一律丢弃。**只有你点按钮才会检查**，模型没有对应的动作，也不会因此访问站点。没有 `whoami` 的站点会告诉你“不能在这里检查”，不改变状态；Chrome profile 没连上会说明哪个 profile 没连上。

### 策略、范围、限频与保留标签页（M2）

四个可选设置，都在设置卡片的同一个分组里改。都不写时按上面的规则选 profile，`siteRates` 和 `warmTabs` 用默认值。

- **`loginStrategies`**：`{ <平台>: { mode: 'fixed' | 'failover', profiles: [名称…] } }`（1–8 个已有的 profile 名称，不存在的名称被丢弃并警告）。`fixed` 只用列出的第一个；`failover` 按顺序试。没写策略的平台照上面的规则选一个 profile。**遇到验证码、风控或限流时不会换下一个 profile**：这样换账号等于绕开站点的保护，不做。只有 profile 没连接、或者没登录，才换下一个；换的动作由调用方（Web Search Pro）按 `loginPlan` 执行，本插件不替它换。目前只管搜索。
- **`loginScope`**：你设的默认范围（profile 名称列表，留空 = 不限定）。你设了它，就只在其中选 profile：策略里落在范围内的排在前面，范围内没有策略命中时按范围里的顺序（`fixed` 和没写策略的平台只取第一个）；范围外的 profile 一次都不会出现在计划里。模型传来的范围超出你的范围时，超出的部分被忽略并附说明；你没设时才用模型给的范围。不存在的名称被忽略；**一个存在的都没有时，这次搜索停止**，不会退回默认 profile：计划里只有一个带 `missing: true` 和 `skip` 的候选，搜索报错并说明范围里的 profile 不存在。
- **`siteRates`**：`{ <平台>: { minIntervalMs, maxIntervalMs? } }`，毫秒，0–600000，最大不能小于最小，省略最大就等于最小。同一个 profile 搜同一站点时，**两次开始之间**至少隔这么久（在最小和最大之间随机取）。没写的平台默认 2000–4000；0 和 0 表示这个平台不限。排队等超过 60 秒会报 `SITE_BUSY`。
- **`warmTabs`**：`{ enabled（默认开）, idleSeconds（30–3600，默认 300） }`。搜索时用 OpenCLI 的 `--site-session persistent` 保留该站点的标签页；一个 profile×站点空闲超过 `idleSeconds`，就向 OpenCLI daemon 发 `close-window` 释放 `site:<站点>` 会话（带上打开它时的 contextId：之后改了 `loginProfiles` 或别名，仍在原来的 Chrome profile 里释放；默认 profile 查不到时不带）。正在搜索的会话不会被释放；插件关闭时全部释放；释放失败只记日志，不报错。OpenCLI 关闭或 `enabled` 为 false 时不发。
  **没配登录 profile 的平台也适用**：没有任何 profile 服务这个平台、也没限定范围时，`loginPlan` 给出一个隐含候选 `{ id: '@default', label: 'OpenCLI 默认', implicit: true }`（不带 `--profile`，用 OpenCLI 自己的默认 Chrome profile）。调用方照常用它取 `siteTurn`，于是保留标签页、站点间隔和空闲释放都照样生效；contextId 按使用时的 OpenCLI 默认 profile 查，查不到就不带，由 daemon 用默认。`@default` 只用于这三件事：不会被 `loginProbe`、`loginCheck`、`loginHelp`、`openLogin` 接受，不写状态行，也不出现在 `loginProfiles()` 里。限定了范围（`loginScope` 或模型给的范围）时不给隐含候选。macOS 上的发现：OpenCLI 扩展每次新建自动化窗口都会抢前台，复用已有窗口则不抢；一次性标签页还会让标签页不停开关。所以建议把自动化窗口最小化而不是关掉，让保留的标签页复用它。

### 搜前快速检查、登录帮助与“打开登录页”（M3a）

- **快速检查 `browser.loginProbe({ profile, platform, signal? })`**：运行 `opencli [--profile X] auth status --site <站点> -f json --timeout 8`（走统一限流，总共最多 10 秒）。它只读站点的关键 cookie，**不打开站点页面**，也不读、不存账号名。只有“未登录”是有把握的结论：状态记为“需要登录”，来源显示“快速检查”。“已登录”只说明 cookie 还在：已经是“可用”的不降级，其余记为“未确认”。站点没有快速检查时返回 `unsupported`，这次运行里不再对该站点检查；profile 没连接返回 `not_connected`，不改状态。模型没有对应的动作，只有 Web Search Pro 调用。
- **`loginPlan` 的 `probe` 标记**：候选带 `probe: true` 表示该先快速检查：没有记录；或状态为“不知道/未确认”且 30 分钟内没检查过；或“需要登录”已超过 6 小时（此时不再整段跳过，先便宜地问一次）。24 小时内搜索成功过的不检查；被跳过的候选不检查。
- **`browser.loginHelp({ profile?, platform })`**（同步）：返回登录页和注册页地址、建议的 profile、设置卡片能不能替你打开登录页（`canOpenLogin`）、你有没有对这个平台设“不再提示”（`muted`）。内置地址是常见地址，**没有逐个打开核对**，站点改版后用 `loginPages` 覆盖：`{ <平台>: { loginUrl?, registerUrl? } }`，只接受 https、每项最多 300 个字符，写错的一项被丢弃并警告。
- **“打开登录页”按钮**（设置卡片，每个平台一个，有登录页地址且 OpenCLI 启用时显示）：向 OpenCLI daemon 发一条 `navigate`，在那个 Chrome profile 的**前台窗口**打开该平台的登录页地址（内置地址或你在 `loginPages` 里设的），然后**不再控制这个页面**：账号和密码由你自己填。**为什么不用 `opencli <站点> login`**：它打开页面后会让 OpenCLI 附加调试器，并注入一段隐身脚本，替换 `window.Function`、`eval`、`Function.prototype.toString` 等；知乎的请求签名因此失败，登录时报错 10001（“客户端参数问题”）。`navigate` 会先断开调试器，只用普通的标签页跳转打开网址，页面不受影响。插件对这个登录窗口（会话 `site:<站点>-login`）**只发 `navigate` 和最后的 `close-window`**，不发 `exec`、`cdp` 或别的命令。你登录期间，每 3 秒做一次快速检查（`auth status --site <站点>`，走统一限流，不写状态），最多等 5 分钟：看到 cookie 后再用 `whoami` 确认并记下状态——确认了记为“可用（检查过）”，确认不了就记为“未确认”，下一次搜索会再确认，然后关掉登录窗口；`whoami` 明确说没登录（常见于旧 cookie 还在）就记为“需要登录”，窗口留着，登完后点「检查」。5 分钟还没登录：关窗口，不改状态。**没有快速检查的站点**不轮询：窗口留给你，卡片提示“登完后点「检查」”，窗口在插件关闭时释放。profile 没连接（没打开那个 Chrome profile，或没装 OpenCLI Browser Bridge 扩展）时提示去打开它。模型触发不了它：没有对应的动作，服务上也没有公开的方法，入口只给设置卡片用。这不是安全边界：同一进程里的其他插件有意去找，仍然能调到。它自己不占用量限流器的名额，每个 profile 同时只允许一个。
- **`loginSuggestions: { muted: [平台…] }`**：列在里面的平台不再给登录建议；卡片上每个平台旁的“不再提示”开关改的是同一项。

**`browser.loginPlan({ platform, scope? })`**（异步，最多等 800 毫秒读一次 daemon）返回这次搜索按什么顺序试哪些 profile：`candidates`（顺序即尝试顺序，每项 `id`、`label`、`opencliProfile?`、`implicit?`（`true` 即上面的 `@default`：没有 profile 服务该平台，只用于保留标签页和站点间隔，不检查、不上报），范围里一个 profile 都不存在时唯一的候选带 `missing: true`；已知没连接的带 `skip: { reason: 'disconnected' }`，6 小时内搜索或检查确认过未登录的带 `skip: { reason: 'needs_login', since }`；“不知道”不算跳过，超过 6 小时会再试一次）、`mode`（`fixed` / `failover` / `single`，`single` = 这个平台没有策略）、`scope`（`source` 为 `user` / `model` / `none`，`profiles`，被忽略的 `ignored`）、`warm`（`warmTabs.enabled`）和有东西被忽略时的中文 `note`。连接状态：缓存冷了或超过 5 秒就先读一次 daemon（并发的计划共用同一次读取，最多等 800 毫秒）；超时或失败就用缓存里最多两分钟前的读数，再没有就当作“不知道”（不跳过）。计划按等待结束时的设置给出。

**`browser.siteTurn({ platform, profile, signal? })`** 先拿到再去调用 opencli：同一个 profile×站点一次只跑一个、先到先得，并保证两次开始之间的间隔；返回 `{ release(), waitedMs }`。`release()` 可重复调用；5 分钟没释放会被强制释放并记一条警告；等超过 60 秒以 `code: 'SITE_BUSY'` 失败；`signal` 取消时以 `AbortError` 失败，队列保持一致。

### 自有平台：用登录文件访问的站点（M3b）

自有平台在 Web Search Pro 里定义，用的是 `authProfiles` 的登录文件，不经过 OpenCLI。能带登录访问哪些域名，仍由那份登录文件的 `allowedDomains` 决定。

- **状态**：`browser.reportLoginOutcome({ profile: 'auth:<登录文件 id>', platform, action: 'search' | 'read', outcome })` 把结果记进同一个 `login-status.json`，前提是那份登录文件存在。设置卡片显示在“登录文件 <名字>”下。
- **登录帮助**：`browser.loginHelp({ profile: 'auth:<登录文件 id>', platform, loginUrl?, domains? })` 没有打开登录页的按钮。给了 `loginUrl` 和 `domains`、且登录文件配了 `storageStatePath` 时，返回重新保存登录文件的命令 `saveLoginCommand`，命令里含状态文件路径。
- **`browser.authProfileView(id)`**（同步）：返回 `{ id, allowedDomains, hasStorageState }`。`hasStorageState` 表示配置了状态文件路径，不表示文件已经存在。不返回 cookie、文件内容或路径。
- **`pacedBy: 'caller'`**（`render`、`snapshot`、`searchPage`、`searchResults` 的选项；`snapshot` 是对原 M3b 契约的补充）：访问节奏由调用方管。只有同时给了 `authProfile`、且网址主机在它的 `allowedDomains` 里才生效，否则忽略。生效时不重试 429 / 5xx，不加按主机的间隔、突发和冷却，仍占一个全局并发名额；`render` 的结果多一个 `status`（HTTP 状态，跳转后属于[跳到的主机](service-and-sessions.md)），其余方法的返回形状不变。页面跳转到 `allowedDomains` 之外时不沿用：从那次响应起，重试和冷却照常。登录文件开了 `persistState` 时，这些访问仍按状态文件逐个执行（见[上文](#persiststate-怎么回写)），调用方设的并发数不会生效。
