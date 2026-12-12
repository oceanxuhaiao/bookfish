# Phase 1 数据安全与恢复

## 受保护的数据

本次不迁移、不重写：

- Persona Memory。
- StoryStore / 故事记忆；`storyMemoryEnabled` 关闭时仍不建库、不读写。
- 阅读人格、历史读后感、阅读足迹。
- 用户与大肥鱼的历史交流。
- 既有阅读进度语义。

质量审查只新增可选元数据和报告文件，不修改上述数据。

## 书架数据

- 磁盘 schema 8 / 内存 schema 4 保持不变。
- 新字段可选；旧记录缺字段时正常读取，不伪造报告。
- 未知字段在顶层和 book entry 中保留，经过重开、JSON 备份、archive 恢复后仍存在（`tests/phase1-local-quality.test.ts`）。
- 报告按内容 SHA-256 和规则版本绑定；篡改报告文件会导致重新扫描，不使用不可信摘要。

## 备份与恢复

- JSON 导出/恢复：书 key、进度、确认字数、质量摘要保持一致。
- `.bfbak` archive：写出、读回、截断拒绝、元数据 checksum 拒绝。
- 恢复到独立目录时，若报告文件不可用，保留摘要但标记证据缺失，不生成假报告。
- 恢复失败不覆盖现有书架；库仍可用于后续导入。

## 文件系统

- 同盘提交保留 `rename`；跨盘 `EXDEV` 使用复制到目标旁、校验、再提交。
- ENOSPC/EIO 失败不提交半成品；暂存字节可用于重试。
- 哈希不一致拒绝提交并保留原件。
- 分页存储与正文读取回归通过。
- 重复导入同一内容识别为 duplicate，不重复占用书架。
- 事务中断/重启后未完成批次保留记录，不自动伪造完成。

## 测试证据

- `tests/storage.test.ts`：大文件分块、跨边界、截断 archive、元数据损坏、备份恢复。
- `tests/phase1-local-quality.test.ts`：未知字段、报告更新、独立目录恢复、6000+ 单元报告截限。
- `tests/import-batch-run.test.ts`：跨卷单本/整批、ENOSPC、重启恢复、并发共享 blob。
- `tests/stream-import.test.ts` / `tests/import-job.test.ts`：流式解码、编码修复、取消和失败。
- `tests/selection.test.ts` / `tests/selection-world.test.ts`：Selection 与阅读计划不被导入自动推进。

## 结论

数据安全：PASS。

没有全库迁移；旧书架可读、可备份、可恢复；阅读进度、Selection、Persona 和 StoryStore 未被质量审查改写。
