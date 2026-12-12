# BookFish 0.68.4 发布记录

发布日期：2026-12-02（Asia/Shanghai）  
发布提交：`93cc64b54ee50842f42284a6362b16250124a1bd`（`main`）  
标签：`v0.68.4`  
npm：`cortico-world-bookfish@0.68.4`（latest）  
GitHub Release：<https://github.com/oceanxuhaiao/bookfish/releases/tag/v0.68.4>  
Issue #4：已关闭（completed）

## 一、发布结果

| 项 | 结果 |
|---|---|
| npm 版本 | 0.68.4，latest |
| npm 发布时间 | 2026-12-02T07:43:50.783Z |
| npm shasum | `a3e7c87c3c04e84f019250774c1ead11ced4aedb` |
| npm integrity | `sha512-oFY0faoAnBITvj+htEMUUwo3CPaMhMy8JzM/wbgs+dWDCrh1b/Y7QnRpkwFAP2MjrNK1a6qXu4LML3KPgD4/jQ==` |
| npm 文件数 | 187 |
| 候选/下载 tarball SHA-256 | `400e8c1caf359cd9e8b9267cf35b3ebde7a0744da509ab3977a46c8362f33a09` |
| 下载复算 | 与候选完全一致 |
| GitHub Release | 公开，非 draft、非 prerelease |
| GitHub 资产 | tgz 3,897,897 字节、SHA256SUMS、RELEASE-NOTES.md |
| 在线动态 | Raw main 已包含 0.68.4 条目 |
| 市场同步 | **待手动触发**：令牌对 `Pal-AI-Lab/cortico-extensions` 只有 pull 权限，无法重开 issue #1215 |
| BookFish Issue #4 | 已评论并关闭 |

## 二、验证

- 最终发布提交 `93cc64b`：150 测试文件 / 1604 通过 / 1 既有 Windows skip。
- `typecheck`、`check:help`、`check:ssm`、`check:extension`、`verify:world --no-fetch`、`git diff --check` 通过。
- 真实 Windows 跨卷宿主验收：数据根 `D:\CoopanionIssue4Acceptance`、全文目录 `E:\BookFish-Issue4-Test`，操作系统返回 `EXDEV`；Coopanion GUI 设置/导入/阅读/重启恢复通过，全文目录无 `.tmp` 残留。
- 正式书库未参与试验，正式实例已恢复。

## 三、产物与证据

- npm 元数据：`evidence/release-0.68.4/npm-published.json`
- npm 下载复算：`evidence/release-0.68.4/npm-download-verified.json`
- 候选包清单：`evidence/release-0.68.4/npm-pack.json`
- GitHub Release：`evidence/release-0.68.4/github-release.json`
- 在线动态快照：`evidence/release-0.68.4/online-announcements.json`
- Issue #4：`evidence/release-0.68.4/issue4-closed.json`
- 市场同步状态：`evidence/release-0.68.4/market-sync.json`

## 四、市场同步说明

`Pal-AI-Lab/cortico-extensions#1215` 需要重新打开才会触发同步机器人，但当前本机保存的 GitHub 凭据对该仓库只有 `pull` 权限（`push/maintain/triage = false`），PATCH 返回 422。  
npm 与 GitHub Release 已发布，用户在有权限的账号下重新打开该 issue 即可让市场收录 0.68.4。
