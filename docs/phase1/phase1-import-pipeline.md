# Phase 1 导入链路统一接入

## 入口与实际调用链

| ID | 入口 | 实际调用链 | 统一审查位置 |
|---|---|---|---|
| I01 | 传统小说引擎 | `NovelFetches.runCandidate` → `Library.processFile` → `Library.importFile` | 下载正文组装后扫描一次；导入复用同一报告 |
| I02 | 普通单文件上传 | `BookTransfers` → `ImportJob`/import-worker → `Library.adoptValidatedImport` → `reviewBook` | worker 只做解码与索引，提交时扫描一次 |
| I03 | 旧同步上传 finish | `transfers.ts` → `Library.importFile` | 由 `processFile` 扫描 |
| I04 | 面板兼容 import | `world.ts` → `Library.import` → `Library.importBytes` → `Library.importFile` | 由 `processFile` 扫描 |
| I05 | 内部 bytes API | `Library.importBytes` → `Library.importFile` | 由 `processFile` 扫描 |
| I06 | 多文件导入 | `import-batches` → 每项 `ImportJob` → `adoptValidatedImport` | 每个文件独立扫描、独立准入 |
| I07 | 文件夹导入 | 文件枚举 → 每项 `ImportJob` → `adoptValidatedImport` | 每个文件独立扫描、独立准入 |
| I08 | ZIP 导入 | `readZipPlan` → `extractRuntimeZip` → 每项 `ImportJob` | 每个有效小说文件独立扫描；ZIP 本身不是一本书 |
| I09 | EPUB/PDF/MD | import-worker 提取正文 → `adoptValidatedImport` | 对提取后的有效正文扫描；原件容器哈希绑定 |
| I10 | 已适配公开链接 | `Sources.detect/accept` → 远程目录/正文缓存 → `reviewBook` | 缓存正文统一扫描；身份与质量分离 |
| I11 | 连载追更 | `SerialSync` → `Library.commitSerialSync` / `subscribe` → `reviewBook` | 每次内容版本变化重新扫描；N4 阻止入架 |

`Library.adoptValidatedImport` 与 `Library.importFile` 最终都调用 `reviewBook`/`processFile`；不存在绕过统一审查的公开导入路径。

## 单次扫描与报告复用

- `Library.processFile` 先计算原始文件 SHA-256。
- 只有同时满足以下条件才复用预检报告：报告内容哈希一致、规则版本一致、报告文件存在且报告文件哈希一致。
- 任一条件不满足即重新扫描。
- 传统小说引擎先扫描组装后的正文，再以 `options.integrity` 传入 Library；后者按哈希复用，避免 worker/引擎/Library 重复扫描。
- 测试 `tests/phase1-local-quality.test.ts` 直接断言 worker 上传只调用一次 `processDirect`，预检报告可复用，篡改报告会触发重扫。

## 批量与 ZIP

- 每本小说独立解析、独立审查、独立决定是否入架。
- 一个文件失败不阻断同批其他有效文件；失败项记录在批次状态并可单独重试。
- ZIP 路径穿越、压缩炸弹、大小上限、文件类型、哈希一致性仍在解包层执行。
- 取消、重试与重启通过批次记录和文件命名幂等处理；未完成批次保留记录，不自动伪造完成状态。

## 来源与传输安全边界

以下仍在获取阶段停止，不属于质量拒绝：

- 来源拒绝访问、Host/bookPath/来源 ID 校验失败。
- 网络连接失败且不可恢复。
- 文件损坏、无法解码、完全无正文。
- ZIP 安全边界和文件系统事务失败。

目录疑似不完整、章节编号异常、标题异常、目录变化和引擎非零退出但已取得正文，不再提前丢弃；这些进入统一质量审查并保留证据。

## 结论

入口接入：PASS。

I01–I09 全部有真实调用链；另外补充了链接导入与连载追更（I10–I11）。所有入口最终落在一个扫描/准入语义上。
