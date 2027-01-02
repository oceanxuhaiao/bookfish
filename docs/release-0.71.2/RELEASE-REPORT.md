# BookFish 0.71.2 发布记录

发布日期：2027-01-02（Asia/Shanghai）
修复内容提交：`6a91f02c53f7a2fa587ee07a9cc15385582c62eb`
发布提交：`2a005382b56d9bbeb31f18556bcfb47ac2135c29`（`main`，分支 `release/0.71.2`）
标签：`v0.71.2`（annotated tag，tag object `f0591fd74d54c822e3b9054ff9eda050f506965f`，目标 `2a005382b56d9bbeb31f18556bcfb47ac2135c29`）
npm：`cortico-world-bookfish@0.71.2`（latest）
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.71.2>
市场同步 issue：<https://github.com/Pal-AI-Lab/cortico-extensions/issues/1593>

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.71.2，latest |
| npm 版本时间（registry） | `2027-01-02T05:14:10.931Z` |
| npm shasum | `0ce2cccabcfd14fc2532b62021f79b33b82e4118` |
| npm integrity | `sha512-NAVI52V3nZWdRLodSfLV70h5LgdbCxFiI6EnSfs+ZMkPu9uzfUvchGKuFghGPCAoKXmoAsgoeH5bz7gxSaDQhw==` |
| npm 文件数 | 185 |
| 候选/下载 tarball SHA-256 | `0dbee804a9e340ecb7411af50a76f2fee44fed96a9176eecbd1a4ef73957f90d` |
| npm 注册表 tarball 下载复算 | 与候选逐字节一致；shasum、integrity、文件数、package.json 版本与 WebUI 均匹配 |
| 发布提交 | `2a005382b56d9bbeb31f18556bcfb47ac2135c29`（main 从 `c03b6cf0a1a5e50e3e87a856e4bbdb72cf6ee0d5` 快进推送） |
| GitHub Release | 公开，非 draft、非 prerelease；ID `507266776`，published_at `2027-01-02T05:14:40Z` |
| Release 资产 | `cortico-world-bookfish-0.71.2.tgz`（1,942,697 B）、`RELEASE-NOTES.md`（1,601 B）、`SHA256SUMS`（101 B），均已通过 API 下载复核一致 |
| 在线动态 | Raw `announcements.json` HTTP 200，包含 `2027-01-02-0.71.2-update-matching-fix` / `0.71.2`，SHA-256 `0dfefdc318a7fcbcec37b21b347c75eb9cdba973b2ec19cebbc657f16486e34b` |
| 扩展市场 | issue #1593 已由 `github-actions[bot]` 添加 `sync` 标签、评论“已收录 0.71.2 / Listed at 0.71.2”并关闭为 completed；Raw 索引已为 `0.71.2` |
| 扩展市场索引 | `packages/cortico-world-bookfish.json` version `0.71.2`（SHA-256 `de014e7f2bb79a3e0310202671dad8497fe021d4cf1c1d6117273c0e6e97ce7d`） |

## 二、验证

- WebUI 产物 `lib/webui-reading-order-0127d8ee8e2b.js` SHA-256 为 `0127d8ee8e2b302c6b0324915fab0bb5dddafb759eaf59bf170330c8fed8d176`，与真实 Coopanion 宿主加载文件一致。
- 全量测试：166 个测试文件、1625 条通过。
- 两套 TypeScript 检查、`check:boundaries`、`check:help` 通过。
- `check:ssm`：blocked=0、review=4；已按用户明确发布授权登记 4 个共享区段（`src/library.ts`、`src/paged-book.ts`、`src/stream-import.ts`、`src/stream-index.ts`），未修改 `src/story/` 等 blocked 专属模块。
- Cortico 官方 `describe:extension`、`check:extension` 通过；Contracts: world v6 / provider v6 / bot v7。
- `verify:world --no-fetch` 通过；运行时 ZIP SHA-256 `b9f16f858150a8370fb59a2c4df582b99f133b2b60419434c579d7485060b71e`。
- 真实文件回归：`边缘_更新前_第1-1003章.txt` 与 `边缘_更新后_第1-1005章.txt` 可在不删除旧书的前提下追加第 1004～1005 章，重叠覆盖 100%。
- 发布后真实 Coopanion 宿主已切换到正式 `0.71.2` 包；Core PID `42384`，日志 `13:19:47` 记录 `World 已启动: bookfish`。

### GitHub Release 资产复核

| 资产 | 大小 | SHA-256 | asset id |
|---|---:|---|---:|
| `cortico-world-bookfish-0.71.2.tgz` | 1,942,697 B | `0dbee804a9e340ecb7411af50a76f2fee44fed96a9176eecbd1a4ef73957f90d` | `987787599` |
| `RELEASE-NOTES.md` | 1,601 B | `4d191df43545938420c25784fd9ab7831c5c724beb0b3ed072c1cc297d3d0605` | `987787818` |
| `SHA256SUMS` | 101 B | `9f0ec6321a23a853f5f0f26646c87dca98bb5fb756e101ec57ee44c2f0557a62` | `987787858` |

## 三、产物与证据

- npm 元数据：`docs/release-0.71.2/npm-published.json`
- npm 下载复算：`docs/release-0.71.2/npm-download-verified.json`
- GitHub Release：`docs/release-0.71.2/github-release.json`
- GitHub 资产：`docs/release-0.71.2/github-asset-*.json`
- GitHub 资产下载复核：`docs/release-0.71.2/github-asset-verification.json`
- 在线动态快照：`docs/release-0.71.2/online-announcements.json`
- 市场索引快照：`docs/release-0.71.2/market-package.json`
- 市场同步 issue/评论：`docs/release-0.71.2/market-sync.json`、`docs/release-0.71.2/market-sync-comment.json`
- 发布摘要：`docs/release-0.71.2/release-summary.json`
- 候选与 SHA256SUMS：`docs/release-0.71.2/candidate-sha256.txt`、`docs/release-0.71.2/SHA256SUMS`、`docs/release-0.71.2/npm-pack-files.txt`

## 四、说明

- 数据布局向后兼容，用户不需要重新导入已有书籍；原进度、手账、读后感、阅读顺序和分享记录保留。
- 旧书匹配使用只读的正确章节视图，不重写原分段和历史引用；确认追加只在原书末尾新增章节。
- 本次发布使用用户明确授权完成，未修改 Coopanion 程序或其他项目。
