# Phase 1.1 UI 报告与源码差异核验

## 审计对象

- `src/webui/quality.ts`
- `src/webui/client.ts` 的 `renderQuality` 调用点
- `src/library.ts` 的 `BookEntry`/`view()` 投影
- `src/content-integrity/model.ts` 的 `IntegritySummary`/`IntegrityReport`
- `tests/webui/quality.test.ts`

## Phase 1 报告与实际实现的差异

Phase 1 的 `phase1-review-lifecycle.md` 声称 UI 展示“N0–N4、完整性三态、审查范围、待复核/已裁定数量、报告 ID”。实际 Phase 1 `renderQuality()`（28 行）只展示：

- 质量状态与一句话含义。
- 完整性三态。
- 审查范围/已扫描单元。
- `coverage.missingEvidence`。
- 报告截限提示。
- 报告 ID。

没有展示：

- 异常总数、异常分类、已解释/未解释/无效裁定。
- 异常详情与证据 ID。
- 真实复核队列的待处理/已应用/人工数量。
- 来源、时间、规则版本。
- 身份状态。
- 完整性证明逐项事实（目录、正文覆盖、版本、外部对照、指纹、声明总数）。
- `integrityUnavailable` 失败阶段与原因。

因此 Phase 1 报告中的“待复核/已裁定数量”描述不准确。已在 `docs/phase1/phase1-review-lifecycle.md` 添加 Phase 1.1 审计更正。

## 其他 UI 组件核验

搜索 `renderQuality` 调用点：

- 书架书籍详情：`src/webui/client.ts` 的 `renderQuality(bookDetail, data.book, say)`。
- 小说任务卡：`renderQuality(card,{integrity:task.integrity},say)`。

没有第二个质量详情组件；所有质量展示都经过 `src/webui/quality.ts`。任务卡只传入摘要，不传完整报告，因此任务卡不会显示异常证据；书籍详情有完整 `qualityReport`。

## 数据结构缺口

- `IntegritySummary` 原来没有复核队列字段；`unexplained` 不能代替“待复核案件数”。
- `BookEntry.view()` 没有投影 `identity` 和本地导入来源；Phase 1.1 增加可选 `identity`/`importSource` 投影，不改变持久化 schema。
- `CompletenessProof` 原来只有四个布尔条件；Phase 1.1 增加 `externalCoverageVerified`、`catalogFingerprintVerified`、`declaredTotalVerified`、`noUnexplainedConflicts` 可选字段，供 UI 与校验共用。

## 真实宿主观察

在隔离 Coopanion WebUI（真实浏览器页面）打开书架：

- N3 书籍展开后显示“已确认不完整”、7 项证明事实、异常分类“章节正文重复×1”、来源与报告 ID。
- N2 书籍显示“待处理 2”、分类“章节编号重复×1；疑似缺章×1”，展开后显示证据 `ev1..ev5`。
- N0 书籍未显示“已证实完整”。
- 质量面板未渲染整本正文。

原始观察：`evidence/ui-host/ui-observed-text.txt`；面板数据：`evidence/ui-host/ui-books.json`。

## 结论

UI 差异核验：PASS（Phase 1 报告已更正，Phase 1.1 实现已补齐）。
