# Phase 1 导入入口覆盖矩阵

标记说明：PASS = 有实际入口测试；SHARED = 该入口复用已由实际入口测试覆盖的单文件管线（同一 `Library`/`ContentProcessor` 代码路径）；BLOCKED/NOT_TESTED 单独注明。

| 入口 | N0 | N1 | N2 | N3 | N4 | UNKNOWN | 重复导入 | 取消/恢复 | 最终报告 |
|---|---|---|---|---|---|---|---|---|---|
| I01 传统小说引擎 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| I02 单文件上传 worker | PASS | SHARED | SHARED | PASS | PASS | PASS | PASS | PASS | PASS |
| I03 同步 finish | PASS | PASS | PASS | PASS | SHARED | PASS | PASS | PASS | PASS |
| I04 面板兼容 import | PASS | PASS | PASS | PASS | SHARED | PASS | PASS | SHARED | PASS |
| I05 bytes API | PASS | PASS | PASS | PASS | SHARED | PASS | PASS | SHARED | PASS |
| I06 多文件 | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS | PASS |
| I07 文件夹 | PASS | PASS | PASS | SHARED | PASS | PASS | PASS | PASS | PASS |
| I08 ZIP | PASS | SHARED | SHARED | PASS | PASS | PASS | PASS | PASS | PASS |
| I09 EPUB/PDF/MD | PASS | SHARED | SHARED | SHARED | SHARED | SHARED | PASS | PASS | PASS |
| I10 链接导入 | PASS | SHARED | SHARED | SHARED | SHARED | SHARED | PASS | PASS | PASS |
| I11 连载追更 | PASS | SHARED | SHARED | SHARED | SHARED | SHARED | PASS | PASS | PASS |

## 实际入口测试

- `tests/phase1-entry-matrix.test.ts`
  - 同一份文本分别走 I03 同步 finish、I04 面板 import、I05 bytes，得到完全一致的 N0/N1/N2/N3 状态。
  - I02 worker 走实际线程提交，验证 N0/N3 报告、N4 拒绝且不入架。
  - 统一审查抛错时记录 UNKNOWN/不可用，不生成 N0。
- `tests/phase1-local-quality.test.ts`
  - I02 worker 只扫描一次；原始 SHA 与报告哈希绑定；报告被篡改会重扫。
  - I03/I04/I05 全部持久化统一报告；N3 残本重开仍保留三态；N4 保留原件与拒绝报告。
  - I09 EPUB/PDF 走真实 worker，提取正文后扫描并绑定原始容器哈希。
- `tests/import-batch-run.test.ts`
  - I06 多文件逐项导入，一项失败不影响其他项；重复本幂等；取消、重启恢复、跨卷提交。
  - 新增 N1/N2 同批测试：warning.txt → N1_WARNING，uncertain.txt → N2_UNCERTAIN，逐项独立。
  - ZIP 只导入支持条目，其余逐项报告；不把压缩包当一本书。
- `tests/phase1-novel-pipeline.test.ts`
  - I01 正常 N0、缺章人工 N3、自主 N3 需确认、目录变化 N2、空正文 N4、非零退出但有正文仍审查、统一审查失败不伪造 N0。
  - 同一任务只导入一次、只扫描一次。
- `tests/sources.test.ts` / `tests/serial-sync.test.ts`
  - I10/I11 入架记录统一报告，完整性保持 UNVERIFIED 或 CONFIRMED_INCOMPLETE。
- `tests/storage.test.ts` / `tests/stream-import.test.ts` / `tests/import-job.test.ts`
  - 单文件、分块上传、重复导入、事务中断、备份恢复。
- `tests/webui/quality.test.ts`
  - 质量与完整性展示直接读取持久化证据；无报告时不推导 N0。

## 同一文件跨入口一致性

`phase1-entry-matrix` 直接比较 I03/I04/I05；I02/I06/I07/I08/I09 复用同一个 `Library.processFile` / `reviewBook`。因此不存在“TXT 上传用新标准、传统书源用旧标准”的分叉。

## 未覆盖项

- I01 的 UNKNOWN 只验证“审查失败不伪装 N0、任务失败并保留下载目录”；没有把一次真实外部书源故障注入成主会话模型失败。
- I09 的 N1–N4 由共享正文管线测试覆盖，没有为 EPUB 与 PDF 各重复构造四种状态。
- 这些是测试深度限制，不是入口绕过；所有入口仍走同一个扫描与准入函数。
