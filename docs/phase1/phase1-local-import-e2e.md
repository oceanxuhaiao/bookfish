# Phase 1 本地与文件导入端到端

## 真实宿主上传

隔离宿主中通过 WebUI 面板 API 分块上传 UTF-8 文本：

- 传输：`upload_begin` → `upload_chunk` → `upload_finish` → `transfer_status`。
- 结果：`done`。
- 书架出现 1 本书，带 `integrity.reportId`。
- 状态 N0_NORMAL，完整性 UNVERIFIED。
- `confirmedChars=0`，没有当前书、没有阅读计划项。
- 记录：`evidence/host-final/results.json` 的 `actual-upload-worker-report-no-read-progress`。

## 自动化导入回归

### 单文件与同步入口

- I02 worker、I03 同步 finish、I04 面板 import、I05 bytes 都产生统一报告。
- 同一份文本通过 I03/I04/I05 得到相同的 N0/N1/N2/N3 状态（`tests/phase1-entry-matrix.test.ts`）。
- worker 只调用一次 `processDirect`，原始 SHA-256 与报告绑定。
- 预检报告在哈希/规则/报告哈希一致时复用；篡改报告会重扫。

### 多文件与文件夹

- `tests/import-batch-run.test.ts`：三项同批导入、顺序保持、不自动加阅读计划。
- 一项失败不影响其他项；重复内容幂等；单项取消后其他项继续。
- 中断恢复：暂存字节存在时恢复该项，不存在时标记重新选择。
- 新增 N1/N2 同批测试：warning.txt → N1_WARNING；uncertain.txt → N2_UNCERTAIN；逐项独立、不互相覆盖。

### ZIP

- `readZipPlan` 只读取中央目录，不把 ZIP 当一本书。
- 支持的 TXT/MD/EPUB/PDF 条目逐项进入 ImportJob；不支持或超限条目逐项报告。
- 路径穿越、压缩炸弹、条目大小/数量上限保留。
- 截断 ZIP 拒绝且库仍可用（`tests/storage.test.ts`）。

### EPUB/PDF/MD

- EPUB：worker 解包、读取 OPF 书名/作者、章节转文本，再按普通正文扫描。
- PDF：worker 提取文字层；没有文字层/扫描件被拒绝，不宣称 OCR。
- MD/TXT：流式解码、编码修复、分页索引后扫描。
- `tests/phase1-local-quality.test.ts` 对真实 EPUB/PDF 夹具验证报告存在且原始容器 SHA-256 绑定。

## N4 与原件保留

- 二进制 `0xff` 上传：worker 失败、书架不增加；原始文件与 `.rejection.json` 保留，报告 N4_UNUSABLE。
- 空正文/标题-only 文本：不再被当成可读正文；按不可用处理，保留证据。
- 拒绝不删除原件，不产生已读进度。

## 取消与重启

- 取消：worker 终止，书架不变；批次项标记 cancelled。
- 重启：未完成未提交任务不自动恢复为新书；批次记录保留，可单项重试。
- 已提交的书籍在 Core 重启后仍可读，质量摘要与完整性状态保留。

## 结论

本地导入端到端：PASS。

单文件、多文件、文件夹、ZIP、EPUB/PDF/MD 和真实宿主上传均使用同一质量语义；导入不等于已读。
