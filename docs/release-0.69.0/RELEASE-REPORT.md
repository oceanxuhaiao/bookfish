# BookFish 0.69.0 发布记录

发布日期：2026-12-13（Asia/Shanghai）
发布提交：`f25809644d946f94a7d2996bfca138116ba79ce5`（`main`）
标签：`v0.69.0`
npm：`cortico-world-bookfish@0.69.0`（latest）
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.69.0>
市场同步 issue：<https://github.com/Pal-AI-Lab/cortico-extensions/issues/1363>

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.69.0，latest |
| npm 发布时间 | 2026-12-12T16:24:11.021Z |
| npm shasum | `60916f8aa2934cbfb9c4f123fe719e67b8cf4f85` |
| npm integrity | `sha512-o/nN7TQHF5+kaemQ6msf1qlMwR70YDDfy2SIeMHyG8OjTQNfGCSvXrDRsBU2sINTKHcAKkNEBrInLUCEwfFY+w==` |
| npm 文件数 | 165 |
| 候选/下载 tarball SHA-256 | `91ada9bdccbc3bbf365eb37e78a0cf56f5417c27f89e1b82cee2031e07f54977` |
| 下载复算 | 与候选完全一致 |
| GitHub Release | 公开，非 draft、非 prerelease；assets 为 tgz、SHA256SUMS、RELEASE-NOTES.md |
| 在线动态 | Raw main 已包含 0.69.0 条目 |
| 扩展市场 | `packages/cortico-world-bookfish.json` 的 `version` 已为 0.69.0 |
| 市场同步 | issue #1363 已创建，标签 `sync` |

## 二、验证

- 最终发布提交：131 个测试文件 / 1376 项通过，双端类型检查 0 错误。
- `check:help`、`check:ssm`（用户明确批准 8 个共享文件）、官方 `check:extension` 均通过。
- npm 包下载复算与候选 SHA-256 完全一致。
- 真实 WebUI 已观察质量面板；0.69.0 最终候选隔离宿主 27 项 PASS、0 FAIL（`docs/release-0.69.0/host-acceptance/results.json`）。
- 真实宿主已安装 0.69.0 并确认 World 加载；WebUI 指向 `0.69.0/webui-reading-order-1c94a18fc100.js`。
- 生产超时复测：笔趣阁365 与新笔趣阁成功，少年小说网保持 BLOCKED。
- 浏览器零服务、Java Bridge 和主会话复核保持通过。

## 三、产物与证据

- npm 元数据：`evidence/release-0.69.0/npm-published.json`
- npm 时间：`evidence/release-0.69.0/npm-time.json`
- npm 下载复算：`evidence/release-0.69.0/npm-download-verified.json`
- 候选包清单：`evidence/release-0.69.0/npm-pack.json`
- GitHub Release：`evidence/release-0.69.0/github-release.json`
- GitHub 资产：`evidence/release-0.69.0/github-asset-*.json`
- 在线动态快照：`evidence/release-0.69.0/online-announcements.json`
- 市场 issue：`evidence/release-0.69.0/market-sync.json`
- 市场包索引：`evidence/release-0.69.0/market-package.json`
- 发布摘要：`evidence/release-0.69.0/release-summary.json`
- 候选与 SHA256SUMS：`evidence/release-0.69.0/`

## 四、说明

- npm 11 的暂存发布流程曾显示 staged 状态；最终 `dist-tags.latest` 已指向 0.69.0，下载包与候选一致。
- 扩展市场通过 npm 索引自动更新；`[sync]` issue #1363 已创建。
- 本次没有修改 Persona Memory、StoryStore 或正式阅读进度；真实宿主安装使用独立本地扩展链接，并在重启后确认加载。
