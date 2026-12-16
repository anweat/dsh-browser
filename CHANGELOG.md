# 更新记录

[返回 README](README.md)

`@anweat/dsh-browser` 的版本记录，最新的在最前。每个版本写三件事：**兼容的 DSH 版本**、**改了什么**、**怎么升级**。日期是 git tag 的日期；没有 tag 的预发布版本不写日期。

当前版本的兼容性一览在 [README](README.md#兼容性)；peer 范围的写法与取舍见 [docs/dev/host-compat.md](docs/dev/host-compat.md)。

升级的通用步骤：

```bash
dsh plugin --profile <name> add @anweat/dsh-browser@<版本>
# 然后完整重启 profile（Web profile 关闭了 HMR；只刷新网页不会重新加载插件服务）
```

DSH Desktop 上的升级方式见 [README 的 Desktop 安装](README.md#安装)。

## 未发布

**新增（登录文件的登录状态、`loginHelp` 与 `authProfileView`，M3b）**：自有平台（Web Search Pro 里用登录文件 `authProfiles` 访问的站点）现在能把结果记进同一个 `login-status.json`，不需要任何声明。`reportLoginOutcome({ profile: 'auth:<登录文件 id>', platform, action: 'search' | 'read', outcome })`：只要那份登录文件存在、`platform` 匹配 `[a-z0-9_-]{1,32}` 就记；`read` 只对 `auth:` 开头的记录有效，OpenCLI profile 仍只有 `search`。`loginProfiles()` 新增可选的 `authLogins`（`{ id, platforms, status }[]`），设置卡片的登录状态里把它们显示在“登录文件 <名字>”下，每个平台一行（搜索和读取里较新的那条）。`loginHelp({ profile: 'auth:<登录文件 id>', platform, loginUrl?, domains? })` 返回 `{ platform, auth: true, loginUrl?, canOpenLogin: false, muted, saveLoginCommand? }`；只有给了 `loginUrl` 和 `domains`、且那份登录文件有 `storageStatePath` 时才有 `saveLoginCommand`（`node scripts/save-login.mjs --url <地址> --domains <d1,d2> <状态文件>`，脚本路径是相对的）。新增同步方法 `authProfileView(id)`，返回 `{ id, allowedDomains, hasStorageState }`，不含 cookie、文件内容和路径，没有这份登录文件时返回 `undefined`。用登录文件访问网站的把关没有变，仍由那份登录文件的 `allowedDomains` 限定。

**新增（`pacedBy: 'caller'`，M3b）**：`render`、`searchPage`、`searchResults` 新增选项 `pacedBy: 'caller'`，表示这次访问的节奏由调用方自己管。只有同时给了 `authProfile`、且网址的主机在那份登录文件的 `allowedDomains` 里才生效，否则忽略（照常走用量限流）。生效时：遇到 429 / 502 / 503 / 504 不再重试，第一次的响应直接交给调用方；跳过用量限流的按主机间隔（`minDelayMs`）、突发（`burst`）和冷却；仍占一个全局并发名额（`maxConcurrency`），2xx/3xx 仍会清掉该主机的失败计数，429 / 5xx 不记入主机冷却（退避由调用方负责）。生效时 `render` 的结果多一个 `status`（加载到的页面的 HTTP 状态；错误页照旧是返回、不是抛出；没生效时结果形状不变）。

**新增（搜前快速检查、登录帮助与“打开登录页”，M3a）**：`browser.loginProbe` 运行 `opencli auth status --site <站点>`（最多 10 秒），只读站点的关键 cookie，不打开站点页面、不存账号名；只有“未登录”会被记为“需要登录”（来源“快速检查”），“已登录”最多记为“未确认”，“可用”不降级。`loginPlan` 的候选新增 `probe` 标记。`browser.loginHelp` 返回登录页 / 注册页地址（内置表是常见地址，没有逐个核对，用新设置 `loginPages` 覆盖）。设置卡片每个平台新增“打开登录页”按钮：向 OpenCLI daemon 发一条 `navigate`，在那个 Chrome profile 的前台窗口打开登录页地址，之后**不再用 OpenCLI 控制这个页面**，密码由你自己填；没有登录页地址的平台改为提示添加。不用 `opencli <站点> login`，因为它会附加调试器并注入隐身脚本（替换 `Function`、`eval`、`Function.prototype.toString`），知乎的请求签名因此失败，登录时报 10001；插件对登录窗口只发 `navigate` 和最后的 `close-window`，不发 `exec` / `cdp`。等你登录期间每 3 秒做一次快速检查（不写状态），最多 5 分钟：看到 cookie 后用 `whoami` 确认（确认不了记为“未确认”），再关闭登录窗口；超时关窗口、不改状态；没有快速检查的站点不轮询，窗口留给你，登完点“检查”。新设置 `loginSuggestions.muted` 和卡片上的“不再提示”开关。按钮不是服务方法，模型调不到。

**变更（M3a：没配登录 profile 也保留标签页）**：保留标签页（`warmTabs`）、站点间隔（`siteRates`）和空闲释放原来只在 `loginPlan` 有候选时生效，没配 `loginProfiles` 的平台会退回一次性标签页：每次搜索都在 OpenCLI 自动化窗口里开一个新标签页再关掉。现在没有 profile 服务该平台、也没限定范围时，`loginPlan` 返回一个隐含候选 `{ id: '@default', label: 'OpenCLI 默认', implicit: true }`（不带 `--profile`），`siteTurn({ platform, profile: '@default' })` 可用，释放时发给 OpenCLI 默认 context（查不到 contextId 就不带）。`@default` 不会被 `loginProbe`、`loginCheck`、`loginHelp`、`openLogin`、`reportLoginOutcome` 接受，不写状态行，`loginProfiles()` 也不列出。限定了范围却没有匹配时仍不给隐含候选。macOS 上的发现：OpenCLI 扩展每次新建自动化窗口都会抢前台，复用已有窗口不会；建议把自动化窗口最小化而不是关掉。

**新增（OpenCLI 登录策略、范围、限频与保留标签页，M2）**：四个新的可选设置，都能在设置卡片的“OpenCLI 登录 profile”分组里改，写错的条目被丢弃并列入配置警告。`loginStrategies`（平台 → `mode: fixed | failover` 加 1–8 个 profile）：`fixed` 只用第一个，`failover` 按顺序试；**遇到验证码、风控或限流不会换 profile**（只有“没连接”“没登录”才换，换账号去躲风控不做；换的动作由 Web Search Pro 按计划执行，这里同样不提供）。`loginScope`：你设的默认范围，范围外的 profile 一次都不会进计划；你设了就以它为准、模型给的超出部分被忽略并附说明，没设才用模型给的。`siteRates`（平台 → `minIntervalMs`、可选 `maxIntervalMs`，0–600000）：同一 profile 搜同一站点时两次开始的最小间隔，没写的平台默认 2000–4000 毫秒，0/0 不限。`warmTabs`（`enabled` 默认开，`idleSeconds` 30–3600、默认 300）：保留标签页，空闲超时后向 OpenCLI daemon 发 `close-window` 释放 `site:<站点>` 会话，带上该 profile 的 contextId；插件关闭时全部释放，失败只记日志；OpenCLI 关闭时不发。`browser` 服务新增 `loginPlan({ platform, scope? })`（异步，最多等 800 毫秒读一次 daemon：候选按尝试顺序，已知没连接、或 6 小时内确认过未登录的候选带 `skip` 标记，并给出生效的范围和来源）和 `siteTurn({ platform, profile, signal? })`（同一 profile×站点一次一个、先到先得，按间隔规则排队；返回 `release()`，5 分钟没释放会被强制释放；等超过 60 秒报 `SITE_BUSY`）。类型从包入口导出；没配置这些设置时行为与 M1 一样。测试全部用假时钟和假 daemon，没有运行真实 `opencli`、没有连 daemon、没有打开浏览器。

**新增（OpenCLI 登录 profile，M1）**：新的可选设置 `loginProfiles`（名称 → `label`、`opencliProfile`、`platforms`；最多 16 个 profile、每个最多 50 个平台）和 `defaultLoginProfile`，让平台搜索按平台选择在哪个 Chrome profile（OpenCLI 的 `--profile`）里跑；两者都空时功能关闭，行为与以前完全一样。它与 `authProfiles`（storageState）无关，写错的条目被丢弃并列入配置警告。`browser` 服务新增 `loginProfiles()`（profile、连接状态、各平台最近的结果）、`loginProfileFor({ platform })` 和 `reportLoginOutcome({ profile, platform, action, outcome, code? })`，类型从包入口导出。结果记在数据目录的 `login-status.json`：只有状态、来源、时间和简短代码，**不含账号名、身份信息或 cookie**，原子写入、超过 2000 行丢最旧的、损坏的文件留作 `.bad`。连接状态只读地来自 OpenCLI daemon 的 `/status` 与 OpenCLI 自己的别名文件（OpenCLI 启用时才读，缓存 5 秒，不可达显示“不知道”）。设置卡片新增“OpenCLI 登录 profile”分组：编辑 profile 和默认 profile，状态列表里每个平台有一个“检查”按钮，**只有你点按钮才会运行**一次 `opencli whoami`（走限流，60 秒上限，只读登录标志，没有 `whoami` 的站点会说明、不改状态）；模型没有任何新动作。规则见 [OpenCLI 登录 profile](docs/guide/login-and-opencli.md#opencli-登录-profile)。测试全部用桩，没有运行真实 `opencli`、没有连 daemon、没有打开浏览器。

**修复（登录态回写）**：`persistState: true` 的回写不再用 context 的全量状态覆盖状态文件。此前一个文件存两个站点（文档允许）、profile 只授权其中一个时，一次搜索就会删光另一个站点的 cookie；站点偶尔答一次“请登录”并清 cookie 时，这个空状态会被写回，把有效登录弄丢；并发搜索又会从同一个一次性 refresh token 起步，吊销整个登录（本地实验：3 并发 × 3 轮只成功 1/9）。现在：关闭时只算“相对创建时基线改了什么”，合并进**此刻的**文件，域名之外的 cookie 和 origin 原样保留；render / snapshot / 搜索 / 脚本这类短操作对同一个状态文件独占（含取消与 60 秒上限，先于限流槽位取锁，所有出错路径都释放，交互会话不占锁）；平台搜索判为需要登录、验证码、被拦、限流、站点错误、网络错误或超时，render / snapshot 遇到 401 / 403 / 429 / 5xx、或登录页还删掉了 cookie，以及任何会删光基线全部 cookie 的短操作，都不写回；内容有变化时先留 `<文件>.bak`（0600，一代），没变化不写，文件损坏时不覆盖并报错；用 `storageState({ indexedDB: true })` 保存 IndexedDB（失败或超过 5 MiB 时退回，保留文件里已有的）。`runtime.status` 的 `authProfiles[].writeBack` 显示最近一次回写结果（`written` / `unchanged` / `skipped` 与原因 / `failed`，不含 cookie 名、值和路径）。规则见 [docs/guide/login-and-opencli.md](docs/guide/login-and-opencli.md#persiststate-怎么回写)。

**新增（`searchPage`）**：`browser.searchPage(url, spec, opts)` 返回平台搜索页的**状态**（`ok` / `empty` / `empty_unconfirmed` / `needs_login` / `captcha` / `blocked` / `rate_limited` / `site_error` / `network` / `timeout` / `contract_drift`），而不是一个说不清原因的空数组。判决是信号竞争而非固定睡眠：有结果且数量稳定就立刻 `ok`（轮询一直有请求的页面不再拖到 9 秒），结果永远优先，验证码 / 登录 / 明确的空要连续 1.2 秒才算数，导航和页脚的链接不当成列表，隐藏的密码框和页头里的“登录”二字不是登录信号。`PlatformSpec` 新增可选的 `emptySelector` / `loginSelector` / `captchaSelector`；`SearchPageState` / `SearchPageResult` 从包入口导出。`searchResults` 改为建在 `searchPage` 之上，公开行为不变（旧版 web-search-pro 照常使用）：规则包步骤、`opts.waitMs`、`opts.cookies`、20 条上限、条数不足时滚动一次都保留；3 秒后才渲染的列表现在能取到（此前被当成“空 / 需要登录”）。没有 `searchPage` 的旧版本服务上，调用方退回 `searchResults`。

**修复（登录态回写，Windows）**：在真实 Windows 11 上量到两个问题。一，状态文件的锁键用的是 JS 的 `fs.realpathSync`，它在 Windows 上不规范大小写和 8.3 短路径，同一个文件的几种写法得到不同的锁键，两个 profile 共用一个文件时会同时回写、吊销轮换中的 token；现在用 `fs.realpathSync.native`，文件还不存在时（目录的真实路径加文件名）在 Windows 上再统一大小写（macOS 上不折叠，卷可能区分大小写）。二，回写用一次 `renameSync` 换入新文件，Windows 上只要别的进程（杀毒、索引、读文件的程序）打开着目标文件就会报 EPERM / EBUSY / EACCES，实测对方只占 120 毫秒写入就失败，循环读取的进程让 60 次回写失败 3 次，刷新过的 token 就丢了。现在这三个错误码在 Windows 上带退避重试，总共最多约 2 秒；回写改为异步（`mergeIntoFile` 返回 Promise），重试期间仍持有该文件的写锁，所以并发的第二次回写排在后面、两份改动都进文件；`.bak` 走同一条路径。仍失败时临时文件被删除、旧文件和 `.bak` 原样保留，`writeBack` 记为 `failed`，原因写明“状态文件被别的程序打开着，刷新后的登录没有保存”；其他错误码（如磁盘满）不重试。服务 `close()` 会等待进行中的回写（包括页面自己关闭时后台发起的那一次），最长不超过重试时限。另外两个只在 Windows 失败的测试（0600 / 0700 权限断言）改为只在非 Windows 上断言。

**修复（`searchPage` 复核）**：判决的总时限从导航结束后起算，用量限流器的冷却等待不再吃掉它（此前一次 5xx 之后，下一次正常页面会等满 31 秒再被判 `empty_unconfirmed`）；冷却比时限更久时 `searchPage` 立即返回 `rate_limited` 并写明冷却（`searchResults` 仍照旧等待）。Cloudflare 挑战页（403、“Just a moment...”、“Verifying you are human”、`#challenge-*`、`cdn-cgi/challenge-platform`）判 `captcha` 而不是 `blocked`；“验证码登录 / 获取验证码 / 请输入验证码”和名字里带 captcha 的输入框、按钮属于短信登录，判 `needs_login`；“共找到 0 条结果”这类计数判 `empty`（不误中“共 10 条”“100 条”）；404、410 等其余 ≥ 400 状态判 `site_error`；文字信号只读正文，不读页头页脚；状态文件损坏时报 `dsh-browser: auth profile <id> login state file is not valid JSON and was left untouched`（不含路径），而不是 JSON 解析器的原始消息。

**新增（OpenCLI 1.8 和 2.x 都支持）**：支持范围 `>=1.8.0 <3`（optional peer 同），安装提示改为 `npm i -g @jackwener/opencli@2`；3.x 及以后仍拒绝，`opencli.status` / `opencli.catalog` / `opencli.run` 写明版本和这条命令，`opencliAvailable()` 读定位到的入口旁的 `package.json` 判断、不启动进程，`runtime.status` 有 `opencliVersion` / `opencliUnsupported`。`opencli.catalog` 能读 2.x 的分页信封 `{ok,data:{commands,total,nextOffset}}`：一页 100 条读完全部并缓存，某页失败、格式不对、翻页不前进或少于 `total` 都是错误而不是残缺目录；2.x 的条目没有参数，过滤后不超过 10 条时用 `<site> <name> --help -f json` 补上参数、`domain` 和 `example`（最多并发 3，按命令缓存，单条失败只是那一条没有参数）。2.x 把失败打成 stdout 上一行 JSON、退出码非零：`opencli.run` / `opencli.status` 现在在 `output` 之外给出 `error: {code, message, hint}`，成功信封原样透传。`opencli browser` 的会话写法分版本（1.8 位置参数，2.x `--session`），指南示例、`opencli.run` 的说明和 skill 参考都按 `opencliVersion` 区分，插件不改写参数。升级顺序、扩展 1.0.27 通用、不要混用两份 OpenCLI（1.8.8 的 CLI 会停掉别的版本的 daemon）见 [docs/guide/login-and-opencli.md](docs/guide/login-and-opencli.md#opencli-的安装与查找)。测试用两代真实输出裁剪成的夹具和两代假的 OpenCLI 包，没有运行任何站点命令。

**验证**：单元、端到端测试见 CI；隔离的 DSH `0.2.2-rc.4` 宿主里与 Web Search Pro 一起以 tgz 安装，opencli 1.8.8 与 2.0.3 各跑一次（不碰真实站点）。真实的 2.0.3 目录 1,291 条读全。2.0.3 的 daemon 与扩展 1.0.27 在真实 Chrome 上连通过（2026-11-25，直接跑 opencli）。没有验证：patchright 的 IndexedDB、Windows、多个 DSH 进程共用一个状态文件（锁只在进程内）。

## 0.2.3（2026-11-09）

**摘要**：0.2.3 让插件能在 DSH 0.2.2-rc.1（cordis 4.1）上完整使用，并补上 0.2.1-rc.5 的支持：peer 范围加了 0.2.2 线，设置卡片的 RPC 通道在 cordis 4.1 宿主上能正常挂载（此前卡片能渲染，但所有数据请求返回 405）。另有此前未发布的文档整理。**谁应该升级**：所有在 DSH 0.2.2-rc.1 上的用户，包括 Desktop（已发布的 `0.2.2` 的 peer 范围不含 0.2.2-rc.1，会被拒绝安装）；0.2.0 / 0.2.1 线宿主上功能不变，可按需升级。感谢 [#48](https://github.com/anweat/dsh-browser/pull/48)（@snailium）和 [#49](https://github.com/anweat/dsh-browser/issues/49)（@shuaigekda）。**已知限制**：0.2.2 正式版靠 rc.1 的验证放行，没有在真实宿主上跑过；没有在 Electron Desktop 上实测，也没有和模型会话一起测过。

**兼容**：新增实测 `dsh-v0.2.2-rc.1`（npm `@deepseek-ai/dsh@0.2.2-rc.1`，dist-tag `next`，cordis 4.1.0、schemastery 3.19.0，2026-11-05 验证）和 `dsh-v0.2.1-rc.5`（2026-10-30 验证）。peer 范围加第三段：DSH 包 `>=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-rc.1 <0.2.3-0`，Cordis `~4.0.4 || ~4.1.0`；`devDependencies` 升到 `0.2.2-rc.1` / cordis 4.1.0。起点是外部贡献 [#48](https://github.com/anweat/dsh-browser/pull/48)（@snailium，peer 与 devDependencies 改动原样保留作者署名）。**上界是 `<0.2.3-0`，所以 0.2.2 正式版也被放行，它靠 rc.1 的验证放行，没有在真实宿主上跑过。**

**修复**：设置卡片的 RPC 通道 `/dsh-browser-assets` 在 cordis 4.1 宿主（DSH 0.2.2-rc.1）上没有挂上。根因在宿主：`connection.rpc.handle` 内部读 `owner.webServer`（`rpc-host.ts`），owner 没有注入它，4.1 的检查会抛 `cannot get property "webServer" without inject`；异常出在 `ctx.inject` 回调里没有被报告，结果卡片能渲染，但提示词、策略、资产、运行状态的每个 `/dsh-browser-assets/*` 请求都返回 HTTP 405，页面上只显示“暂时读不到…”。现在改为经一个派生 Context 读 `connection` 服务：`connectionCtx.extend({ webServer: connectionCtx.get('webServer') })`，把已注入的 `webServer` 作为自有属性带上，再调 `rpc.handle`，`owner.webServer` 就能解析。**不依赖宿主的私有方法**，所有宿主（0.2.0 / 0.2.1 / 0.2.2 线）走同一条路径；挂载失败时仍在控制台警告并写明通道与原因。做法由 [#49](https://github.com/anweat/dsh-browser/issues/49)（@shuaigekda）提出并在 0.2.2-rc.1 上验证，这里在三个宿主上复验。PR #48 只验证到“激活、设置命名空间存在”，没有跑到这一步。细节见 [docs/dev/host-compat.md](docs/dev/host-compat.md#资产-rpc-通道dsh-browser-assets)。

**验证**：三个宿主（0.2.0-rc.2、0.2.1-rc.5、0.2.2-rc.1）上用 `pnpm pack` 的 tgz 走 `dsh plugin add file:` 安装闸门，没有配置的 entry 与有配置的 entry 各跑一次完整工具调用（`target.open` 本地页面、`observe.read`、`observe.screenshot`，以及一次 volatile 编辑后 `prompts` 立即生效且页面 session 不重启）；0.2.2-rc.1 的 Web 设置卡片渲染、保存一项、`cordis.patch.yml` 落盘与恢复，控制台 0 错误。`pnpm run verify`（464 项单测）与 `pnpm run test:e2e`（96 项）通过。记录见 [docs/validation/2026-11-09-dsh-0.2.2-public-api.md](docs/validation/2026-11-09-dsh-0.2.2-public-api.md)（公开 API 方案在三个宿主上的复验）、[docs/validation/2026-11-05-dsh-0.2.2.md](docs/validation/2026-11-05-dsh-0.2.2.md) 与 [docs/validation/2026-10-30-dsh-rc5.md](docs/validation/2026-10-30-dsh-rc5.md)。

**升级**：从 `0.2.2` 升级到 `0.2.3` 即可；0.2.2-rc.1 宿主不需要其他配置。

## 0.2.2（2026-10-28）

**兼容**：`dsh-v0.2.0-rc.2`，`dsh-v0.2.1-rc.2` / `rc.3` / `rc.4`。同时支持两条线：受管 peer `>=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0`，Cordis peer `~4.0.4`，`devDependencies` 锁在 `0.2.1-rc.3`，schemastery 3.18.5。**源码不为任何一个宿主版本改动**：在真实安装的 0.2.0-rc.2、0.2.1-rc.3、0.2.1-rc.4 宿主上都完成了干净安装、Web 设置卡片渲染与保存、skill 注册、资产 RPC、`tools/pre-execute` 审批钩子的验证（见 [docs/validation/2026-10-28-compat-dist.md](docs/validation/2026-10-28-compat-dist.md)）。0.2.0 线宿主此前只能用 `0.2.1`，现在也可以装 `0.2.2`。验证：typecheck、构建、peer 双解析模式检查、单测、真实 Chromium e2e 与 client bundle 检查全绿，三个宿主版本上分别做了干净安装与设置卡片保存。

**升级**：行为、配置键与审批规则与 `0.2.1` 相同；从 `0.2.1` 直接升级即可，不配置新键时行为不变（除下面的安装行为变化）。

- **设置界面重做**（用户反馈“文字和框体太多，不知道怎么配，没有注释”）：状态摘要 + 九个可折叠分组（默认只展开“常用”）+ 一直在视野里的保存条（“N 项未保存 / 放弃 / 保存”）；下拉、开关、数字加单位、chips、列表和弹窗取代了整页文本框。登录 profile、提示词、自动化资产都是“列表 + 编辑弹窗”，提示词弹窗左右对照“默认文本｜我的覆盖”。每个键都有注释：字段旁一句话 + `?` 里的长说明，properties 文本模式每个键前一行注释，示例配置与导出的提示词默认文本（新的带注释 YAML）同样如此。保存结构、`Config` schema 与运行时行为不变（`authProfiles` 现在也能在卡片里改，它在 schema 里本来就可写）。详见 [设置卡片](docs/guide/settings-card.md) 与 [配置参考](docs/guide/configuration.md)。
- **干净安装不再失败：OpenCLI 不再是依赖，改为可选并单独安装。** 旧版本把 `@jackwener/opencli` 列为 `dependencies`，它的 install 脚本（只做 shell 补全和清理测试文件）在新用户的 profile 里被 pnpm 11 拦下，`dsh plugin add` 以 `ERR_PNPM_IGNORED_BUILDS` 失败；更糟的是宿主只在“新增的依赖”上把插件加入 bundles，那次失败之后再 `add` 也不会补上，插件从来没有被启用。改成 `optionalDependencies` 没用（pnpm 11 仍然拦）。现在：包里没有 OpenCLI；`opencli.*` 动作在找到 OpenCLI 时照常工作（`PATH`、全局 npm 目录、nvm / fnm / Volta、profile 里自己装的、`DSH_BROWSER_OPENCLI`），找不到时返回带 `npm i -g @jackwener/opencli` 的说明；`runtime.status` 多了 `opencliSource` 与 `opencliInstallHint`，未安装不再是 `runtimeWarnings`。**已经在用内置 OpenCLI 的人**：升级后它会从 profile 里消失，如果你需要它，`npm i -g @jackwener/opencli` 并重启即可（已经全局装过的不用做任何事）。Web Search Pro 优先使用独立的 `opencli`，它的 `browser-opencli` 后备后端同样依赖这份安装。详见 [登录态复用与 OpenCLI](docs/guide/login-and-opencli.md)。
- **新用户第一次使用不再卡在“没有 Chromium”：** 默认 `channel: chromium` 在 Playwright 的 Chromium 没有下载过时，自动改用本机的 Google Chrome 或 Microsoft Edge（macOS、Windows、Linux 的常见安装位置；不下载、不联网）；都没有时，`runtime.status` 的 `browser.ready` 为 `false`，`browser.installAdvice`、启动失败的错误信息、`browser_index` 根视图、设置卡片的状态摘要都给出同一组可照做的选项（装 Chrome / Edge、`runtime.install`、终端命令、`executablePath`）。`runtime.status` 新增 `browser`（`ready`、`source`、`path`、`note`、`installAdvice`）与 `systemBrowsers`；`chromiumInstalled` 与 `chromiumExecutablePath` 照旧。显式配置的 `executablePath` / `channel` 永远照你写的用，不会被悄悄替换，写错了会点名是哪个设置错了。详见 [内核与依赖](docs/guide/runtime-and-dependencies.md)。
- 新增 context 创建期选项：配置键 `viewportMode` / `viewportWidth` / `viewportHeight` / `userAgent` / `locale` / `timezoneId` / `proxyServer` / `proxyBypass`，以及 `target.open` 的按次参数 `viewport` / `userAgent` / `locale` / `timezoneId` / `proxyServer`（见 [下载与上下文选项](docs/guide/downloads-and-context.md)）。
- 新增 `target.download` 与 `inspect.downloads`，以及配置 `downloadDir`、`downloadMaxBytes`（见同一篇）。新增 `target.download` / `inspect.downloads` 使动作总数从 34 变为 36。
- **嵌套写法不再被静默忽略**：配置里写 `viewport: {width, height}`、`proxy: {...}`、`contextOptions`、`download(s)` 会被忽略，并在 `runtime.status` 的 `runtimeWarnings` 里说明应使用哪些扁平键。**配置错误不会让插件加载失败**（否则设置卡片也会一起消失）：无效的值回退到默认并同样出现在 `runtimeWarnings`。
- 带 `proxyServer` 或 `userAgent` 的 `target.open` 在 `standard` / `autonomous` 下需要审批，`read-only` 拒绝，`unrestricted` 放行；`target.download` 与 `act.upload` 同档。
- 新增“策略覆盖层”：agent 可经 `inspect.policy` 与 `runtime.set_auth_profile` / `remove_auth_profile` / `set_usage_policy` / `reset_policy` 编辑限制类设置（authProfile 的域名、新建/删除，usagePolicy 限流项），不必用户手填。**`unrestricted` 下 agent 可自行放宽限制**，见 [策略覆盖层与风险](docs/guide/policy-overlay.md)。动作总数 36 变 41；新增配置 `allowPrivateHosts`（默认关）。

## 0.2.1（2026-10-05）

**兼容**：`dsh-v0.2.0-rc.2`（不变）。相对 `0.2.0` 的补丁版，DSH 基线与 peer 范围（`>=0.2.0-rc.2 <0.2.1-0`）不变，只含两项：

1. 参数无效的调用不再先弹审批：审批钩子先判断动作是否被当前 `automationMode` 禁用（禁用仍直接拒绝），再用与 `runAction` 相同的校验检查参数，无效则不询问，执行层再校验一次并返回带精简 schema 的 `INVALID_ARGS`，不执行任何页面动作；参数有效时的审批规则与理由不变。
2. “探索转草稿”（`draft_from_journal`）的指导文本补充。

不改动作、参数 schema 与审批规则。在 `0.2.0-rc.2` 上完成 337 项测试与 66 项真实浏览器 e2e。

**升级**：

- 从 `0.2.0` 直接升级即可，DSH 基线、peer 范围、动作、参数 schema、面向模型的文本与审批规则都没有变化，已保存的资产、配置与提示文本覆盖照常使用。
- 唯一的行为变化：参数无效的调用（例如 `act.select` 把 `values` 写成 `value`）不再先弹审批、等用户点“允许”之后才返回 `INVALID_ARGS`；现在直接返回 `INVALID_ARGS`（带精简 schema），页面没有任何改动，模型改对后只会询问一次。被当前 `automationMode` 禁用的动作仍直接拒绝。

## 0.2.0（2026-10-04）

**兼容**：`dsh-v0.2.0-rc.2`。第一个面向 DSH 桌面版 0.2.0 线的正式版，也是后续开发的基底。**只支持 `dsh-v0.2.0-rc.2` 这一条线**（peer `>=0.2.0-rc.2 <0.2.1-0`）：去掉为更旧宿主保留的兼容分支（`settings.register` 的 live scope 回退等），并去掉对 `settings` 服务的必需依赖（只声明 `inject: ['tools']`，没有 Settings 服务的组合里也能启动）；不改工具、动作、schema、文本与审批规则。在 `0.2.0-rc.2` 上完成 327 项测试、64 项真实浏览器 e2e 与 peer 双解析模式检查。旧宿主（0.1.7 线，`dsh-v0.1.7-rc.2`）继续使用 `0.1.17`。

**升级**（承接 `0.2.0-rc.1` 的体系变更，从 `0.1.x` 升上来的人一并阅读）：

- 旧的 `browser_open`、`browser_click` 等工具名不再注册。模型通过 `browser_index` 查看动作目录，再用 `browser_call` 执行，例如 `{"action":"act.click","args":{...}}`。需要一次性看到全部动作时，把 `toolSurface` 设为 `flat`。
- 其他插件或自定义提示词里如果写了旧工具名，需要同步修改。Web Search Pro 请使用提示词已更新的版本。
- 已保存的 recipe 和 userscript 资产照常可读、可运行；升级到 v2 用 `automation.develop` 的 `convert`，它只生成新草稿，不改原资产。
- 激活资产现在要求当前版本有通过的测试记录。旧资产加载时会自动补一条“旧版”记录。
- **声明了输入的资产，激活门槛提高了。** 新增策略项 `automationAssets.minInputSetsForActivation`（默认 2，范围 1–5）：带 `inputSchema` 或 `inputNames` 的资产，当前版本的通过凭据必须覆盖至少这么多组不同输入（`automation.develop` 的 `test` 传 `inputSets`；设置面板的“测试输入 JSON”填 2 到 5 个对象的数组），否则激活被拒绝，错误里写明原因。只用一组输入测试通过的 recipe 可能把那组输入写死，换一组就失败。没有输入的资产不受影响；升级前已通过测试的旧资产带“旧版”凭据，视为满足，不会因升级而无法激活。要恢复旧行为，把它设为 `1`。
- `BrowserService` 上供其他插件调用的方法（`render`、`snapshot`、`searchResults`、`opencli`、`close`）签名不变。
- **依赖范围收窄到 DSH 0.2.0 线。** peer 范围为 `>=0.2.0-rc.2 <0.2.1-0`（插件自身不再覆盖 `0.1.7-rc.2` 与 `0.2.0-rc.1`）。
- 先确认宿主是 `dsh-v0.2.0-rc.2`。宿主更旧时，`dsh plugin add` 会因 peer 不满足而拒绝，或在组装期点名报 `incompatible`；这类宿主继续使用 `0.1.17`。
- 工具、动作、参数 schema、文本与审批规则相对 `0.2.0-rc.1` 都没有变化，已保存的资产、配置与提示文本覆盖照常使用。
- 设置的保存与重启生效路径不变：在设置卡片保存后重启 profile 生效。
- 不再要求宿主提供 `settings` 服务：插件只声明 `inject: ['tools']`；有 Settings 服务时设置卡片照常显示，没有时按配置默认值运行。

## 0.2.0-rc.1（2026-10-04，预发布，仅作历史记录）

**兼容**：`dsh-v0.1.7-rc.2` ~ `dsh-v0.2.0-rc.2`。预发布通道 `@next` 不再用于安装。

**破坏性变更**：30 个 `browser_*` 工具改为 `browser_index` / `browser_call` 两个入口加动作目录（常驻约 325 token，原约 8.8k）；随包提供 `dsh-browser` skill；recipe v2、资产版本与激活保护、结构化观察、探索记录生成草稿、提示文本可配置。并入按 session 隔离浏览器状态（#36）与 dialog 竞态修复（#30）。在 `0.2.0-rc.2` 上完成 325 项测试、64 项真实浏览器 e2e 与真实 Web profile 验证。迁移说明见上面的 0.2.0。

## 0.1.17（2026-10-03）

**兼容**：`dsh-v0.1.7-rc.2` ~ `dsh-v0.2.0-rc.2`。peer 收口为“实测过的两条线”（上界 `<0.2.1-0`），DSH 运行时依赖由精确锁定改为范围声明（`^0.1.7-rc.2 || >=0.2.0-rc.1 <0.2.1-0`），使同一份包可装在 `0.1.7-rc.2` 与 `0.2.0-rc.2` 两代宿主上。在 `0.2.0-rc.2` 上完成 typecheck、构建、52 项测试与真实挂载验证；补充浏览器缓存路径配置说明，并新增 peer 双解析模式检查。旧的 `browser_*` 工具体系，**0.1.7 线宿主（`dsh-v0.1.7-rc.2`）请固定使用这一版**。

**升级**：Web Search Pro 与浏览器插件应同步升级；面向 `dsh-v0.1.7-rc.2` 不要混用仍声明旧 peer 的 Browser `0.1.15-alpha.2`；两者都升到 `0.1.17` 即可。

```bash
dsh plugin --profile web add @anweat/dsh-browser@0.1.17 dsh-web-search-pro@0.1.17
```

升级后完整停止并重启 Web profile，再调用 `runtime.status`、`opencli.status` 和 `web_backend_status`；仅刷新网页不会重新加载插件服务或 Web Search Pro 配置面板。尤其不要只升级 Web Search Pro：新的工具目录、Patchright 运行时和调用缓冲都来自浏览器插件。

## 0.1.15（2026-09-27）

**兼容**：`dsh-v0.1.7-rc.2`，精确锁定该宿主版本；组合安装、真实 Web profile 与设置持久化已验证。使用 DSH 新客户端分包：状态存储来自 `dsh-client-store`，设置契约来自 `dsh-client-ui-settings`，客户端 Context 来自 Cordis。npm 上 `0.1.15-alpha.2` 仍声明旧版 DSH peer，不能与本版混用。

## 0.1.12 及更早（2026-08-29 ~ 2026-09-09）

**兼容**：`dsh-v0.1.1-rc.2` 至 `dsh-v0.1.2-rc.1`。旧基线的维护版本；不与新插件混装。
