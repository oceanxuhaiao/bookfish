# Phase 1 Library 与数据兼容

## Schema

- 磁盘 Library 文件：schema 8（0.68.4 已有），本次没有升级或重写整个书架格式。
- 内存 `LibraryState`：schema 4（`LIBRARY_STATE_SCHEMA`），本次没有提高。
- 导入任务、质量报告、完整性证明各自带版本字段，避免把报告版本误当成书架 schema。

## 新增字段（字段级兼容）

`BookEntry` 可选增加：

- `integrity`：质量摘要、报告 ID、报告路径与 SHA-256。
- `qualityReport`：有界报告明细。
- `integrityUnavailable`：结构化审查不可用原因。
- `completeness`：N0–N4/UNKNOWN、完整性三态、`completeBook`、`partial`。
- `originalFile`：保留的原始文件引用。

旧记录没有这些字段时照常读取；不会在读取时补造 N0 报告。展示层显示“尚无有效质量报告；不能视为质量正常或全本完整”。

## 旧数据

- 0.68.4 书架、部分下载、旧章节数据、旧完整性布尔字段、缺新报告的历史记录均可打开。
- 旧 `complete=false` 不被直接解释为 `CONFIRMED_INCOMPLETE`；缺少可靠证据时保持 `UNVERIFIED`。
- 未知字段通过 `validateState`/hydrate 保留；`tests/phase1-local-quality.test.ts` 在顶层和 book entry 写入未来字段，重开、JSON 备份、archive 恢复后仍存在。
- 历史报告指向的文件不存在或哈希不符时，不使用该摘要；需要时重新审查。

## 备份与恢复

测试覆盖：

- JSON 导出/恢复。
- `.bfbak` archive 写出、截断拒绝、元数据损坏拒绝。
- 独立目录恢复质量报告与证据；报告文件不可用时保留摘要而不伪造。
- 恢复后书籍 key、阅读进度、确认字数和质量状态保持一致。
- 未知字段保留。

## 文件系统可靠性

- 同盘提交、跨盘提交（EXDEV）保留 0.68.4 修复。
- 跨卷批量导入在 `tests/import-batch-run.test.ts` 覆盖：单本、整批、重复本、单本失败隔离、ENOSPC 后从暂存重试、中断恢复、并发共享 blob。
- 哈希不一致时拒绝提交并保留原件。
- 事务中断不会把半成品加入书架；重启后未完成批次保留记录。

## 阅读体验与核心数据

- 导入与质量审查不改变 `confirmedChars`，不选择当前书，不加入阅读计划。
- 质量状态更新通过 `updateIntegrityByReport` 只修改质量/完整性字段，测试验证已确认进度不变。
- Selection、阅读顺序、阅读计划、手账、阅读足迹接口未重写。
- Persona Memory、StoryStore、阅读人格、历史读后感没有迁移或重写；SSM 关闭语义保持。
- 质量审查不会重置阅读进度，也不会把导入变成已读。

## 结论

Library 兼容：PASS。

没有全库迁移；新增字段可选、未知字段保留、旧书可读。唯一需要人工关注的是旧书没有新报告时保持“未审查”，这是有意设计，不是数据损坏。
