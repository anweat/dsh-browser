# 自动化自由度与审批

> 适用版本：`@anweat/dsh-browser` 0.3.1 ｜ [返回 README](../../README.md)

`automationMode` 决定模型能看到哪些动作、哪些动作要审批。

`automationMode` 控制模型可见的工具集合和执行审批。建议从 `standard` 开始，仅在完全只读任务或受控自动化环境中切换：

| 模式 | 浏览器与 Web Search Pro 写操作 | 仍需审批或拒绝 | 不可取消的安全底线 |
|---|---|---|---|
| `read-only` | 只读工具与只读 Recipe；缓存清理、规则写入和安装拒绝 | 页面交互、写 Recipe、UserScript、OpenCLI run 均隐藏或拒绝 | 只能读取、校验、截图及运行只读脚本/Recipe |
| `standard`（默认） | 页面交互、写 Recipe、缓存清理和规则写入均需一次性审批 | UserScript、通用 OpenCLI、浏览器/后端安装也需审批 | 所有安全校验持续启用 |
| `autonomous` | 页面交互、写 Recipe、缓存清理和规则写入可直接执行 | 外部 UserScript、通用 OpenCLI、浏览器/后端安装仍强制审批 | 所有安全校验持续启用 |
| `unrestricted` | 所有上述工具均不触发审批，适合隔离环境中的无人值守测试 | 无审批提示 | 仍执行域名、元数据、参数、大小和步骤数校验 |

**策略动作**（`runtime.set_auth_profile` 等）：收紧在所有模式下直接执行，放宽在 `read-only` 拒绝、`standard` / `autonomous` 询问、`unrestricted` 直接执行（见 [策略覆盖层与风险](policy-overlay.md)）。

`unrestricted` 会允许模型直接运行外部脚本、通用 CLI 和安装命令，只应在隔离的测试 profile 或明确授权的自动化环境中使用；日常 profile 保持 `standard`。它只取消人工确认，**不会取消 `usagePolicy` 的并发、突发、页数、深度、重试与冷却保护**。模式改变后需要重启 DSH profile，工具目录才会按新配置重新注册。

## 审批按动作判断

**审批按动作判断**：Host 的审批理由写明动作和关键参数（例如 `act.click role="button" name="Submit"`），`browser_index` 直接放行，`browser_call` 解析出动作后适用与下表相同的规则，不可用的动作在 `browser_call` 中再拒绝一次。判断顺序：先看动作是否被当前模式禁用（禁用则拒绝），再按动作的参数 schema 校验参数（与执行层是同一个校验；无效则不询问，直接交给执行层返回 `INVALID_ARGS`，不会执行任何页面动作），最后才是审批规则。Host 里按工具名设置的“总是允许”不会跳过插件策略。运行或回放资产（`automation.run`、`automation.develop` 的 `test`）时，审批理由写资产名称、版本和短 id，例如 `automation.run "Host check: docs search" r1 (5fdc912d)`；名称去掉换行并截断到 60 个字符。

## 让 `script.evaluate` 少问几次（默认关闭）

`script.evaluate` 在 `standard` 和 `autonomous` 下每次都问。下面两种方式可以在限定范围内跳过询问。两种都默认关闭，不配置时行为与以前完全一样。它们只作用于 `script.evaluate`，**只能由操作者在 profile 的配置文件里改**：设置卡片只显示说明，浏览器动作都没有增删的参数。改后需要重启 profile。

**先读风险**：放行等于允许页面脚本以登录身份在该网站操作，不是只读权限。脚本能改页面、读非 HttpOnly Cookie 和浏览器存储、以当前登录身份发请求。

### 严格匹配：`evaluateGrants`

```yaml
evaluateGrants:
  - session: '<完整的 DSH 会话 id>'
    origin: 'https://example.com'   # 只写协议 + 主机 + 端口；默认端口可省略
```

会话 id 与网站 origin 都必须完全一致。其他会话、`http` 与 `https` 之别、其他端口、子域名、相似域名都不命中。以下情况照旧询问：没有打开的页面、页面已关闭、读不到地址、调用没有会话身份、配置项写错（含通配符、路径、账号，或多余的键）。写错的项会出现在 `runtime.status` 和 `inspect.policy` 的告警里，告警只写第几项，不重复内容。

### 模型审查：`autoReview`

```yaml
autoReview:
  enabled: true      # 默认 false
  timeoutMs: 30000   # 一次审查最多等多久（读会话记录 + 等模型回答合计），1000–120000；超时就询问。默认 30000
  reuseMs: 600000    # 通过的结论可复用多久，0–3600000；0 = 每次都审。默认 600000（10 分钟）
```

询问之前，先让模型判断目标网站与用户交给 agent 的任务**是否相关、是否必要**。只有明确通过才放行；不通过、不确定、超时、报错、回答格式不对，都照旧询问，询问文字末尾写明原因。`evaluateGrants` 命中的调用不再审查。

- **模型**：经 DSH 的 `llm` 服务调用这个会话正在用的模型，不需要另配账号，插件不接触密钥。**每次审查多一次模型请求，消耗额度**，提示内容最多约 24,000 字符用户消息加 20,000 字符脚本。
- **判断可能出错**：模型可能放行不该放行的脚本。登录了重要账号的网站不要依赖它。
- **审查看到的内容**：用户自己发的消息（网址去掉账号、查询参数和片段）、目标 origin、动作名、要执行的脚本。脚本标为不可信数据。插件不会另外附上网页正文、Cookie、登录档案或页面完整地址。
- **不会全部脱敏**：脚本全文原样发给会话当前的模型，这个会话里你发过的全部消息也按原文发送，只去掉其中 `http(s)` 网址的账号、查询参数和片段。网址的路径、写在文字里的密码或密钥、粘贴进消息的内容、脚本里写死的数据都会照发。不想交给该模型服务商的内容，不要写进开了 `autoReview` 的会话。
- **不审查、直接询问**：页面用了登录档案（`authProfile`、`defaultAuthProfile` 或 `storageStatePath`）；脚本提到 cookie、token、password、浏览器存储，或用 `eval`、`atob`、`\x` / `\u` 转义等写法隐藏名字；会话里没有用户写的任务（例如子 agent，它的任务由模型写）；用户消息总长超过 24,000 字符（不截断，以免丢掉用户的限制）。审查通过后会再看一次登录档案，等待期间换上登录态的同样改为询问。在页面里手动登录的状态插件识别不了，不在这个排除范围内。
- **复用**：通过的结论只对同一会话、同一 origin、同一动作、**同一脚本和同样的用户消息**有效。脚本改一个字、用户又发了新消息，都重新审查。到期或进程重启后失效；不通过的结论不复用。

| 会触发询问的动作 | `evaluateGrants` | `autoReview` | 原因 |
|---|---|---|---|
| `script.evaluate` | 是 | 是 | |
| `target.open`（只带网址） | — | — | 本来就不询问，所以没有“访问新域名”的询问可以审 |
| `target.open` 带 `proxyServer` / `userAgent` | 否 | 否 | 问的是改网络出口和浏览器身份，与域名无关 |
| `target.download` | 否 | 否 | 带登录态取文件并写到本机；审查看不到完整网址，判断不了 |
| `act.*`（含 `act.upload`） | 否 | 否 | 点击、填写可能提交内容；上传会读本机文件 |
| `script.run_userscript` | 否 | 否 | 运行外部脚本 |
| `automation.run` / `run_recipe` / `develop` | 否 | 否 | 一次执行多步写操作，或保存草稿 |
| `opencli.run`、`runtime.install` | 否 | 否 | 操作日常 Chrome、安装软件 |
| `runtime.set_auth_profile` 等放宽限制 | 否 | 否 | 登录档案与限制本身 |

### 两种方式共同的规则

- **拒绝不会变成允许**：`read-only` 下仍拒绝；会话的 DSH 审批策略不是 `ask`（例如 `never`）时，两种方式都不生效，调用照旧被拒绝。宿主没有 `approval` 服务时也不生效。
- **执行前再核对**：放行绑定到**开始检查时的那个页面**和它的 origin。页面在检查或审查期间跳到别的网站，或者会话换了页面、重建了 context（即使 origin 相同），脚本不会执行，返回 `TARGET_STALE`；核对与执行在同一个页面文档里完成，中间发生跳转则执行失败。
- **iframe**：只看顶层页面的 origin，脚本也只在顶层页面里运行。页面里嵌了别的网站的 iframe，不影响命中，脚本受浏览器同源限制，读不到 iframe 的内容；放行 iframe 的 origin 不会放行外层页面。
- **记录**：每次自动决定写一行到 `$DSH_HOME/data/browser/auto-approval.jsonl`：时间、会话、origin、动作、依据（`grant` / `review` / `review-reused`）、结论（`allowed` / `asked` / `blocked`）、简短理由。不含脚本、Cookie 或完整网址。超过 1 MB 时旧文件改名为 `.1`，只留一份。记录写不进去就不放行。
- **查看**：`inspect.policy` 的 `autoApproval` 列出生效的放行项、审查设置和最近 10 条记录；别的会话的 id 显示为 `another session`。两种方式都没开时没有这一项。
- **范围**：只在 DSH 插件里生效；[standalone 入口](service-and-sessions.md#不经-dsh-使用standalone-入口)没有逐动作询问，这两个键不起作用。
