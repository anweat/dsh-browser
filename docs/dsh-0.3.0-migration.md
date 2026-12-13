# 迁到 DSH 0.3.0：dsh-browser 的变更分析与适配记录

> 适用版本：`@anweat/dsh-browser` 0.3.0 ｜ [返回文档索引](README.md)

这份文档只写和 dsh-browser 有关的部分。DSH 0.3.0 的完整变更分析在 dsh-web-search-pro 仓库那边另写。日期：2026-12-13。

## 结论

- **0.3.0 还没有正式发布。** 现在只有预发布：GitHub release `dsh-v0.3.0-rc.1`（2026-12-12，标为 pre-release）和 `dsh-v0.3.0-alpha.1`（2026-12-11）；npm 上 `@deepseek-ai/dsh@0.3.0-rc.1` 在 dist-tag `next`，`latest` 仍是 `0.2.2-rc.5`。本次按 `0.3.0-rc.1` 适配并实测。
- 发布说明：GitHub release [dsh-v0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1)（中英双语，汇总自 v0.2.2-rc.5 以来的变更）。升级指南在上游仓库 `docs/upgrade-guide/v0.2.3-alpha.*/` 与 `docs/upgrade-guide/v0.3.0-alpha.1/`，共 78 篇（只算中文版）。
- **插件源码不用改。** 要改的是依赖、peer 范围、文档和一条本来就会失败的 e2e 测试。
- 建议版本号 **0.3.0**：只支持 DSH 0.3.0 线，和 0.2.x 宿主不兼容（cordis、React、Node 的要求都变了），在 0.x 里应该升次版本号。0.2.x 宿主继续用 0.2.3。
- 在隔离的 0.3.0-rc.1 宿主上实测通过：安装闸门、加载、headless 工具调用、`browser` 服务、审批钩子、Web 设置卡片的渲染与保存、RPC 通道。见 [验证记录](validation/2026-12-13-dsh-0.3.0-rc.1.md)。

## 影响本插件的破坏性变更

按影响大小排列。“需要改”指这次实际改了的地方。

| 变更（升级指南） | 对本插件的影响 | 处理 |
|---|---|---|
| Node.js 最低 24.22.3 / 26.13.1（`node-24-22-3`） | 宿主的 engines 是 `^24.22.3 \|\| >=26.13.1`，插件运行在宿主的 Node 里 | 不用改：`engines.node` 保持 `^22.19 \|\| >=24`，Node 要求由宿主声明，插件不重复；Node 22.24.0 下照 CI 步骤 `pnpm install --frozen-lockfile` 与 `pnpm verify` 都通过 |
| Cordis 升到 4.2、schemastery 升到 3.20（发布说明“其他变更”） | 旧 peer `~4.0.4 \|\| ~4.1.0` 不含 4.2.0，安装闸门会拒绝 | 需要改：peer 改为 `~4.2.0`、schemastery `>=3.20.0 <4`，devDependencies 跟着升 |
| 所有 `@deepseek-ai/dsh-*` 包到 0.3.0-rc.1 | 旧 peer 上界是 `<0.2.3-0`，0.3.0 宿主装不上 | 需要改：受管 peer 改为单段 `>=0.3.0-rc.1 <0.3.1-0`，`test:peers` 的基线跟着改 |
| 客户端运行 React 19（`react-19-client-runtime`） | 设置卡片是 React 组件，从宿主模块表拿 React | 需要改：devDependencies 的 `react` / `react-dom` 升到 ^19.3.1，`@types/react*` 升到 ~19.3。源码没有用被移除的 API（`ReactDOM.render`、字符串 ref、`defaultProps` 等），`tsc` 一次通过 |
| 工具执行器改为根注册表（`tool-registry-roots`、`tool-call-parent`） | 插件用 `ctx.tools.register(defineTool(...))` 注册工具，用 `tools/pre-execute` 做按动作审批 | 不用改：这两个接口都还在。没有用被移除的 `register(tool, { when })`、`resolve()`、`schemas()`、`definitions()`、`ctx.tools.get()`；`exec.parent` 改成对象，插件不读它。实测里 `act.click` 仍被审批钩子拦住 |
| `ui-slots` / `ui-primitives` 改为 `immediately` 动态插件包（`client-packages-dynamic-plugins`） | 卡片从包根 import `ui-primitives`、`ui-slots` | 不用改：上游承诺包根 import 在浏览器和 TypeScript 里都兼容，`test:client-bundle` 通过，卡片在 0.3.0 上正常渲染。推荐写法改成 `<包名>/client`，列入跟进项 |
| `ctx.emit()` 聚合抛错、监听器注销快照（`cordis-emit-error-isolation`、`cordis-listener-removal-snapshot`） | 插件不调用 `ctx.emit()`，只监听 `tools/pre-execute`（waterfall） | 不用改 |
| Slot DOM 层级变化：hoc 子元素外包一层、list 行根、Factory 内容根、Slot 组件收到 `useTheme`（`hoc-slot-children-outlet`、`list-item-roots`、`factory-content-roots`、`theme-standard-prop`） | 卡片的样式只作用在自己的根节点下面，不依赖宿主插槽的 DOM 层级，也不注入主题源 | 不用改：实测渲染正常 |
| `dsh-working-directory` 拆出 `-context` 插件、`exec-host` 改名、Session 数据迁包等 | 插件不用这些服务；`dsh-working-directory` 只在 devDependencies 里 | 不用改 |
| 插件配置也能在前端读、volatile 配置实时同步（发布说明“其他变更”） | 不是破坏性的；卡片仍走 `ctx.configForms` | 不用改，列入跟进项 |
| 设置窗口不再提供插件管理入口，插件页提供设置与启停（发布说明“体验优化”） | 卡片挂在 `plugins.bundle.config` 插槽，现在出现在“插件 → @anweat/dsh-browser”详情页 | 代码不用改；README 与 `cordis.patch.yml` 注释里卡片的位置已改成插件详情页 |

和 0.2.2 的对照：0.2.2-rc.1 上必须绕开的问题（cordis 4.1 下 `connection.rpc.handle` 读不到 `webServer`）在 0.3.0 里，宿主改成了 `owner.get("webServer")`。插件现有的 `connectionCtx.extend({ webServer })` 做法在 0.3.0 上仍然可用（匿名 401、带登录态 200），所以没有动。

## 改了什么

- `package.json`：版本号改为 `0.3.0`；受管 DSH peer 改为 `>=0.3.0-rc.1 <0.3.1-0`，Cordis `~4.2.0`，schemastery `>=3.20.0 <4`；devDependencies 改为 `0.3.0-rc.1` / cordis 4.2.0 / schemastery 3.20.0 / React 19.3；`engines.node` 保持 `^22.19 || >=24` 不变。`dependencies` 里的 playwright 和 patchright 没动。
- `pnpm-workspace.yaml`：`minimumReleaseAgeExclude` 换成这次新锁定的版本（这些包发布不到一天，否则被 pnpm 的发布时间策略拦下），去掉不再出现在锁文件里的 0.2.x 条目。`pnpm-lock.yaml` 重新生成。
- `test/compat/check-peer-ranges.js`：受支持基线改为 `0.3.0-rc.1`；拒绝列表改为 0.2.x 各线、`0.3.0-alpha.1`、`0.3.1-rc.1`、`0.4.0-rc.1`；矩阵加上 0.3.0 线；自校验加了 6 条 0.3.0 线的已知行为。
- `test/e2e/observe.test.ts`：修了一条本来就会失败的用例（在没改过的 0.2.3 上同样失败）。它要求页面顶部 60px 里有控件，只有前一个用例让页面停在滚动位置时才成立。现在先重新打开页面，再用 200px 的区域断言“只列出一部分控件”。
- 文档：`README.md` / `README.en.md` 的兼容性表、`cordis.patch.yml` 的注释、`CHANGELOG.md`、`docs/dev/host-compat.md`、`docs/README.md`，各文档“适用版本”改为 0.3.0；新增本文和验证记录。

## 测试与实测结果

| 项目 | 结果 |
|---|---|
| `pnpm run verify`（typecheck、`test:peers`、build、464 项单测、client bundle、docs 链接），Node 24.21.0 与 24.24.0 | 通过 |
| `pnpm run test:e2e`（96 项，真实 Chromium），Node 24.24.0 | 通过（修了 region 用例之后；修之前 95/96，那条失败在 master 上同样出现） |
| 0.3.0-rc.1 安装闸门（`dsh plugin add file:<tgz>`） | 通过 |
| headless 加载与工具调用：`browser_index`、`runtime.status`、`target.open`、`observe.read`、`observe.screenshot`、`target.list`、`target.close` | 通过 |
| 审批钩子：没有 agent 的 `act.click` | 按预期被拒绝 |
| `browser` 服务（web-search-pro 用的那个）：`status()` | 通过 |
| Web 设置卡片渲染（插件详情页） | 通过 |
| 设置保存并写入 profile 的 `cordis.patch.yml` | 通过。改回原值后会写成显式值（`opencliEnabled: true`），不会删掉这一行 |
| `/dsh-browser-assets` RPC 通道：匿名 401、页面内 200、控制台 0 错误 | 通过 |
| 模型会话、经 `run_code`（PTC）间接调用浏览器工具 | 未验证：没有跑模型（隔离环境里没有凭据，也不应该读 anweat 的凭据） |
| Electron 桌面端 | 未验证：不能动 anweat 正在用的桌面端 |
| 0.3.0 正式版与后续 rc | 未验证：还没有发布 |

## 对 dsh-web MCP 浏览器入口的影响

dsh-web MCP 经 `CLAUDE_WEB_BROWSER_MODULE` 加载 `~/codeproject/dsh-dev/worktrees/dsh-browser-mcp` 里 `feat/mcp-server` 分支的 `src/standalone.ts`。这次迁移不影响它：

- 那是另一个工作树和分支，这次没有改动。它基于 0.2.3 的 master，自带 0.2.x 的 `node_modules`。
- `standalone.ts` 按设计不 import `@deepseek-ai/cordis` 和 `@deepseek-ai/dsh-tools`，跟 DSH 宿主的版本无关；它会间接用到 `config.ts` 里的 schemastery。schemastery 3.20 下 `tsc` 和全部单测都通过，配置解析没有变化。
- 以后把 `feat/mcp-server` rebase 到本分支上，需要在那个工作树里重新 `pnpm install`（`engines.node` 没有变）。

另外，dsh-web-search-pro 对 `@anweat/dsh-browser` 的 peer 是 `^0.2.0`，在 0.x 的语义下不包含 0.3.0。web-search-pro 迁移时要把它放宽到包含 0.3.0（例如 `^0.2.0 || ^0.3.0`），不然 0.3.0 宿主上两个插件一起装会报 peer 冲突。这件事归那个仓库处理，这里不改。

## 值得跟进的新特性

按对本插件的价值排列：

1. **插件配置可以在前端读，volatile 配置实时同步**（“原 Cordis 插件配置……同时支持前端读取”）。卡片现在经 `/dsh-browser-assets` RPC 读运行状态与提示词，其中一部分可以改为直接读同步过来的 Config，少一条自建通道。（0.3.1 评估后不做：卡片读写配置本来就走宿主的 `configForms`，RPC 读的都是后端才算得出的运行状态，见 CHANGELOG 0.3.1。）
2. **插件标准化连接鉴权 API**（远程连接设置那一条，上游提交 `refactor(connection): add connection auth provider`）。`/dsh-browser-assets` 现在靠 `connection.rpc.handle` 和一个派生 Context 绕开 cordis 4.1 的检查；0.3.0 宿主已经改成 `owner.get("webServer")`，等 0.2.x 支持完全放下后，可以去掉 `connectionWithWebServer` 这层绕路。
3. **工具定义的 `guidance`**（`tool-registry-roots`）：工具的提示词段落放在定义里，只在工具可调用时显示。`browser_index` 根说明和 skill 提示可以考虑迁过去，减少常驻上下文。
4. **`AgentToolRegistry` 按 Agent 提供工具**：可以按 Agent 或预设决定暴露 indexed 还是 flat 工具面，以及只读模式下是否出现 `browser_call`，不用重启 profile。
5. **PTC 默认持久化 scoped REPL**：模型可以在 `run_code` 里连续调用 `browser_call`。值得补一次带模型的实测，确认审批提示在 PTC 内的体验（按动作提示，而不是只提示 `run_code`）。
6. **`@` 引用已安装插件**：用户能在对话里 `@dsh-browser`，智能体会看到版本、安装位置和启用状态。README 可以提一句。
7. **插件开发指引：耗时操作显示进度条**。`runtime.install`（下载 Playwright Chromium）在卡片里没有进度条，可以补上。（0.3.1：`runtime.install` 只是模型调用的动作，卡片里没有安装入口，`dsh-tools` 也没有工具进度接口；进度条加在卡片里真正耗时的资产真实回放等调用上。）
8. **`ui-primitives` / `ui-slots` 的推荐 import 改为 `<包名>/client`**。现在包根 import 仍兼容，但上游说导出会逐步收缩，下一版可以换掉。
9. **`cordis_inspect` 能查询运行中的 DSH 版本**：排障时可以写进文档。
10. **插件市场支持 Git 仓库来源**：如果 anweat 不发 npm、只发 GitHub release，可以评估让用户直接从 GitHub 仓库安装。
