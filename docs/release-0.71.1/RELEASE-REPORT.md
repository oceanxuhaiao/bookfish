# BookFish 0.71.1 发布记录

发布日期：2026-12-30（Asia/Shanghai）
发布内容提交：`bce4858c2f819a05f513327b26284190c232a2f3`
发布提交：`ab038a810fc3343d73788567a649975737563be1`（`main`，分支 `release/0.71.1`）
标签：`v0.71.1`（annotated tag，tag object `b335f71db47d05437781479f20296f21a03a58d0`，目标 `ab038a810fc3343d73788567a649975737563be1`）
npm：`cortico-world-bookfish@0.71.1`（latest）
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.71.1>
市场同步 issue：<https://github.com/Pal-AI-Lab/cortico-extensions/issues/1562>

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.71.1，latest |
| npm 版本时间（registry） | `2026-12-30T16:12:03.926Z` |
| npm shasum | `cf03ce2203ff0d3517f172c84bf3e507b7d3f76e` |
| npm integrity | `sha512-kbqR1CH1W2PurV0GaUteDXRjJnbDX26PNehrUsioadjkUqfm07DHc4HVGfpQ714AF2zRG6qtyTvfYi4NXxjwZw==` |
| npm 文件数 | 184 |
| 候选/下载 tarball SHA-256 | `8d68fed2a391c04d491385ef1cf2452eb300d68cd3a9f895873b507bbe88c93b` |
| npm 注册表 tarball 下载复算 | 与候选逐字节一致；shasum、integrity、文件数、package.json 版本与 WebUI 均匹配 |
| 发布提交 | `ab038a810fc3343d73788567a649975737563be1`（main 从 `a4688726a7324e447ff480d9767d5d25c035b546` 快进推送） |
| GitHub Release | 公开，非 draft、非 prerelease；ID `504183727`，published_at `2026-12-30T16:12:40Z` |
| Release 资产 | `cortico-world-bookfish-0.71.1.tgz`（1,940,309 B）、`RELEASE-NOTES.md`（1,419 B）、`SHA256SUMS`（101 B），均已通过 API 下载复核一致 |
| 在线动态 | Raw `announcements.json` HTTP 200，包含 `2026-12-30-0.71.1-epub-pdf-update` / `0.71.1`，SHA-256 `00bb5954d027f38fd643d6b155159a0ab7bbca91a4436c258e6b4fa43f22f1b4` |
| 扩展市场 | issue #1562 已由 `github-actions[bot]` 添加 `sync` 标签、评论“已收录 0.71.1 / Listed at 0.71.1”并关闭为 completed；Raw 索引已为 `0.71.1` |
| 扩展市场索引 | `packages/cortico-world-bookfish.json` version `0.71.1`（SHA-256 `dfaf13be16100d44a9110de93bf7f747637db343397294e36a0b4cf50a800953`） |

## 二、验证

- WebUI 产物 `lib/webui-reading-order-0127d8ee8e2b.js` SHA-256 为 `0127d8ee8e2b302c6b0324915fab0bb5dddafb759eaf59bf170330c8fed8d176`，与真实 Coopanion 宿主加载的候选一致。
- 全量测试：166 个测试文件、1619 条通过。
- 两套 TypeScript 检查、`check:boundaries`、`check:help` 通过。
- `check:ssm`：blocked=0、review=2；已按用户明确发布授权登记 2 个共享区段（`src/library.ts`、`src/world.ts`），未修改 `src/story/` 等 blocked 专属模块。
- Cortico 官方 `describe:extension`、`check:extension` 通过；Contracts: world v6 / provider v6 / bot v7。
- `verify:world --no-fetch` 通过；运行时 ZIP SHA-256 `b9f16f858150a8370fb59a2c4df582b99f133b2b60419434c579d7485060b71e`。
- 发布前远端 `main` 核对为 `a4688726a7324e447ff480d9767d5d25c035b546`，无新提交，普通快进推送，无强制推送。
- 发布后真实 Coopanion 宿主已切换到 npm `0.71.1` 的解包快照并重启 Core；Core PID `46488`，日志 `00:35:09` 记录 `World 已启动: bookfish`。

### GitHub Release 资产复核

| 资产 | 大小 | SHA-256 | asset id |
|---|---:|---|---:|
| `cortico-world-bookfish-0.71.1.tgz` | 1,940,309 B | `8d68fed2a391c04d491385ef1cf2452eb300d68cd3a9f895873b507bbe88c93b` | `972680793` |
| `RELEASE-NOTES.md` | 1,419 B | `e99f02d268009fae26f6b46abca075dddee81920cf60fe58549231c97de05d62` | `972763762` |
| `SHA256SUMS` | 101 B | `bcfa67f9ac42ce9a46c6eb431c2ed75dd0229a4bedfd8ae061bb767c866f1220` | `972681930` |

## 三、产物与证据

- npm 元数据：`docs/release-0.71.1/npm-published.json`
- npm 下载复算：`docs/release-0.71.1/npm-download-verified.json`
- GitHub Release：`docs/release-0.71.1/github-release.json`
- GitHub 资产：`docs/release-0.71.1/github-asset-*.json`
- GitHub 资产下载复核：`docs/release-0.71.1/github-asset-verification.json`
- 在线动态快照：`docs/release-0.71.1/online-announcements.json`
- 市场索引快照：`docs/release-0.71.1/market-package.json`
- 市场同步 issue/评论：`docs/release-0.71.1/market-sync.json`、`docs/release-0.71.1/market-sync-comment.json`
- 发布摘要：`docs/release-0.71.1/release-summary.json`
- 候选与 SHA256SUMS：`docs/release-0.71.1/candidate-sha256.txt`、`docs/release-0.71.1/SHA256SUMS`、`docs/release-0.71.1/npm-pack-files.txt`

## 四、说明

- 数据布局向后兼容，用户不需要重新导入已有书籍；原进度、手账、读后感、阅读顺序和分享记录保留。
- 本次为 `0.71.1` 补丁发布：在既有「更新这本书」上增加 EPUB / 带文字层 PDF 支持，不改变已发布的数据格式。
- 未修改 Coopanion 程序或其他项目；本次发布使用用户明确授权完成。
