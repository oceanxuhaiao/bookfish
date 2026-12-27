# BookFish 0.71.0 发布记录

发布日期：2026-12-28（Asia/Shanghai）
发布内容提交：`29d6190840916552b57810eee5275e9f663f32c1`
发布提交：`a79860b95e27a7006b69b1b61b363be7defe01d4`（`main`，分支 `release/0.71.0`）
标签：`v0.71.0`（annotated tag，tag object `03f21ebc7498b4ebee3c54cb8b13836652c435e4`，目标 `a79860b95e27a7006b69b1b61b363be7defe01d4`）
npm：`cortico-world-bookfish@0.71.0`（latest）
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.71.0>
市场同步 issue：<https://github.com/Pal-AI-Lab/cortico-extensions/issues/1533>

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.71.0，latest |
| npm 版本时间（registry） | `2026-12-27T16:43:17.949Z` |
| npm shasum | `21afc0a290958d62cf6613b5cc5fa5b400dab3ac` |
| npm integrity | `sha512-jnVm4Xt1fNa9IIpl+H/NrLRdllS50kSr2a/ETqAcYgGq2twk0JJUx7aDA7IHGYoOJXaBx6NPeqf+eymID2fkzg==` |
| npm 文件数 | 183 |
| 候选/下载 tarball SHA-256 | `154beb64377f23befe69f64cd342828d1b7085981e21c8f6c6e5962b9dbd18c8` |
| npm 注册表 tarball 下载复算 | 与候选逐字节一致；shasum、integrity、文件数、package.json 版本与 WebUI 均匹配 |
| 发布提交 | `a79860b95e27a7006b69b1b61b363be7defe01d4`（main 从 `bf4d95422a827a542c35266e17ec17d1beb9eb44` 快进推送） |
| GitHub Release | 公开，非 draft、非 prerelease；ID `499776528`，published_at `2026-12-27T16:48:08Z` |
| Release 资产 | `cortico-world-bookfish-0.71.0.tgz`（1,937,661 B）、`RELEASE-NOTES.md`（2,950 B）、`SHA256SUMS`（101 B），均已通过 API 下载复核一致 |
| 在线动态 | Raw `announcements.json` HTTP 200，包含 `2026-12-28-0.71.0-book-update` / `0.71.0`，SHA-256 `b161c913b11a46b4039cdbbdb7dda7a0014dc0d7a26ecf59a1a3e9a29dd093e0` |
| 扩展市场 | issue #1533 已由 `github-actions[bot]` 添加 `sync` 标签、评论“已收录 0.71.0 / Listed at 0.71.0”并关闭为 completed；Raw 索引已为 `0.71.0` |
| 扩展市场索引 | `packages/cortico-world-bookfish.json` version `0.71.0`（SHA-256 `6321f3e50bf1c013b0057ccc11bc9403ce376c6a83ffae4c68d4399b32438cd0`） |

## 二、验证

- WebUI 产物 `lib/webui-reading-order-5a07659cee09.js` SHA-256 为 `5a07659cee09c2db9136c33d9994f6d1f1fafa503c0d0af01a4e7f41754ab30c`，与真实 Coopanion 宿主当前加载文件一致。
- 全量测试：166 个测试文件、1617 条通过。
- 两套 TypeScript 检查、`check:boundaries`、`check:help` 通过。
- `check:ssm`：blocked=0、review=3；按用户明确发布授权登记 3 个共享区段变更（`src/library.ts`、`src/paged-book.ts`、`src/world.ts`），未修改 `src/story/` 等 blocked 专属模块。
- Cortico 官方 `describe:extension`、`check:extension` 通过；Contracts: world v6 / provider v6 / bot v7。
- `verify:world --no-fetch` 通过；运行时 ZIP SHA-256 `b9f16f858150a8370fb59a2c4df582b99f133b2b60419434c579d7485060b71e`。
- 发布前远端 `main` 核对为 `bf4d95422a827a542c35266e17ec17d1beb9eb44`，无新提交，普通快进推送，无强制推送。

### GitHub Release 资产复核

| 资产 | 大小 | SHA-256 | asset id |
|---|---|---|---|
| `cortico-world-bookfish-0.71.0.tgz` | 1,937,661 B | `154beb64377f23befe69f64cd342828d1b7085981e21c8f6c6e5962b9dbd18c8` | `953324447` |
| `RELEASE-NOTES.md` | 2,950 B | `55df3e45073e16aeae797395efb64c210676f94787df6645c97f5f7bf743c314` | `953325047` |
| `SHA256SUMS` | 101 B | `80e5362bf79e27e239cef96ddee00f785f5a31f2ce7da0f37de563d603949cbe` | `953324938` |

## 三、产物与证据

- npm 元数据：`docs/release-0.71.0/npm-published.json`
- npm 下载复算：`docs/release-0.71.0/npm-download-verified.json`
- GitHub Release：`docs/release-0.71.0/github-release.json`
- GitHub 资产：`docs/release-0.71.0/github-asset-*.json`
- GitHub 资产下载复核：`docs/release-0.71.0/github-asset-verification.json`
- 在线动态快照：`docs/release-0.71.0/online-announcements.json`
- 市场索引快照：`docs/release-0.71.0/market-package.json`
- 市场同步 issue/评论：`docs/release-0.71.0/market-sync.json`、`docs/release-0.71.0/market-sync-comment.json`
- 发布摘要：`docs/release-0.71.0/release-summary.json`
- 候选与 SHA256SUMS：`docs/release-0.71.0/candidate-sha256.txt`、`docs/release-0.71.0/SHA256SUMS`、`docs/release-0.71.0/npm-pack-files.txt`

## 四、说明

- 数据布局向后兼容，用户不需要重新导入已有书籍；原进度、手账、读后感、阅读顺序和分享记录保留。
- 未修改 Coopanion 程序、其他项目或自动化配置；未读取或记录任何凭据/token。
- 市场 Raw 索引短暂受 CDN 缓存影响，最终已核验为 `0.71.0`。
