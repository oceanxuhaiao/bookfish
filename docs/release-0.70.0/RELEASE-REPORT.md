# BookFish 0.70.0 发布记录

发布日期：2026-12-23（Asia/Shanghai）
发布提交：`b6bb4c3abe933748971524399408489194bff9c2`（`main`，分支 `codex/bookfish-069-clean`）
标签：`v0.70.0`（annotated tag，目标 `b6bb4c3abe933748971524399408489194bff9c2`）
npm：`cortico-world-bookfish@0.70.0`（latest）
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.70.0>
市场同步 issue：<https://github.com/Pal-AI-Lab/cortico-extensions/issues/1470>

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.70.0，latest |
| npm 版本时间（registry） | 2026-12-23T03:03:33.924Z |
| npm shasum | `b912c88dba7008f2837d24063ad9a9c92ff3d8ed` |
| npm integrity | `sha512-Y8DGQIcSjjZS2KzNvgGS2+3ubMQt+C6hB7U+Z/hU7oZyGpY/dc+yUcyzp/X4aFthpZWk1Sj8A7vKRQ9YEoJWrw==` |
| npm 文件数 | 178 |
| 候选/下载 tarball SHA-256 | `44e2d9cf2edf3030f75c4c9b12b7397cc805ab9bac8efe127f0bbed9018f4e66` |
| npm 注册表 tarball 下载复算 | 与候选逐字节一致；shasum、integrity、文件数、package.json 版本与 WebUI 均匹配 |
| 发布提交 | `b6bb4c3abe933748971524399408489194bff9c2`（main 从 `b7e6aef` 快进推送） |
| GitHub Release | 公开，非 draft、非 prerelease；ID `493941512`，published_at `2026-12-23T03:06:35Z` |
| Release 资产 | `cortico-world-bookfish-0.70.0.tgz`（1,893,319 B）、`SHA256SUMS`（100 B）、`RELEASE-NOTES.md`（3,591 B），均已上传并经 API 下载复核一致 |
| 在线动态 | Raw `announcements.json` HTTP 200，包含 `2026-12-23-0.70.0-midbook-switch-panel-performance` / `0.70.0` |
| 扩展市场 | issue #1470 已由 `github-actions[bot]` 自动添加 `sync` 标签、评论“已同步一次。/ Synced.”并关闭（completed）；Raw 索引已为 `0.70.0` |
| 扩展市场索引 | `packages/cortico-world-bookfish.json` version `0.70.0`（SHA-256 `a4039db1c1bfc9c8ca4944c8af725b8a3a65ba67b826ede49654d55e4d4589ca`） |

## 二、验证

- 最终发布提交：WebUI 产物 `lib/webui-reading-order-0c860c36b051.js` SHA-256 `0c860c36b0513d3f2cbbebcd45e915c63be1a38708c8cc3c8c99e723544cb0cd`，与真实宿主当前加载文件一致。
- 全量测试：161 个测试文件、1528 条通过（`--maxWorkers=2 --minWorkers=1`）；全量测试后只补充了 `CHANGELOG.md` 与发布说明的验证文字，未改代码、配置、动态或内置版本记录。
- 两套 TypeScript 检查、`check:boundaries`、`check:help` 通过。
- `check:ssm --accept-review`（工单指定理由）：`blocked=0 review=6`，放行 6 个共享文件。
- Cortico 官方 `describe:extension`、`check:extension` 与 `verify:world --no-fetch` 通过。
- 发布前 S1 候选本地提交：`108d3fdb58ce43c7f46f6062026640a3dc996a5b`；候选校验与包清单提交：`b6bb4c3abe933748971524399408489194bff9c2`。
- 远端 `main` 推送前核对为 `b7e6aef7d34968b7a27a9aa061e652d0b704e580`（无新提交，是发布提交祖先），普通快进推送，无强制推送。
- npm 注册表 tarball 下载复算一致；GitHub Release 三个资产 API 下载 SHA-256 与本地一致（见下）。

### GitHub Release 资产复核

| 资产 | 大小 | SHA-256 | asset id |
|---|---|---|---|
| `cortico-world-bookfish-0.70.0.tgz` | 1,893,319 B | `44e2d9cf2edf3030f75c4c9b12b7397cc805ab9bac8efe127f0bbed9018f4e66` | `925423846` |
| `RELEASE-NOTES.md` | 3,591 B | `17d45d04efe9824cd0e973b21e52f823a212cebe683777bf6f4f39a1bb5430e4` | `925428740` |
| `SHA256SUMS` | 100 B | `5fc46a0804d8229b5a1064a2db608588804f9477b85036272daafa98e521a931` | `925428227` |

### 市场同步细节

- 市场索引初次读取为 `0.69.0`，因此按工单创建 `[sync] cortico-world-bookfish` issue #1470（正文含 `package: cortico-world-bookfish`、`version: 0.70.0`、原因）。
- 直接使用授权凭据给 issue 追加标签的 API 请求返回 HTTP 403 `Must have admin rights to Repository.`（`Pal-AI-Lab/cortico-extensions` 无仓库管理权），已如实记录；随后 `github-actions[bot]` 于 `2026-12-23T03:12:55Z` 自动添加 `sync` 标签，并于 `03:15:48Z` 评论“已同步一次。/ Synced. - cortico-world-bookfish: 已收录 0.70.0 / Listed at 0.70.0”后关闭为 `completed`。
- 最终 issue 状态：`closed` / `state_reason: completed`，`labels: ["sync"]`，`closed_by: github-actions[bot]`。
- `https://raw.githubusercontent.com/Pal-AI-Lab/cortico-extensions/main/packages/cortico-world-bookfish.json` 最终核验（`2026-12-23T03:22:26Z`）为 `0.70.0`；此前 Raw CDN 短暂返回缓存的 `0.69.0`，GitHub Contents API 已显示 `0.70.0`。

## 三、产物与证据

- 工单证据：`runs/BF-RELEASE-20261223-01/evidence.json`、`progress.json`、`logs/`、`artifacts/`
- npm 元数据：`docs/release-0.70.0/npm-published.json`
- npm 下载复算：`docs/release-0.70.0/npm-download-verified.json`
- GitHub Release：`docs/release-0.70.0/github-release.json`
- GitHub 资产：`docs/release-0.70.0/github-asset-*.json`
- 在线动态快照：`docs/release-0.70.0/online-announcements.json`
- 市场索引快照：`docs/release-0.70.0/market-package.json`
- 市场同步 issue/评论：`docs/release-0.70.0/market-sync.json`、`docs/release-0.70.0/market-sync-comment.json`
- 发布摘要：`docs/release-0.70.0/release-summary.json`
- 候选与 SHA256SUMS：`docs/release-0.70.0/candidate-sha256.txt`、`docs/release-0.70.0/SHA256SUMS`、`docs/release-0.70.0/npm-pack-files.txt`

## 四、说明与剩余项

- 未修改 Coopanion 程序、用户数据、其他项目或其他工单；未读取或记录任何凭据/token；未使用强制推送；未覆盖已发布的 npm 0.70.0。
- 实施端未自审；等待桌面独立审核写 `review.json` / `review_rounds.jsonl`。
- 无公开操作阻塞；市场索引已核验为 `0.70.0`，无待同步项。
