# 与 dsh-web-search-pro 的联调

在一个真实、隔离的 DSH 宿主里，把本插件打成包，和已发布的 dsh-web-search-pro 装在一起，从搜索插件的公开入口触发，逐项确认它走到了本插件的新方法。合并前在 PR 上跑，合并后在 master 上原样重跑。它不在 `pnpm test` / `verify` 里：要联网下载宿主和 npm 包，并且需要本机有 Chrome 或 Playwright Chromium。

## 运行

需要 Node 24.22.3 以上（DSH 0.3.0-rc.1 的要求）、npm，并且先 `pnpm run build`（打包用的是 `lib/`）。只支持 macOS 和 Linux。

```bash
node test/integration/wsp/run.mjs                       # 全部，约 6 分钟（首次另加下载）
node test/integration/wsp/run.mjs --only opencli-2,mcp  # 只跑几个场景
```

| 参数 | 作用 | 默认 |
|---|---|---|
| `--work <目录>` | 工作目录；留着证据和下载，重复跑更快 | 临时目录，全部通过时删除 |
| `--keep` | 通过了也保留临时目录 | 关 |
| `--dsh <路径>` | 已有的 `dsh` 可执行文件 | 下载 `@deepseek-ai/dsh@0.3.0-rc.1` |
| `--browser <tgz>` | 被测的包 | 打包当前检出 |
| `--wsp <tgz>` | 搜索插件的包 | npm 上的 `dsh-web-search-pro@0.3.2` |
| `--old <tgz>` | 回归用的旧浏览器插件 | npm 上的 `@anweat/dsh-browser@0.3.2` |
| `--only <a,b>` | 只跑这些场景 | 全部 |

退出码 0 表示没有失败。每个场景的证据（步骤的返回、每次服务调用、假 OpenCLI 的命令行、夹具站收到的请求）在 `<工作目录>/logs/<场景>.json`，卡片截图在 `logs/cards/`，汇总在 `results.json`。

## 隔离

- 宿主用单独的 `DSH_HOME` 和 `HOME`，子进程只拿到一小份环境变量，读不到本机的 `~/.dsh`、`~/.opencli` 和密钥。
- `fixtures/guard.mjs` 预加载进每个宿主进程：非本机的连接一律拒绝并记入 `blocked.jsonl`；OpenCLI daemon 的端口改到假 daemon，不会碰到你正在用的那个。浏览器用启动参数把外部域名全部解析失败。
- OpenCLI 是假的（`fixtures/fake-opencli.mjs`），有 1.8.x 和 2.x 两种输出，不打开任何网页。网站是本机夹具，登录文件是现造的。不用真实账号，也不访问真实网站。
- 没有模型：`probe/` 是一个测试插件，经宿主的 `ctx.tools.execute` 调工具，和 agent 走同一条路。它同时记录 `browser` 服务每个方法的调用，检查项据此判断。只看结果不够：方法缺失时搜索插件会退回旧行为，结果仍可能正确。

## 清单

| 项 | 场景 | 检查什么 |
|---|---|---|
| 1. M1 | `opencli-1.8`、`opencli-2` | M1.1–M1.5：按平台选对 Chrome 档案，`sources.status` 按档案归组，搜索结果更新登录状态，不出现账号名 |
| 2. M2 | 同上，加 `user-scope`、`empty-scope` | M2.1–M2.8：范围外的档案一次都不调用；未登录、没连接才换；验证码、风控、限流、超时不换；同站点间隔；标签页保留和释放（M2.6 只在 `opencli-1.8` 里等 30 秒）；范围里的档案都不存在时停止，不退回默认档案 |
| 3. M3a | `opencli-1.8`、`opencli-2` | M3a.1–M3a.4：搜前快速检查不打开页面，登录建议在最前，用不到的平台不提 |
| 4. M3b | `own-platform`、`cards` | M3b.1–M3b.8：搜索、`read.fetch`、`read.snapshot` 带登录档案；只在允许的域名带登录；`pacedBy`；登录失效；卡片里的状态见 M4.1。另查 `finalUrl` |
| 5. M4 | `cards` | M4.1–M4.6：两个插件的卡片分组能显示、保存，重开页面和重启宿主后还在 |
| 登录文件写回 | `saved-login` | `persistState: true` 时，页面带着结果返回 403：文件不变；503：只写新值，不删原有的项；200 作对照 |
| 6. `searchPage` | `own-platform` | 正常、没结果、要登录、验证码、限流、站点错误、超时 |
| 7. OpenCLI | `opencli-1.8`、`opencli-2` | 同一组检查在 1.8.8 和 2.1.0 两种输出下都过 |
| 8. 回归 | `no-profiles`、`no-browser`、`old-browser`、`mcp` | 没配档案、没装浏览器插件、搭配 0.3.2 时照常；普通搜索和读取照常；standalone 入口和搜索插件的 MCP 入口一起用 |

## 不覆盖

真实账号、真实网站、真实 OpenCLI 与 Chrome 扩展之间的通信；“检查”“打开登录页”两个按钮的真实效果；Windows；桌面版。
