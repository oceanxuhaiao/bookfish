# BookFish 0.70.0 发布记录

候选准备日期：2026-12-23（Asia/Shanghai）
当前状态：**S1 候选与本地提交完成；发布前被 GitHub/GCM 凭据阻塞，未发布**
候选提交：`108d3fdb58ce43c7f46f6062026640a3dc996a5b`（分支 `codex/bookfish-069-clean`）
npm：尚未发布（`cortico-world-bookfish@0.70.0` 未执行 `npm publish`）
GitHub Release / tag：尚未创建（未执行 `git push` 或 GitHub API 写操作）
扩展市场：尚未同步、未创建 sync issue

## 一、S1 候选

- 版本：`package.json` 升到 `0.70.0`，`cortico.webUiClient` 与 `files` 指向最终资产 `lib/webui-reading-order-0c860c36b051.js`。
- WebUI：`corepack pnpm build:webui` 生成 `lib/webui.js` 与 `lib/webui-reading-order-0c860c36b051.js`，SHA-256 均为 `0c860c36b0513d3f2cbbebcd45e915c63be1a38708c8cc3c8c99e723544cb0cd`，与真实宿主 `E:\zcdfy\Coopanion\data\local-extensions\bookfish-0.69.0-trail-0c860c36b051-20261221` 当前加载文件一致。
- 发布材料：`CHANGELOG.md` 新增 `## 0.70.0`；`announcements.json` 顶部新增唯一 id `2026-12-23-0.70.0-midbook-switch-panel-performance` 与 `version: "0.70.0"`，旧条目全部保留；`assets/help/releases.json` 新增 `0.70.0` 记录并更新 `currentVersion`/`updatedAt`；`docs/release-0.70.0/RELEASE-NOTES.md` 已准备。
- 候选差异：默认关闭的「允许大肥鱼中途换书」开关及未读完书保护；书架/正在读/阅读计划/阅读足迹面板的状态合并、轮询优化、质量报告摘要与按需加载、`journal_open` 合并、标签页内存缓存、批量维护筛选。
- 中间试验资产 `lib/webui-reading-order-74ba98dbde1f.js`、`lib/webui-reading-order-037f746361b2.js`、`lib/webui-reading-order-387b11358284.js` 已移出工作树，备份在工单目录 `backup/intermediate-webui-assets/`，未进入 Git 或 npm 包。
- 未修改 Coopanion 程序、用户数据、其他项目或其他工单。

## 二、门禁与原始证据

| 命令 | 退出码 | 日志 |
|---|---|---|
| `corepack pnpm build:webui` | 0 | `logs/s1-build-webui.log` |
| `corepack pnpm describe:extension <bookfish>`（Cortico checkout） | 0 | `logs/s1-cortico-describe-extension.log` |
| `corepack pnpm typecheck` | 0 | `logs/s1-typecheck.log` |
| `corepack pnpm check:boundaries` | 0 | `logs/s1-check-boundaries.log` |
| `corepack pnpm check:help` | 0 | `logs/s1-check-help.log` |
| `corepack pnpm check:ssm --accept-review "用户于 2026-12-23 要求将当前真实宿主版本发布到 npm、GitHub 和扩展市场，批准当前候选共享区段用于本次发布"` | 0 | `logs/s1-check-ssm.log` |
| `corepack pnpm check:extension <bookfish>`（Cortico checkout） | 0 | `logs/s1-cortico-check-extension.log` |
| `corepack pnpm run verify:world -- --zip <runtime-1.12.0-bf1> --no-fetch` | 0 | `logs/s1-verify-world-no-fetch.log` |
| `corepack pnpm test -- --maxWorkers=2 --minWorkers=1` | 0 | `logs/s1-test.log` |
| `npm pack --json --pack-destination <workorder>/artifacts` | 0 | `logs/s1-npm-pack.json` |
| `npm whoami --registry=https://registry.npmjs.org` | 0 | `logs/s1-npm-whoami.log` |
| GitHub/GCM 凭据安全重检（只读/不写入） | 128 | `logs/s2-credential-recheck.log` |

- 全量测试：161 个测试文件、1528 条测试通过（`--maxWorkers=2 --minWorkers=1`）。全量测试后只补充了 `CHANGELOG.md` 与发布说明中的验证文字，未改代码、配置、动态或内置版本记录。
- `check:ssm`：`blocked=0 review=6 allowed=85`，按工单指定理由放行 `describe.json`、`src/config.ts`、`src/history.ts`、`src/library.ts`、`src/world.ts`、`tests/security/untrusted-book-content.test.ts`。
- `check:extension`：扩展检查通过，版本 0.70.0、WebUI `lib/webui-reading-order-0c860c36b051.js`，发布 URL 为 `/assets/extensions/cortico-world-bookfish/0.70.0/webui-reading-order-0c860c36b051.js`。
- `verify:world --no-fetch`：使用内置清单对应的 `bookfish-novel-runtime-1.12.0-bf1-win32-x64.zip`（SHA-256 `b9f16f858150a8370fb59a2c4df582b99f133b2b60419434c579d7485060b71e`），引擎/运行时可用，搜索步骤通过。

## 三、npm pack 候选

- 候选文件：工单目录 `artifacts/cortico-world-bookfish-0.70.0.tgz`
- tarball SHA-256：`44e2d9cf2edf3030f75c4c9b12b7397cc805ab9bac8efe127f0bbed9018f4e66`
- npm shasum：`b912c88dba7008f2837d24063ad9a9c92ff3d8ed`
- npm integrity：`sha512-Y8DGQIcSjjZS2KzNvgGS2+3ubMQt+C6hB7U+Z/hU7oZyGpY/dc+yUcyzp/X4aFthpZWk1Sj8A7vKRQ9YEoJWrw==`
- 包大小：1,893,319 bytes；解包大小：3,983,257 bytes；文件数：178
- 包内包含 `lib/webui-reading-order-0c860c36b051.js`；不包含中间试验资产、旧 WebUI bundle、`lib/webui.js`、测试、docs 或 evidence。

## 四、阻塞与未完成项

- S2 前安全重检 GitHub 凭据（`git push --dry-run`，设置 `GIT_TERMINAL_PROMPT=0` / `GCM_INTERACTIVE=never`，未写入）返回 `fatal: could not read Username for 'https://github.com': terminal prompts disabled`，退出码 128；本机 Git credential helper 为 `manager`，未安装 `gh`。未读取或输出任何凭据内容。
- 按 TASKBOOK 与用户指令停在发布前：未执行 `git push`、`npm publish`、tag、GitHub Release、扩展市场索引检查或 sync issue 创建；未生成 `complete.json`。
- 待凭据可用后按顺序继续：S2 先核对远端 `main` 无新提交、推送发布提交并验证 Raw `announcements.json` 含 0.70.0；S3 发布 npm 并复核 tarball、创建 `v0.70.0` tag 与 GitHub Release；S4 核验市场索引或创建 `[sync] cortico-world-bookfish` issue。
- npm registry 凭据已确认可用（`npm whoami` 返回 `oceanxuhaiao`）；当前唯一发布阻塞是 GitHub/GCM 凭据缺失。
