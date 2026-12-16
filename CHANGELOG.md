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

**摘要**：补上原定随 0.3.0 发布的内容：搜索页带状态判断、OpenCLI 2.x、登录档案按平台管理和登录策略。`engines.dsh` 和 DSH peer 范围不变。

**行为变化（升级前先看）**：

| 场景 | 0.3.2 | 现在 |
|---|---|---|
| 几个一次性操作（render、snapshot、搜索、脚本、隔离配方）同时用一个 `persistState` 文件 | 并行，各自载入同一份登录态 | 按文件排队，后一个用前一个保存的结果；最多等 60 秒，超时报 `RATE_LIMITED` |
| 一次性操作时站点不接受登录：401、403、被带到登录地址、搜索页判为登录或验证码或被拦截、登录或验证码页而且丢了 cookie | 照常保存，可能存下匿名状态 | 什么都不写，`writeBack` 记 `skipped` 和原因。中途任何一次主文档应答是这样就算，后面正常也不写。页面上只是有登录框、没丢 cookie 的照常保存 |
| 一次性操作遇到临时故障（429、5xx、超时、断网），或没有跑完 | 照常保存，丢掉的 cookie 也从文件里删 | 新换发的值照常保存，丢掉的不删 |
| `searchResults` 的等待 | 等网络空闲（最多 8 秒）、滚动一次、再等 0.8 秒后读一次 | 约每 150 毫秒判断一次，条数稳定就返回，条数不足才滚动；最多等 12 秒。分批出现的结果可能少拿几条 |
| 跳转到别的主机后遇到 429 / 5xx | 冷却最初请求的主机 | 冷却给出这个应答的主机 |
| 页面脚本卡死 | 读取页面可能一直等 | 30 秒后报错 |
| 登录信息放在 IndexedDB 里 | 不采集 | `persistState` 回写时采集，按数据库合并，上限 5 MiB |
| 可选 peer `@jackwener/opencli` | 只支持 1.x | `>=1.8.0 <3` |
| 装了 OpenCLI 3.x | 不检查版本，照常运行 | `opencli.*` 拒绝运行，说明支持的版本 |
| OpenCLI 2.x 的输出 | 失败只有原样的 `output`；`opencli.catalog` 读不了 2.x 的分页目录 | 失败另给 `error: { code, message, hint }`；目录读完全部分页，条目没有 strategy，匹配不超过 10 条时才带参数 |
| 通过搜索插件用 OpenCLI 搜索，没配 `loginProfiles` | 不限间隔，每次新开标签页 | 同一站点两次开始至少间隔 2–4 秒，标签页保留到空闲 300 秒。用 `siteRates`、`warmTabs` 改 |

没配 `loginProfiles` 时，上面各项同样生效；登录地址（`loginHelp`）和自有平台在登录文件名下的状态（`auth:`）也不依赖它。

**改了什么**

- **错误码 `RATE_LIMITED`**：同一份登录文件被其他操作占用太久，什么都没执行。
- **`searchPage`**：和 `searchResults` 用同一套抓取，另外返回 `state`（`ok` / `empty` / `empty_unconfirmed` / `needs_login` / `captcha` / `blocked` / `rate_limited` / `site_error` / `network` / `timeout` / `contract_drift`）、状态码和原因，不再把登录页当成“没有结果”。
- **OpenCLI 1.8 和 2.x 都支持**；`runtime.status` 显示 `opencliVersion`，装了不支持的版本时给出 `opencliUnsupported`，`browser_index` 也会提示；standalone 入口同样。
- **OpenCLI 登录 profile**（`loginProfiles` / `defaultLoginProfile`，默认空，即关闭）：声明哪个 Chrome profile 登录了哪些平台，Web Search Pro 的平台搜索按平台选用。设置卡片显示连接状态和每个平台上次的结果，可手动检查一个平台。只存状态和时间，不存账号信息。
- **登录策略**（`loginStrategies` / `loginScope` / `siteRates` / `warmTabs`）：平台可固定用一个登录 profile，或按顺序换下一个（只在未连接、未登录时换，遇到验证码、风控、限流不换）；同一 profile 在同一站点的搜索逐个执行，两次开始至少间隔 2–4 秒；搜索保留的标签页空闲 300 秒后关闭。没有配置 `loginProfiles` 时，保留标签页和搜索间隔对 OpenCLI 的默认 profile 起作用。`loginScope` 里的 profile 一个都不存在时搜索停止，不退回默认 profile。
- **搜前快速检查和登录帮助**：`loginProbe` 用 `opencli auth status` 看关键 cookie，不打开站点；`loginHelp` 给出登录页和注册页地址（内置表没有逐个核对，可用 `loginPages` 覆盖）。设置卡片上可以打开登录页、对某个平台设“不再提示”（`loginSuggestions.muted`）。打开登录页只是在对应的 Chrome profile 里打开网址，账号密码由你自己填；模型触发不了这个按钮。
- **自有平台（用登录文件访问的站点）**：搜索和读取的结果可以记在登录文件名下（`reportLoginOutcome({ profile: 'auth:<登录文件>', … })`），设置卡片里显示；`loginHelp` 给出重新保存登录文件的命令；`authProfileView(id)` 返回允许的域名和有没有状态文件，不含路径和 cookie。
- **`pacedBy: 'caller'`**（`render`、`snapshot`、`searchPage`、`searchResults`；`snapshot` 是对原契约的补充）：访问节奏由调用方管，不重试 429/5xx，也不加按主机的间隔和冷却。只有带登录文件、且网址在它的 `allowedDomains` 里时才生效，跳转到范围外就不再沿用；生效时 `render` 的结果多一个 `status`。
- **`render` / `snapshot` 返回 `finalUrl`**（可选字段，`searchPage` 的同名字段写法相同）：页面最后停留的位置，含 HTTP 跳转和页面脚本跳转。只有协议、主机、端口和路径，不能用来重新打开页面；取不到时省略。standalone 入口同样带上。

**已知限制**：交互会话不参加上面的排队，和一次性操作同时用一个档案时，仍可能用到同一个一次性 token。见[登录态复用](docs/guide/login-and-opencli.md#persiststate-怎么回写)。

## 0.3.2（2026-12-16）

**摘要**：0.3.2 修复登录态丢失（[#61](https://github.com/anweat/dsh-browser/issues/61) 的第 1–5、7–9 条）：多个会话共用一个登录档案、会话被挤掉、打开中途被关闭时，保存的登录不再被覆盖或丢掉。另外给 `script.evaluate` 加了两种可选的自动放行（[#60](https://github.com/anweat/dsh-browser/issues/60)），**都默认关闭**。支持的宿主与 0.3.1 相同，原有配置键不变。**谁应该升级**：用 `authProfiles` 加 `persistState` 的用户；其他用户按需升级。**升级前请先看下面的“行为变化”**。

**兼容**：与 0.3.1 相同，DSH `0.3.0-rc.1` 起的 0.3.0 线。`engines.dsh` 与受管 DSH peer 仍是 `>=0.3.0-rc.1 <0.3.1-0`，Cordis `~4.2.0`，schemastery `>=3.20.0 <4`，`engines.node` 不变。`runtime.status` 的 `authProfiles[]` 多了可选的 `writeBack`；新增配置键 `evaluateGrants`、`autoReview`，不写就不生效。

**行为变化（升级前先看）**：

| 场景 | 0.3.1 | 0.3.2 |
|---|---|---|
| 在网页上退出登录 | 关闭时保存的登录文件跟着清掉 | 不再清掉。要清除，先关掉正在用它的会话，再删除状态文件和它的 `.bak`。例外：退出后站点还留着别的可用 cookie（如统计类）时，退出照常写入，上一版在 `.bak` 里 |
| 会话已有登录档案，`target.open` 省略 `authProfile` / `rulePack` | 换回 `defaultAuthProfile`（没设就不带登录态），重建 context | 沿用当前的。目标域名不在允许范围内时不带过去，在新 context 里打开 |
| 设了 `defaultAuthProfile` 但状态文件缺失，首个动作不带网址（如 `observe.read`） | 打开一个没有登录态的空白页 | 报错。先生成状态文件，或去掉 `defaultAuthProfile` |
| 配方的 `goto` 去登录档案或规则包不允许的域名 | 照常打开 | 这一步失败（`POLICY_DENIED`）。请补全 `allowedDomains` / `matches`，或拆成几个配方 |
| 同一会话同时发起几次打开 | 并行，互相打断 | 依次执行，后面的要等前面的加载完 |
| `service.close()`（含 standalone 的 `browser.close()`）时登录态没存上 | 遇到写失败就中断，浏览器可能没关 | 先保存其余会话并关闭浏览器，再抛错。调用方要处理这个错误 |

**改了什么：登录态不再丢失**

- **合并回写**：`persistState` 的 profile 关闭时只把本 context 的变化合并进文件，不再用全量状态覆盖。两个会话共用一个 profile 时两边新增的 cookie 都保留；同一项都改过时以后关闭的为准，与谁先写完无关；一方删掉或换掉的 cookie 不会被另一方的旧值写回来；文件里的过期 cookie、其他域名的条目和 IndexedDB 保留。
- **逐出也保存**：超过 `maxSessions` 被关闭的会话先保存登录态。不拖慢新会话；写失败不影响它，结果在 `runtime.status` 里。马上重开同一个 profile 会等上一份写完（最多 5 秒）。
- **空态保护与备份**：context 的 cookie 全没了，或者合并后文件会一个可用的都不剩，就保留文件里的 cookie，localStorage 只加新键。上一版存成 `<状态文件>.bak`（`0600`），主文件和备份要么都换要么都不动。字段类型不对（含 `null`）的文件拒绝载入和覆盖。**因此在页面上退出登录不再清掉保存的登录态，要清除请删除状态文件和 `.bak`。**
- **不带 URL 新建的页面**（如会话第一个动作是 `observe.read`）也使用 `defaultAuthProfile`，随后 `target.open` 不再重建 context。
- **`target.open` 省略 `authProfile` / `rulePack` 就沿用当前的**，与指南一致，不再重建 context。目标域名不在它的范围内时不带过去，在新 context 里打开，`contextRebuilt.note` 写明原因。带 `url` 的 `automation.run_recipe` 等在会话页面上运行的动作同样沿用。指名了不允许该域名的 profile 时，拒绝之前不再关掉当前页面。
- **打开途中被关闭、逐出或停机**：还没完成的打开立即报错并清理干净，关闭不等导航；以前会把页面挂到已移除的会话上，关闭之后又冒出页面，或者停机之后又启动一个浏览器。
- **同一会话同时发起的几次打开**改为依次执行到页面加载完，不再各建一个 context，也不再互相打断（`ERR_ABORTED`）。排队时被取消或超时的调用不再执行，也不影响后面的。
- **配方的 `goto`** 只能去登录态和规则包都允许的域名（含重定向后的落点），超出就失败（`POLICY_DENIED`）。**规则包的步骤**只在页面当前域名匹配时执行，`target.open`、`render` 等被重定向到别处时不再执行。
- **`service.close()`** 遇到一份写失败时，仍保存其余会话并关闭浏览器，最后再抛出错误。最多等 10 秒，没存完也会报错，这份保存随即作废，之后不会再覆盖文件。正在使用的一次性 context 也保存。浏览器没有返回登录态、没存完都记入 `writeBack`（`failed`）；插件卸载时在控制台写一行警告。
- **错误信息**：登录态文件缺失、损坏或写不进去的报错不再带文件路径和内容。
- **文档**：[登录态复用](docs/guide/login-and-opencli.md)补上回写规则、存了哪些存储、过期 cookie、父域 cookie 的代价、明文凭据、`defaultAuthProfile` 的作用范围；[配置参考](docs/guide/configuration.md#保存后何时生效)写明运行中改 `cordis.patch.yml` 的后果。

**改了什么：`script.evaluate` 的自动放行**

- **两种方式**（[#60](https://github.com/anweat/dsh-browser/issues/60)），都默认关闭，不配置时行为不变，只能在配置文件里改。`evaluateGrants` 按“DSH 会话 id + 网站 origin”严格匹配；`autoReview` 在询问前经 DSH 的 `llm` 服务让会话正在用的模型判断网站与任务是否相关、是否必要，只有明确通过才放行。`read-only` 和审批策略 `never` 的拒绝不受影响。放行绑定到检查时的 origin，放行只对开始检查时的那个页面有效，页面跳走或被换掉就不执行；审查期间换上登录档案也改为询问。决定记在 `auto-approval.jsonl`，`inspect.policy` 的 `autoApproval` 显示生效项。**风险**：放行等于允许脚本以登录身份在该网站操作；`autoReview` 额外消耗模型额度，判断可能出错，并会把脚本全文和你在会话里发的消息（只去掉网址的账号、查询参数和片段）发给会话当前的模型，不会全部脱敏。用法与动作范围见 [docs/guide/automation-modes.md](docs/guide/automation-modes.md#让-scriptevaluate-少问几次默认关闭)。

**已知限制**：

- `act.*` 定位元素期间，同一会话的另一次打开可能换掉文档，动作会落到新文档里匹配的元素上；旧版就有。DSH 里同一个 agent 的调用逐个执行；自己并发调用 `browser` 服务或 standalone 入口的宿主，要自行串行发起有副作用的操作和导航。
- 登录文件没有跨进程的锁。多个进程共用一个状态文件、又在同一瞬间写时，仍可能丢一方的变化。
- `persistState` 只在 context 关闭时写盘，浏览器崩溃或进程被杀时，上次写盘之后的变化会丢。
- 弹窗点自己的关闭按钮时，点击偶尔会报 `TARGET_CLOSED`，弹窗其实已经关掉；旧版就有。
- 没有验证：Windows、真实站点的登录、真实 DSH 桌面端（Electron），以及登录态改动在真实 DSH 宿主里的热重载和与 dsh-web-search-pro 的联调。0.3.0 的后续 rc 与正式版仍靠 rc.1 的验证放行。

**升级**：0.3.0 宿主上 `dsh plugin --profile <name> add @anweat/dsh-browser@0.3.2`，然后完整重启 profile。不需要改配置，也不需要转换登录文件；按上面的“行为变化”检查一遍用到的档案和配方。

**测试**：新增 `test/auth-state.test.ts`（合并规则）、`test/login-state.test.ts`（真实无头浏览器 + 本机夹具 + 人造 cookie）、`test/auto-approval.test.ts` 和 `test/e2e/auto-approval.test.ts`（真实的 `dsh-tools` 管线和浏览器，审批与模型服务是替身）。

**验证**：`pnpm run verify`（588 项单测）与 `pnpm run test:e2e`（111 项）在 Node 22.24.0 和 24.24.0 上通过（macOS）；`pnpm pack` 出的包在空目录里装上，纯 Node 下 standalone 入口的 `browser_index`、`target.open`、`observe.read`、`target.close` 都正常。

**`autoReview` 的真实模型实测（小样本）**：隔离的无界面 DSH 0.3.0-rc.1，`deepseek/deepseek-v4.1-flash`，温度 0，11 个场景各 3 次，33 次都符合事先写下的预期。这 33 次跑在开发中的提交 c989e6f 上；之后修了审查时限，修复后的 9d32b2d 只复查了 2 次（相关场景放行、无关场景询问），没有完整重跑；合并登录态改动（#62）之后没有再用真实模型测过。样本很小，只用了一个模型和编造的网页，**不能当作准确率**。

## 0.3.1

**摘要**：0.3.1 跟进 DSH 0.3.0 的几项新特性：声明 `engines.dsh`，文档按 0.3.0 的插件页写清设置卡片在哪，自动化资产的真实回放等耗时调用在卡片里显示进度条；另外新增不需要 DSH 宿主的 `@anweat/dsh-browser/standalone` 入口，给 MCP 服务器用。支持的宿主与 0.3.0 相同，配置键、工具和 `browser` 服务都没有变。**谁应该升级**：0.3.0 线宿主上的所有用户；不升级也没有功能损失，只是看不到进度条。**已知限制**：同 0.3.0，只在 0.3.0-rc.1 上实测，没有在 Electron Desktop 上测。

**兼容**：与 0.3.0 相同，DSH `0.3.0-rc.1` 起的 0.3.0 线。新增 `engines.dsh: ">=0.3.0-rc.1 <0.3.1-0"`，与受管 DSH peer 逐字相同。0.3.0 宿主看到 `engines.dsh` 就只看它，不再逐个查 peer；插件市场索引也读这个字段。peer 保留，因为 npm / pnpm 解析依赖要用它。`test:peers` 现在还断言 `engines.dsh` 存在、与每个受管 peer 相同，并对受支持和被拒绝的基线给出同样的结论。

**改了什么**：

- **`engines.dsh`**：见上。
- **进度条**：设置卡片“自动化资产”里，等插件答复的调用（真实回放、保存草稿、静态校验、转换为 v2、激活，以及候选的总结 / 忽略）会显示进度条和一行说明，例如“正在真实回放：2 组输入，每组打开页面并执行一遍 · 已用 5 秒”。不到 0.4 秒就返回的调用不显示，免得一闪而过。插件对这些调用不报告中间进度（每个都是一次 RPC），所以进度条是不定态：来回滑动，系统开启“减弱动态效果”时改为静止的一段；秒数说明调用还在运行。宿主的 `ui-primitives` 没有进度条组件，所以用原生元素加 `--dsw-alias-*` 主题变量实现，深浅色主题都跟随宿主。
- **standalone 入口**：新增导出 `@anweat/dsh-browser/standalone`（`lib/standalone.js`），不需要 DSH 宿主就能建出 `browser` 服务和 `browser_index` / `browser_call` 两个工具定义（输入是标准 JSON Schema），给 MCP 服务器之类的宿主注册；数据都放在调用方给的目录里，不读写 `$DSH_HOME`。来自本地 `feat/mcp-server` 分支的最后一个提交，单独搬过来，没有带上它下面那 5 个还没合并的 PR（#51–#55）。因此根视图的运行状态里少了 `opencliVersion`（`opencliUnsupported` 时才写），它依赖 #51 的 OpenCLI 2.x 支持，#51 合并时补回。用法和依赖（要另装 `@deepseek-ai/schemastery`）见 [docs/guide/service-and-sessions.md](docs/guide/service-and-sessions.md#不经-dsh-使用standalone-入口)。
- **文档**：README 中英文、`docs/guide/settings-card.md` 和 `cordis.patch.yml` 的注释按 0.3.0 的实际界面写清卡片位置：左侧栏“插件” → “已安装插件”里的 `@anweat/dsh-browser` → 详情页，卡片在包说明和 README 开头下面，第一行是“当前状态”，启用开关和“卸载”在详情页右上角。兼容性表与 `docs/dev/host-compat.md` 写明 `engines.dsh`。

**评估过、没有做的跟进项**：

- **设置卡片改成前端直接读配置（volatile 实时同步）**：不适用。卡片读写配置一直走宿主的 `configForms`（客户端设置镜像），本来就不经过插件的 RPC。`/dsh-browser-assets` 上剩下的读接口都是后端才算得出的东西：策略覆盖层（`policy`）、哪个浏览器能启动、OpenCLI 是否安装（`runtime`，要探测文件系统）、提示词覆盖的诊断与 L0 估算（`prompts`）、插件内置的默认提示词（`promptsDefaults`），以及资产库。配置在前端可读并不能替代它们。本插件也只支持 0.3.0 线，没有要保留的 0.2.x 路径。
- **安装浏览器、启动服务的进度**：不适用。`runtime.install`（下载 Playwright Chromium）只是模型调用的动作，卡片里没有安装按钮；DSH 0.3.0 的 `dsh-tools` 也没有让工具在执行中上报进度的接口，工具调用卡片由宿主渲染。浏览器在第一次页面动作时启动，同样在工具调用里。卡片里唯一真正耗时的是资产的真实回放（它会启动浏览器并跑每组输入），进度条加在那里。

**测试**：新增 `test/automation-assets-client.test.ts` 一项（busy 期间记录在等什么、几组测试，busy 结束就清掉）、`test/settings-card-render.test.ts` 一项（进度条的文案、中英文、不定态没有 `aria-valuenow`、刚开始和已结束时不显示）、`test/e2e/assets-ui.test.ts` 一项（真实浏览器里把 `test` 接口拖慢 2.6 秒，进度条出现、秒数在走、动画在跑、答复后消失）。

**验证**：隔离 `DSH_HOME` 里的 0.3.0-rc.1 宿主上，`dsh plugin add file:<tgz>` 通过；把 `engines.dsh` 改成不含 rc.1、peer 不变的包被拒绝，报错点名 `engines.dsh`。Web 插件详情页里卡片位置与文档一致；真实回放 example.com 的两组输入时，进度条显示 8 秒、秒数逐秒增加、颜色取自宿主主题，答复后消失，控制台 0 错误。`pnpm run verify`（469 项单测）与 `pnpm run test:e2e`（97 项）在 Node 24.24.0 上通过；standalone 入口另用 `pnpm pack` 出的包在一个空目录里装上，纯 Node 下 `browser_index`、`target.open`、`observe.read`、`target.close` 都正常。记录见 [docs/validation/2026-12-13-dsh-0.3.1-followups.md](docs/validation/2026-12-13-dsh-0.3.1-followups.md)。

**升级**：0.3.0 宿主上 `dsh plugin --profile <name> add @anweat/dsh-browser@0.3.1`，然后完整重启 profile。不需要改配置。

## 0.3.0

**摘要**：0.3.0 把插件迁到 DSH 0.3.0 线（cordis 4.2、React 19、Node ^24.22.3）。插件的工具、设置卡片和 `browser` 服务在 0.3.0-rc.1 上不用改源码就能用，所以这一版的改动是依赖、peer 范围、文档和一条 e2e 测试。**谁应该升级**：所有在 DSH 0.3.0 线（`0.3.0-rc.1` 起）上的用户，包括 Desktop，因为 0.2.3 的 peer 范围不含 0.3.0，安装会被拒绝。**0.2.x 宿主上请继续用 0.2.3**，0.3.0 的 peer 范围不再包含 0.2.x。**已知限制**：0.3.0 正式版与后续 rc 靠 rc.1 的验证放行，没有在真实宿主上跑过；没有在 Electron Desktop 上实测，也没有和模型会话一起测过。

**兼容**：实测 `dsh-v0.3.0-rc.1`（npm `@deepseek-ai/dsh@0.3.0-rc.1`，dist-tag `next`，cordis 4.2.0、schemastery 3.20.0，2026-12-13 验证）。受管 DSH peer 改为单段 `>=0.3.0-rc.1 <0.3.1-0`，Cordis `~4.2.0`，schemastery `>=3.20.0 <4`；`devDependencies` 升到 `0.3.0-rc.1` / cordis 4.2.0 / schemastery 3.20.0，React 与 `@types/react*` 升到 19.3（客户端在宿主模块表里拿到的是 React 19，插件不自带 React）。`engines.node` 保持 `^22.19 || >=24` 不变：插件运行在宿主的 Node 里，Node ^24.22.3 的要求由 0.3.0 宿主自己声明，插件不重复（也避免 Node 22 的 CI 每次报 engine 警告，与 dsh-web-search-pro 一致）。**上界是 `<0.3.1-0`，所以 0.3.0 正式版也被放行，它靠 rc.1 的验证放行。**

**为什么源码不用改**（逐项对过 0.3.0 的升级指南，细节见 [docs/dsh-0.3.0-migration.md](docs/dsh-0.3.0-migration.md)）：

- 工具执行器改成根注册表（`tool-registry-roots`）：插件只用 `ctx.tools.register(defineTool(...))` 和 `tools/pre-execute`，两者都在；没有用被移除的 `register(tool, { when })`、`resolve()`、`schemas()`、`ctx.tools.get()`。
- React 19：插件没有用被移除的 API，用 `@types/react` 19.3 编译通过。
- `ui-slots` / `ui-primitives` 改为 `immediately` 动态插件包：包根 import 在浏览器和 TypeScript 里都保留兼容，卡片在 0.3.0 上渲染、保存正常。
- `ctx.emit()` 改为聚合抛错、监听器注销快照：插件不调用 `ctx.emit()`，只监听一个 waterfall 事件。

**测试**：`observe.test.ts` 的 region 用例原来要求页面顶部 60px 里有控件，这只在前一个用例点击后页面停在滚动位置时才成立，在没改过的 0.2.3 上同样失败。现在先重新打开 fixture 页面（滚动回顶部），再用 200px 的区域断言“只列出一部分控件”。

**验证**：在隔离的 `DSH_HOME` 里装 0.3.0-rc.1 宿主，用 `pnpm pack` 的 tgz 走 `dsh plugin add file:` 安装闸门；headless 下 `browser_index`、`runtime.status`、`target.open`（本地页面）、`observe.read`、`observe.screenshot`、`target.list`、`target.close` 都是 `ok`，`act.click` 在没有 agent 时按预期要求审批；`browser` 服务可用；Web 设置卡片渲染、保存一项、`cordis.patch.yml` 落盘，`/dsh-browser-assets` 匿名 401、页面内 200，控制台 0 错误。`pnpm run verify`（464 项单测）与 `pnpm run test:e2e`（96 项）在 Node 24.24.0 上通过。记录见 [docs/validation/2026-12-13-dsh-0.3.0-rc.1.md](docs/validation/2026-12-13-dsh-0.3.0-rc.1.md)。

**升级**：0.3.0 宿主上 `dsh plugin --profile <name> add @anweat/dsh-browser@0.3.0`，然后完整重启 profile。配置键、审批规则、工具名与 `browser` 服务接口与 0.2.3 相同，不需要改配置。依赖本插件的 dsh-web-search-pro 要把对 `@anweat/dsh-browser` 的 peer 放宽到包含 0.3.0（`^0.2.0` 在 0.x 语义下不含 0.3.0）。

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
