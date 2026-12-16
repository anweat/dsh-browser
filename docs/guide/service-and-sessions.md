# `browser` 服务与 session 隔离

> 适用版本：`@anweat/dsh-browser` 0.3.2 ｜ [返回 README](../../README.md)

面向把本插件当底层服务使用的其他插件作者，也解释多个 session 同时用浏览器时的隔离边界。

## 服务：`browser`

`dsh-browser` 在 `apply()` 里 `ctx.provide('browser', service)`。任何插件声明
`inject: ['browser']` 即可消费：

```ts
export const inject = ['tools', 'browser']
export function apply(ctx: Context) {
  const browser = ctx.get('browser') as BrowserService
  // 例如 browser.render / snapshot / searchResults / opencli / recipe / crawl /
  // runBuiltinScript / runUserscript / open / observe / read / click / type / scroll / screenshot / download / close
}
```

服务接口（结构性，无需共享类型包）见 `src/browser-service.ts` 里的 `BrowserService`；`render`、`snapshot`、`searchResults`、`opencli`、`close` 供其他插件调用，签名相对 0.1.x 没有变化；`searchPage` 是 `searchResults` 的带状态版本（见 [平台搜索页的结论](login-and-opencli.md#平台搜索页的结论searchpage)），类型 `SearchPageState` / `SearchPageResult` 从包入口导出。可选的 OpenCLI 登录 profile 另有 `loginProfiles()`、`loginProfileFor({ platform })`、`reportLoginOutcome(...)` 三个方法，以及 `loginPlan`、`siteTurn`、`loginProbe`、`loginHelp` 和给登录文件用的 `authProfileView`（类型 `LoginProfilesView`、`LoginPlan` 等同样导出），见 [OpenCLI 登录 profile](login-and-opencli.md#opencli-登录-profile)。

`render`、`snapshot` 和 `searchPage` 的返回值有一个可选字段 `finalUrl`：读取内容时页面所在的位置，包含 HTTP 跳转和页面脚本跳转的结果。三处写法相同，**只有协议、主机、端口和路径**，账号密码、查询参数和 `#` 片段都去掉，因为里面可能有一次性 token。它用来判断页面停在哪个站点、哪一页，**不能用来重新打开页面**：要再打开，请用你自己传入的网址。取不到时（页面已关闭、停在 `about:blank` 或浏览器的错误页）没有这个字段，也不报错。standalone 入口的 `service` 一样。`finalUrl` 只告诉调用方页面停在哪里，不拦截任何地址。

`status`（`searchPage`，以及 `pacedBy: 'caller'` 生效时的 `render`）是结束这次导航的那个应答的状态码。发生过 HTTP 跳转时，它属于跳到的那个主机，不一定是你请求的主机；页面之后又用脚本跳走（`finalUrl` 会反映出来）时，它不变。用量限流器也按这个主机记 429 / 5xx：冷却的是给出这个应答的主机，只负责跳转的主机不受影响。

## 跨 session 隔离

`browser` 服务是**单实例**：`apply()` 只 `ctx.provide` 一次，所有消费者拿到同一个
`BrowserService`。因此交互式页面状态不能是全局的。

宿主在工具执行时带上 `exec.agent`，它是 session 身份（`agent.session.id`，
基础契约里也声明 `agent.id: SessionId`）。插件据此为每个 session 分配独立的
`BrowserContext` + `Page`：

- **共享**：浏览器**进程**。启动 N 个 Chromium 代价高昂，而一个进程开 N 个
  `BrowserContext` 正是 Chromium 自身的多配置文件模型。
- **隔离**：每个 session 的 `BrowserContext`、页面、auth profile、rule pack、
  以及 console / network 抓取缓冲。

注意隔离单位是 **context 而不是标签页**：同一个 context 里的多个标签页共享
cookie 与 storage，跨 session 串号正是要防的事。

由此得到的行为边界：

| 工具 | 作用域 |
|---|---|
| `target.open` / `act.*` / `script.evaluate` / `observe.*` / `target.close` | 仅调用方 session |
| `inspect.console` / `inspect.requests` | 仅返回调用方 session 抓到的记录 |
| `inspect.policy` / `runtime.*_policy` / `runtime.set_auth_profile` | 策略覆盖层是全局的（所有 session 共用一份生效策略），不属于任何 session；审计里的 session id 只对产生它的 session 可见，别的 session 看到 `another session` |
| `target.download` / `inspect.downloads` | 下载走调用方 session 的 context 与登录态；下载记录只在该 session 的内存里，互不可见 |
| `runtime.status` 的 `activeUrl` | 仅报告调用方 session 的页面 |
| `render` / `snapshot` / `searchResults` / `searchPage` / `crawl` / OpenCLI | 每次调用自建临时 context，本就无共享状态；`persistState` profile 的这类短操作按状态文件排队，见 [登录态复用](login-and-opencli.md#persiststate-怎么回写) |

`target.close` 关闭的是**调用方**的页面，不影响其他 session；插件卸载时
`close()` 才整体拆掉所有 session 的 context 与进程。

同一个 session 同时来的几次打开（`target.open`、带 `url` 的配方、配方里的 `goto`）**依次执行**，前一次的页面加载完才轮到下一次，不会互相打断；读取和操作类动作等排在它前面的打开完成后才开始。`target.close`、`maxSessions` 逐出和插件卸载**不等导航**：还没完成和还在排队的打开立即报错（`this session has been closed while this call was running`），之后也不会再冒出页面。关闭后可以马上重新打开。

单次调用的取消和超时只影响它自己：排队时被取消或到了期限，轮到它时什么都不做，后面的调用照常按顺序执行。排队占用的时间计入动作的期限，点击、填写等待元素的时间也会相应缩短。已经发出的点击、导航收不回来。

会话槽位上限由 `maxSessions`（默认 8）控制，超出后关闭最久未使用的 session；它用的 profile 若是 `persistState: true`，关闭前会先保存登录态。
读取类调用（`runtime.status` / `inspect.console` / `inspect.requests` / `inspect.downloads`）**不会**
创建槽位，也不会触发淘汰——否则一次查询就会挤掉别人的页面。

不带 `exec.agent` 的调用方（例如其他插件直接消费服务）落在共享桶里，行为与
引入隔离之前一致。

## 与 dsh-web-search-pro 的关系

`dsh-web-search-pro`（0.2.x）是本插件的可选搭档：它的 `read.snapshot`、`read.fetch mode=playwright`、搜索页类平台和 OpenCLI 后备后端都走本插件的 `browser` 服务；网页搜索、证据管线和 CLI 平台不需要浏览器。两者可独立安装，没有 dsh-browser 时这些浏览器类能力不可用。

Web Search Pro **没有**把 `browser` 写进 `inject`（Cordis 4.0.x 把声明的每个 `inject` 都当作必需，没有可选写法，会让它在没装浏览器插件时一直挂起），而是在每次调用时用 `ctx.get('browser')` 读取，所以挂载顺序不用手动控制。Web Search Pro 0.2+ 只支持本插件 0.2.x，旧的 0.1.x 会被识别为不支持。

## 不经 DSH 使用（standalone 入口）

0.3.1 起，`@anweat/dsh-browser/standalone` 是一个不需要 DSH 宿主的入口，给 MCP 服务器之类的宿主用（dsh-web 的 MCP 浏览器工具就用它）。它不 import `@deepseek-ai/cordis` 和 `@deepseek-ai/dsh-tools`（有测试检查），DSH 插件入口不变。

```js
import { createStandaloneBrowser } from '@anweat/dsh-browser/standalone'

const browser = createStandaloneBrowser({
  dataDir: '/path/to/data',          // 截图、下载、登录态、策略覆盖层、自动化资产都放这里，不读写 $DSH_HOME
  config: { headless: true },        // 与 DSH 里 browser 条目相同的扁平键
  ask: 'allow',                      // DSH 会询问的调用：allow = 由宿主自己对 browser_call 的权限提示负责；deny = 一律拒绝
})
for (const tool of browser.tools) {  // browser_index、browser_call
  // tool.name、tool.description、tool.inputSchema（标准 JSON Schema）、tool.annotations、tool.handler(args)
}
// browser.service 就是 DSH 里的 `browser` 服务；用完 await browser.close()
```

- 放宽浏览器限制（审批类别 `policy`）在 `ask: 'allow'` 下默认仍被拒绝，除非同时给 `policyAsk: 'allow'`。
- 浏览器在第一次需要它的动作时才启动。
- **`browser.close()` 会报错，请处理它**：`persistState` 的登录态没存上时，它在关掉浏览器之后 reject，信息只含 profile 名和原因，不含路径和 cookie。调用方应当记录或提示这个错误；用 `.catch(() => {})` 吞掉的话，用户不会知道登录没保存。

  ```js
  await browser.close().catch(error => console.error(error.message))
  ```
- **同一会话里，有副作用的操作和导航要由调用方串行发起**：等前一个返回，再发下一个。点击、填写、按键、上传、`script.evaluate` 等会等前面的打开完成，但它们执行期间不挡住后面的打开。若在一次点击还在定位元素时又发起 `target.open`（或带 `url` 的配方、配方里的 `goto`），文档可能被换掉，点击会落到新文档里匹配的元素上。DSH 里同一个 agent 的 `browser_call` 本来就是逐个执行的；自己并发调用 `handler` 或 `browser.service` 的宿主需要自行排队。
- 依赖：除了随包安装的 `playwright` / `patchright`，还要装 `@deepseek-ai/schemastery`（`>=3.20.0 <4`，解析配置用；在 DSH 里由宿主提供，所以它是可选 peer）。没装时 import 会报 `Cannot find package '@deepseek-ai/schemastery'`。
- 和 `feat/mcp-server` 分支上的版本相比，`browser_index` 根视图的运行状态少了 `opencliVersion`：那个分支在装了不支持的 OpenCLI 时会写出它的版本，依赖还没合并的 OpenCLI 2.x 支持（PR #51）。#51 合并时要在 `src/standalone.ts` 里补回 `...status.opencliUnsupported ? { opencliVersion: status.opencliVersion } : {}`。
