# Phase 1 单元与静态检查报告

## 执行

- 工作树：`output/quality-review-0.68.4-worktree`
- 命令：`npm run typecheck`
- 结果：PASS。`tsc --noEmit` 与 `tsc -p tsconfig.web.json --noEmit` 均为 0 错误。
- 日志：`evidence/typecheck-final.log`

## 全量测试

- 命令：`npm test`（先重建 import-worker/zip-worker，再 `vitest run`）
- 结果：**130 个测试文件全部通过，1348 项测试全部通过，0 失败**。
- 日志：`evidence/full-tests-final.log`
- 耗时：约 69 秒（测试执行约 1003 秒合计，Vitest 并行）。

## 本阶段新增/重点测试

| 文件 | 覆盖 |
|---|---|
| `tests/content-integrity.test.ts` | N0–N4、目录/正文异常、证明事实、模型结果校验、UNKNOWN 不伪装 N0 |
| `tests/content-integrity-remediation.test.ts` | 模型失败、裁定边界、完整性三态、报告缓存 |
| `tests/content-processing.test.ts` | 统一准入、身份独立、完整性不阻断 |
| `tests/integrity-review-queue.test.ts` | 案件持久化、幂等提交、无效重试、过期 |
| `tests/integrity-review-reliability.test.ts` | 投递失败、重启恢复、重复应用、主会话工具回执 |
| `tests/phase1-local-quality.test.ts` | 实际本地入口、单次扫描、报告复用/篡改、N4 原件、未知字段、备份恢复、6000 单元截限、EPUB/PDF |
| `tests/phase1-entry-matrix.test.ts` | I02–I05 同文本同状态；worker N0/N3/N4；UNKNOWN |
| `tests/phase1-novel-pipeline.test.ts` | 旧预检无效、一次扫描、N0/N2/N3/N4、自主残本确认、非零退出保留正文、审查失败不伪造 N0、8 条公开来源 |
| `tests/import-batch-run.test.ts` | 多文件/文件夹/ZIP、N1/N2 同批、失败隔离、取消、恢复、跨卷 |
| `tests/storage.test.ts` | 大文件分块、截断 archive、备份恢复、N4 拒绝 |
| `tests/webui/quality.test.ts` | 质量/完整性展示只读持久化证据 |
| `tests/webui/settings.test.ts` | 旧浏览器字段不可显示、不可保存 |

## 失败修复记录

本轮接手时完整测试为 1290 通过 / 30 失败。失败主要来自旧测试仍要求“缺章直接拒绝、目录异常隐藏候选”。处理：

- 把旧的“直接拒绝”断言改为统一审查语义（N2/N3 保留、N4 阻止）。
- 修复标题-only/零正文被误当可读内容的问题；此类文件现在不能伪装为 N0。
- 修复小说引擎超时/非零退出丢弃已获取正文的问题：有正文时保留并进入统一审查。
- 修复帮助目录数量、旧浏览器指南引用。
- 最终 0 失败。

## 结论

静态检查与单元测试：PASS。
