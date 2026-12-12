# Phase 1 旧质量门禁清理

## 删除的运行时模块

- `src/novel-integrity.ts` 已删除。
- `src/txt-acquisition/` 整个目录已删除。
- 所有 `assessNovelDownload` 运行时调用已删除；该函数只保留在 `tests/fixtures/legacy-novel-integrity.ts`，用于历史差分，不进入构建产物。

## 清理的决策点

| 旧行为 | 现在 |
|---|---|
| 目录 `issues.length > 0` 直接拒绝 | 只形成统一审查证据；N2/N3 保留正文 |
| `complete=false` 直接拒绝 | 由完整性三态和 N0–N4 决定；只有 N4 阻止入架 |
| 旧目录完整率/章节数量阈值否决 | 不再参与运行时准入；缺章/重复形成异常证据 |
| 旧质量评分决定入架 | 删除；不再有质量分数门禁 |
| Library 旧质量拒绝 | 删除；Library 只校验报告哈希与准入不变量 |
| 传统引擎下载后再次旧判断 | 删除；下载完成后只调用一次统一审查 |
| 不同入口各自旧规则 | 全部收敛到 `ContentProcessor` / `assessAdmission` |

## 保留的安全边界

以下不是质量门禁，未删除：

- 来源 ID、Host、bookPath、来源授权范围。
- 网络连接与超时、传输失败、续传校验。
- 文件大小、类型、哈希一致性、ZIP 路径穿越、压缩炸弹限制。
- 无法解码、完全无正文、N4 不可用正文。
- 业务身份匹配与“精确候选”选择（不读取正文质量的目录/来源可用性检查）。

## 差分证据

`evidence/legacy-diff.json` 用历史夹具和新统一审查对同一案例做差分：

| 案例 | 旧门禁 | 新状态 | 新准入 |
|---|---|---|---|
| 完整目录与三章正文 | 允许 | N0_NORMAL | 允许 |
| 目录三章只取得两章 | 拒绝（missing_chapter） | N3_CONFIRMED_PARTIAL | 允许，按残本 |
| 重复章节号且正文不同 | 拒绝（duplicate_chapter_body） | N3_CONFIRMED_PARTIAL | 允许，保留证据 |
| 获取后目录标题变化 | 拒绝（catalog_changed） | N2_UNCERTAIN | 允许，保持未验证 |
| 一章明显过短 | 拒绝（short_chapter） | N1_WARNING | 允许 |
| 所有章节正文为空 | 拒绝（empty_chapter） | N4_UNUSABLE | 阻止，保留原件 |

差分显示旧门禁把多个可读案例提前拒绝；新体系只在 N4 拒绝，并把其余案例降级为警告/待复核/残本。

## 运行时搜索证据

- `grep -rn "assessNovelDownload|novel-integrity" src`：无运行时命中。
- `src/novel-fetch.ts` 的 `preflight` 只检查目录可达性和非空，不返回质量问题。
- `Library` 不导入旧完整性模块。

## 结论

旧门禁清理：PASS。

旧质量门禁已退出运行时最终决策；旧名称仅存在于历史测试夹具和迁移说明中。传输、安全与文件系统保护仍然有效。
