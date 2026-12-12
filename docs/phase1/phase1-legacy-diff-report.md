# Phase 1 新旧质量门禁差分报告

- 机器可读结果：`evidence/legacy-diff.json`
- 旧实现：`tests/fixtures/legacy-novel-integrity.ts`（历史夹具，不进入运行时）
- 新实现：`ContentProcessor` + `ContentIntegrityService` + `assessAdmission`

## 结果

| 案例 | 旧门禁 | 新状态 | 新准入 | 变化 |
|---|---|---|---|---|
| 完整目录 + 三章正文 | complete=true | N0_NORMAL | 允许 | 语义一致 |
| 目录三章只取得两章 | complete=false, missing_chapter | N3_CONFIRMED_PARTIAL | 允许（残本） | 旧拒绝 → 新保留 |
| 重复章节号、正文不同 | complete=false, duplicate_chapter_body | N3_CONFIRMED_PARTIAL | 允许 | 旧拒绝 → 新保留 |
| 获取后目录标题变化 | complete=false, catalog_changed | N2_UNCERTAIN | 允许（未验证） | 旧拒绝 → 新复核 |
| 一章明显过短 | complete=false, short_chapter | N1_WARNING | 允许 | 旧拒绝 → 新警告 |
| 所有章节正文为空 | complete=false, empty_chapter | N4_UNUSABLE | 阻止 | 语义一致 |

## 结论

- 旧门禁在 4 个可读案例中提前拒绝；新体系保留正文并给出 N1/N2/N3 状态。
- 唯一阻止正常入架的是 N4，与任务书语义一致。
- 旧 `complete=false` 不再自动映射为 `CONFIRMED_INCOMPLETE`；目录变化保持 UNVERIFIED，缺章有直接证据时为 CONFIRMED_INCOMPLETE。
- 差分只用于回归比较，不构成运行时第二套判断。
