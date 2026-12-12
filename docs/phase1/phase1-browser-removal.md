# Phase 1 浏览器获取体系移除

## 运行时与服务

已删除：

- `TxtAcquisition` 的 World 组装、生命周期和状态投影。
- BrowserBridge、BrowserClient、CDP/PageLoader、PageChannel、DynamicPageChannel。
- 浏览器 policy/setup、Bridge lease、后台轮询和 100ms acquisition 轮询。
- DirectTxtJobs、DirectFileCapture、浏览器章节抓取/连续获取。
- 独立浏览器启动、profile 管理、浏览器后台恢复任务。
- 浏览器专属 RPC、事件、权限和后台任务。

`src/world.ts` 不再 import `txt-acquisition`；状态 JSON 不再包含 `txtAcquisition`。

## 浏览器扩展

- `extension/` 目录整体删除：MV3 manifest、background service worker、popup、扩展消息与权限。
- 发布包 `files` 不再包含 `extension`。
- 旧扩展构建产物不会随 npm 包分发。

## 工具、协议与 UI

- `bookfish_import_txt` 工具定义、handler、模型提示和 `describe.json` 条目全部删除。
- 工具面从 16 个降为 15 个；`tests/context-budget.test.ts` 和官方 describe 对比通过。
- 浏览器 setup/search/chapters/finalize RPC 和事件删除。
- `browser-txt` 帮助指南、UI mount、任务卡、轮询和设置页面删除。
- `src/protocol/selection.md` 删除浏览器获取段落，改为统一质量语义。
- `assets/help/features.json` 删除 browser-txt 功能；guide 文件删除。
- 历史 `assets/help/releases.json` 条目保留为版本历史，不作为当前能力声明。

## 配置

删除的设置字段：

- `txtAcquisitionEnabled`
- `browserDebugPort`
- `browserPageChannel`
- `browserFollowDownloadPage`
- `txtAcquisitionRetentionMb`
- `browserBridgeEnabled`
- `browserBridgePort`
- `browserProtectionMode`
- `browserStandardConsent`

行为：

- `validateSettings` 对旧字段返回 `Unsupported setting`，不会重新开启服务。
- 旧 `config.json` 中遗留字段被运行时忽略，不导致启动失败。
- 不删除 `allowNetwork`、传统小说引擎配置或其他用户配置。
- `tests/webui/settings.test.ts` 验证旧字段不能保存、不会显示。
- 真实宿主 `legacy-browser-true` 模式显式写入上述旧字段和端口，启动、挂载、配置变化、重启、卸载均无浏览器服务。

## Provider 与搜索发现

排除 WP-4 的：

- ProviderRegistry、ProviderAggregation。
- DeepSeek Search、GitHub resolver。
- 多 Provider 搜索、网页探索、浏览器授权搜索。
- 新的连续下载/finalize 流程。

保留传统 `NovelEngine.search` 和 8 条公开书源。

## 发布产物

删除：

- `lib/webui-txt-builtin-bing-0651.js`
- `lib/webui-txt-guidance-0651.js`
- `lib/webui-txt-search-0651.js`
- `lib/webui-txt-standard-0651.js`
- 历史过期 `webui-reading-order-*.js` 只保留当前 bundle。

`package.json.files` 改为明确白名单：`assets`、`src/**/*.ts`、`src/ENV_PROMPT.md`、`src/protocol`、`src/novel-bridge`、三个当前 `lib` 产物和根文档；不再使用宽泛的 `src`/`lib` 目录打包。

## 保留（不是浏览器服务）

- NovelEngine 的 Java Bridge。
- 传统搜索、目录、正文获取、续传。
- 用户主动本地文件/文件夹/ZIP 选择器。
- WebUI 本身运行在浏览器中，这是正常界面，不是浏览器自主获取服务。
- 历史发布动态中的浏览器描述只作为历史记录。

## 结论

浏览器体系移除：PASS。

源代码、工具面、配置、UI、扩展目录和发布产物均不再包含可运行的浏览器获取服务；传统 Java Bridge 与公开书源保留。
