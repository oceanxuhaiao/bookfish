# Phase 1 零浏览器服务证明

结论：PASS（源码、依赖闭包、npm 包、真实隔离宿主四类证据一致）。浏览器窗口没有弹出不作为证据。

## A. 源码证据

搜索范围：`src`、`tests`、`assets`、`scripts`、`package.json`、`describe.json`、`README.md`。原始输出：`evidence/browser-residual-audit.txt`。

- `src/` 中不存在 BrowserBridge、BrowserClient、PageChannel、DynamicPageChannel、TxtAcquisition、DirectTxtJobs、DirectFileCapture、`bookfish_import_txt`、`browserBridgeEnabled`、`browserDebugPort`、`txt-acquisition` 的运行时命中。
- 剩余命中全部是：
  - WebUI 测试中的否定断言（元素必须为 null、旧字段保存必须失败）。
  - 宿主验收脚本故意注入旧配置，以证明不会重新激活。
  - 依赖审计脚本中的禁词表。
  - `scripts/check-discussion-model.mjs` 使用宿主 Cortico 自身的 ProviderRegistry 做开发检查，不属于 World 运行时。
- `src/` 中没有 `createServer`、`.listen(`、WebSocket、Chrome/Edge/chromium 启动参数或 `--remote-debugging`。
- 浏览器扩展目录 `extension/` 不存在。
- 构建产物扫描：`evidence/bundle-browser-scan.txt` 对当前 WebUI、import-worker、zip-worker 搜索全部禁词，0 命中。

## B. 依赖闭包证据

`evidence/dependency-closures.json` 使用真实 esbuild bundle metafile，按生产外部化规则计算：

| 入口 | 运行时输入 | type-only 引用 | 违规 |
|---|---:|---:|---:|
| main (`src/index.ts`) | 90 | 75 | 0 |
| WebUI (`src/webui/client.ts`) | 20 | 25 | 0 |
| import-worker | 17 | 8 | 0 |
| zip-worker | 5 | 1 | 0 |

四个入口 verdict 均为 PASS。type-only 引用单独列出，没有把类型引用误报为运行时服务。

## C. npm 包证据

`npm pack --dry-run` 最终包：

- 165 个文件，package size 1.9 MB，unpacked 3.9 MB。
- `lib/` 仅包含：
  - `lib/import-worker.mjs`
  - `lib/zip-worker.mjs`
  - `lib/webui-reading-order-29b12eae9e96.js`
- 不存在 `extension/`、`webui-txt-*`、BrowserBridge、CDP、浏览器权限文件或旧浏览器 bundle。
- `package.json.files` 是明确白名单，不再使用宽泛 `lib`/`src` 目录打包。
- 文件清单：`evidence/npm-pack-files-final.txt`。

## D. 真实隔离宿主证据

最终候选解包后安装到独立 Coopanion Core，使用短 ASCII 沙箱避免 Java 路径长度限制。两种模式：

1. `default`：全新配置。
2. `legacy-browser-true`：`config.json` 显式保留 `txtAcquisitionEnabled=true`、`browserBridgeEnabled=true`、端口 47891/9333、PageChannel、普通模式同意等旧字段。

生命周期：启动、World 挂载、空闲、配置变化、World 重启、Core 重启、World 禁用/重新启用。每一步都做 OS 进程树和 TCP 快照：

- 无 chrome/msedge/chromium/playwright/puppeteer/remote-debugging 进程。
- 无 9333、47891、47823 端口监听。
- 无 BrowserBridge 监听、CDP 连接或浏览器 child process。
- 旧字段没有重新激活任何服务。
- 无 `bookfish_import_txt` 工具；`bookfish_review` 存在。

原始结果：`evidence/host-final/results.json`；每个阶段快照与 `core.log` 在 `evidence/host-final/*/`。

同时验证：

- `NovelEngine-Java-Bridge-real-host`：PASS，Java 21.0.8、so-novel 1.12.0、13 个书源、规则 SHA-256 `9ffaf532...`。
- `actual-upload-worker-report-no-read-progress`：PASS，真实 worker 入架后带统一报告，未读进度。
- `N4-normal-shelf-rejection`：PASS，N4 拒绝且保留结构化证据。
- `real-main-session-integrity-review`：PASS，主会话读取案件并提交裁定，`adjudicated=1`。

## 证据边界

OS 快照是时间点证据，不能单独证明短生命周期任务不存在；因此本报告把源码搜索、实际依赖闭包、npm 包清单与宿主快照四类证据合并使用。任何一类显示浏览器服务残留，都不能判 PASS。
