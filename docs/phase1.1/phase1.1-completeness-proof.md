# Phase 1.1 完整性证明算法整改

## 最终正向条件

`VERIFIED_COMPLETE` 必须同时满足：

```text
catalogVerified
AND bodyCoverageVerified
AND versionConsistent
AND externalCoverageVerified
AND catalogFingerprintVerified
AND declaredTotalVerified
AND noUnexplainedConflicts
```

`externalCrossCheck` 现在等同于 `externalCoverageVerified`；旧的“比较过至少一章 + 90% 匹配”不再足够。

## 目录验证

`catalogVerified` 要求：

- `present=true`。
- `partial=false`、`ambiguous=false`、`mixedEdition=false`。
- `missingNumbers=0`、`orderRegressions=0`、`startUnknown=0`、`conflicts=0`。
- **`quarantined=0`**（Phase 1.1 新增）。
- 声明总数若存在，必须等于实际 `entries`。
- 目录条目列表 `catalogEntries` 必须与实际 `entries` 一致。

缺少目录证据或存在隔离条目时保持 UNVERIFIED。

## 正文一一覆盖

`CatalogCoverageFacts` 新增：

- `catalogEntries[]`：每条目录记录有稳定 `id`、章节号/卷/标题/类型/身份状态。
- `bodySamples[]`：每条正文证据带 `catalogEntryId`、序号、哈希、字数。

`bodyCoverageVerified` 要求：

- `bodySamples.length === validCatalogEntries.length`。
- 每个 sample 的 `catalogEntryId` 属于目录且只出现一次。
- 每个目录条目恰好有一个 sample。
- 哈希非空、字数 > 0。
- 公告/临时身份条目不计为有效章节。
- 不允许重复覆盖或空正文冒充覆盖。

`verifyFinalizedBook` 已自动生成 `catalogEntries` 与一一对应的 `bodySamples`。

## 独立来源身份

`externalEvidenceIsIndependent` 仍要求：

- `evidenceKind=INDEPENDENT_SECOND_SOURCE`。
- 来源字符串非空且不是 `caller_supplied_evidence`，也不等于主来源 ID。

Phase 1.1 增加：

- 外部来源必须有 `sourceUrl` 或 `sourceHost`。
- 主来源必须有可解析的 `sourceUrl/finalUrl`。
- 两者 host 必须不同；不同 sourceId 但同 host 不算独立。
- 同源尾部重读、caller 证据不能证明完整。

无法确认独立性时保持 UNVERIFIED。

## 外部完整覆盖

`ExternalCheck` 新增：

- `sourceUrl/sourceHost`。
- `evidenceChapters[].catalogEntryId/ordinal/volumeId`。
- 已有 `catalogFingerprintMatched`、`declaredTotalMatched`、`hash`。

`externalCoverageVerified` 要求：

- `evidenceChapters` 覆盖全部有效目录条目，一一对应、无重复、无遗漏。
- 每条外部证据的 `textHash` 必须等于主正文同目录条目的哈希（修改外部哈希会失败）。
- `comparedChapters === evidenceChapters.length`。
- 规范化哈希匹配率 ≥ 0.9。
- `tailMatched=true`。
- `catalogFingerprintMatched=true`。
- `declaredTotalMatched=true`。
- 比较哈希 `hash` 非空。

`comparedChapters` 只描述比较范围，不能替代覆盖率。

## 版本一致性

`versionConsistent` 不再只信任调用方布尔值。现在要求：

- 调用方明确 `versionConsistent=true`。
- 外部目录指纹匹配。
- 外部比较哈希存在。

只有无法溯源的布尔值时保持 UNVERIFIED。

## 未解释冲突

`buildReport` 在计算状态时设置 `noUnexplainedConflicts`：

- 存在 confirmed/suspected 异常时为 false。
- 若此时仍为 VERIFIED_COMPLETE，降为 UNVERIFIED，并加入 `unexplained_conflicts`。

N2 不允许 VERIFIED_COMPLETE；N3 为 CONFIRMED_INCOMPLETE。

## 防篡改

`recomputeState()` 增加 `proofAllowsVerified()` 检查：持久化报告即使被改成 `VERIFIED_COMPLETE`，只要证明字段不满足，就降为 UNVERIFIED 并加入 `proof_conditions_not_satisfied`。`completeBook` 随状态重算。

## 生产与测试分离

当前生产获取流程没有独立第二来源证据生产者，因此：

- 算法具备证明能力，正向测试可构造完整证据。
- 真实书源获取继续保持 UNVERIFIED。
- 没有为了正向案例伪造外部来源，也没有新增浏览器/Provider 获取。

## 结论

完整性证明：PASS（严格正向条件 + 反向/对抗测试通过；生产保持保守 UNVERIFIED）。
