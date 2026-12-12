# Phase 1.1 质量审查 UI 实现

## 展示结构

`src/webui/quality.ts` 使用原生 DOM 和 `textContent`，不插入 HTML。默认折叠，展开后分为：

1. 质量状态：N0–N4 + 含义；N0 明确“只代表当前审查范围”。
2. 完整性：三态结论、审查范围、7 项证明事实、缺失证据。
3. 异常与复核：异常总数、已裁定、无效裁定、未解释、分类计数、真实复核队列计数、报告截限。
4. 异常详情：最多 20 条，包含类型、严重度、状态、说明、证据 ID/类型/强度/有界文本。
5. 来源与报告：来源 kind/id/URL、来源声明、身份状态、审查时间、规则版本、报告 ID。

## 状态与完整性

- N0：当前审查范围未发现异常；不等于全本完整。
- N1：轻微提示/警告。
- N2：疑似异常，等待复核；可保留。
- N3：已确认内容缺陷，按可读残本处理。
- N4：正文不可正常阅读。
- VERIFIED_COMPLETE：只有证明字段全部满足才显示“已证实完整”。
- CONFIRMED_INCOMPLETE：有直接证据确认不完整；不显示成“未验证”。
- UNVERIFIED：尚不能证明完整或不完整。

UI 不信任持久化摘要中的 `completeBookStatus`：如果摘要声称 VERIFIED_COMPLETE 但证明字段不满足，显示“报告状态与证明字段不一致；按未验证显示”。

## 复核数量

`IntegritySummary` 新增可选字段：

- `reviewPending`：真实队列中仍待处理的 case。
- `reviewApplied`：已应用 case。
- `reviewManual`：需要人工复核的 case。
- `reviewTotal`：队列 case 总数。
- `reviewStatus`：pending/partial/applied/needs_manual_review。
- `reviewUpdatedAt`：队列更新时间。

数据来源：`IntegrityReviewQueue.list()`，不是 `unexplained` 推算。World 在 `queueIntegrityReview` 与 `onIntegrityUpdated` 中合并真实计数；书架摘要持久化后可跨重启显示。

## 身份与来源

- `Library.view()` 可选投影 `identity` 和 `importSource`，不改变磁盘 schema。
- 身份与质量分开：存在 `identity_mismatch` 时显示“身份不一致”；有身份记录也提示“仍需独立核验”；没有记录显示“未提供独立身份确认”。
- 来源来自报告 `source`；本地导入显示 `manual_import · local_worker` 等。

## 失败展示

存在 `integrityUnavailable` 且没有摘要时显示：

- 审查未完成，不能视为正常或完整。
- 失败阶段、原因、是否可重试。
- 原始文件保留提示（以书架记录为准）。
- 不显示 N0。

## 安全与交互

- 所有内容通过 `textContent` 写入，不执行报告中的 HTML/脚本。
- 只展示有界片段（异常说明 400 字符、证据 200 字符），不展示整本正文。
- 展开质量面板不调用模型、不改变阅读进度或 Selection。
- 中英文通过现有 `say()` 体系。
- 旧报告缺新字段时显示“未提供”，不推导为已验证。

## 测试

- `tests/webui/quality.test.ts` 11 项：无报告、N0、N1–N4、VERIFIED_COMPLETE、CONFIRMED_INCOMPLETE、异常分类/证据、复核计数、截限、UNKNOWN、身份冲突、缺来源、篡改状态。
- `tests/world.test.ts` 真实 World 导入后书架摘要 `reviewPending>0`。
- 真实 Coopanion WebUI 观察：`evidence/ui-host/ui-observed-text.txt`。

## 结论

质量 UI：PASS。
