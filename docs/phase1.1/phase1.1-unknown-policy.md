# Phase 1.1 UNKNOWN 统一策略

## 统一规则

统一准入 `assessAdmission()` 仍是唯一质量准入：

- N0–N3：允许。
- N4：阻止正常入架。
- UNKNOWN：允许保留，标记审查不可用。
- 审查不可用不等于 N0，也不等于 N4。

## 本地入口

`Library.importFile` 已捕获 `processFile` 技术异常：

- 记录 `integrityUnavailable`（阶段、原因、可重试、缺失项）。
- 保留原始文件。
- 书架保留正文，`completeness.state=UNKNOWN`，`completeBookStatus=UNVERIFIED`。
- 不生成 N0，不推进阅读进度。

I02 worker、I03 同步 finish、I04 面板 import、I05 bytes、I06/I07/I08 批量/ZIP、I09 EPUB/PDF 均复用该路径。

## 传统小说引擎

Phase 1 时引擎在 `processFile` 抛错时直接让任务失败，只保留下载目录。Phase 1.1 改为：

- `runCandidate` 捕获统一审查技术异常。
- 记录 `integrity_report_failed` 警告。
- 不带 `options.integrity` 继续调用 importer。
- Library 再执行一次审查；若仍失败，记录 `integrityUnavailable` 并保留正文。
- 任务状态为 complete，书架上书带 UNKNOWN；若连报告/失败状态都无法持久化，Library 的导入事务失败并保留原件/下载目录。
- 自主获取的 N3 残本确认策略不变；UNKNOWN 不是 N3，不触发残本确认。
- `importPartial` 重新审查失败时也按 UNKNOWN 继续，不抛 N4。

## 入口一致性

`tests/phase1-novel-pipeline.test.ts` 新增：

- 注入 `library.processor.processDirect` 抛错。
- 引擎任务完成并入架。
- 书架 `integrity` 为空、`integrityUnavailable.available=false`、`completeness.state=UNKNOWN`、`completeBookStatus=UNVERIFIED`、`confirmedChars=0`、保留文件存在。
- 警告包含 `integrity_report_failed`。

`tests/phase1-entry-matrix.test.ts` 的 UNKNOWN 用例验证本地 bytes 入口同样记录 UNKNOWN，不生成 N0。

## 模型复核失败

复核失败仍由 `IntegrityReviewQueue` 保留案件和本地异常：

- 无效 JSON/证据 ID/decision：case invalid，累计次数。
- 主会话不可用/超时：事件未送达，节流重试。
- World 重启：pending 文件恢复。
- 重复提交：already_applied。
- 报告过期：不应用旧结论。

模型失败不会删除正文或把报告变成 N0。

## 操作差异

自主获取的 N3 partial confirmation、任务卡状态和下载续传属于来源操作策略，不是第二套质量判断。质量准入仍是 `assessAdmission`。

## 结论

UNKNOWN 策略：PASS（本地与引擎统一为 UNKNOWN 保留；技术失败不伪装 N0/N4）。
