# BookFish 0.68.3 发布记录

发布日期：2026-12-01（Asia/Shanghai）  
发布提交：`59c0f0766ee19f3160daa8d95ce578e32d288494`（`main`）  
标签：`v0.68.3`  
npm：`cortico-world-bookfish@0.68.3`（latest）  
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.68.3>  
市场同步 issue：<https://github.com/Pal-AI-Lab/cortico-extensions/issues/1215>

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.68.3，latest |
| npm 发布时间 | 2026-12-01T05:02:41.096Z |
| npm shasum | `b8a9725b9716e2d77e482d2c2da6d19914a54010` |
| npm integrity | `sha512-V2jUT2jwK3sYwmOGWLlexibMDZIGR4QXceL3mFHioxPoEFgS33Versyna3nqYRqYq1yTyKm4kqNZ/7kpL6grpw==` |
| 候选/已发布 tarball SHA-256 | `92d8e654cb835cb94a42cca38a631daf5969361fcd94def31238ee608bc4ee6f` |
| 下载复算 | 与候选完全一致 |
| GitHub Release | 公开，非 draft、非 prerelease |
| GitHub 资产 | tgz 3,896,360 字节，digest 与候选一致；SHA256SUMS、RELEASE-NOTES.md |
| 市场同步 | 机器人回执：`已收录 0.68.3 / Listed at 0.68.3`，issue 已关闭 |
| 在线动态 | Raw main 可读，语义与本地一致，含 0.68.3 条目 |

## 二、验证

- 最终发布提交 `59c0f07`：150 测试文件 / 1588 通过 / 1 既有 Windows skip。
- `typecheck`、`check:help`、`check:extension`、`verify:world --no-fetch`、`git diff --check` 通过。
- WebUI 重建与已提交 `lib/webui-reading-order-081218146410.js` 一致。
- npm 187 文件，不包含 tests/evidence/fixtures/announcements.json。
- 在线动态：<https://raw.githubusercontent.com/oceanxuhaiao/bookfish/main/announcements.json>
- SSM：负责人已签字（用户于 2026-12-01 确认并授权发布）。`check:ssm` 工具本身仍显示 `review=2`，因为它不保存人工签字状态；本次未用 `--accept-review` 伪造测试通过。

## 三、产物与证据

- npm 元数据：`evidence/release-0.68.3/npm-published.json`
- npm 下载复算：`evidence/release-0.68.3/npm-download-verified.json`
- GitHub Release：`evidence/release-0.68.3/github-release.json`
- 市场同步回执：`evidence/release-0.68.3/market-sync.json`
- 在线动态快照：`evidence/release-0.68.3/online-announcements.json`
- 候选 tarball：`E:/zcdfy/release-prep-0.68.3/cortico-world-bookfish-0.68.3.tgz`

## 四、已知边界

- 极少数“读后感保存后又给同一本连载追加章节”的旧记录，无法用当前书库证明历史 sourceHash，继续 fail-closed，需要旧备份或人工恢复。
- 模型偶尔生成不完整结尾的读后感（F2）仍不在本版本修复范围。
- 市场 WebUI 可能因索引 CDN 与宿主缓存延迟约 10 分钟显示 0.68.3。
- npm 0.68.3 的 README 内仍包含发布前的版本描述；仓库 README 已在发布后修正，后续补丁版本会带上。
- 发布后 `main` 可能包含仅保存发布证据的文档提交；正式代码标签 `v0.68.3` 仍指向 `59c0f07`。

## 五、回滚

- 应用回滚到 `v0.68.2`；不要删除用户书库。
- 本版本没有 Schema 迁移，旧版本读取现有数据无需转换。
- npm 版本不可覆盖；如需撤回，由发布负责人决定 deprecate/unpublish，不在本次记录中执行。
