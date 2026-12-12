# Phase 1.1 完整性证明测试矩阵

测试文件：`tests/completeness-proof.test.ts`（18 项）
日志：`evidence/proof-tests.log`

## 正向

| 场景 | 预期 | 结果 |
|---|---|---|
| 3 章目录 + 3 条唯一正文哈希 + 完整独立外部覆盖 + 指纹/总数/版本/尾部匹配 | VERIFIED_COMPLETE, completeBook=true | PASS |

正向样本同时验证 `catalogVerified/bodyCoverageVerified/versionConsistent/externalCoverageVerified/catalogFingerprintVerified/declaredTotalVerified/noUnexplainedConflicts` 全部为 true。

## 反向

| 场景 | 预期 | 结果 |
|---|---|---|
| 100 章只比较 1 章（3 章样本模拟） | UNVERIFIED | PASS |
| 只比较部分章节 | UNVERIFIED | PASS |
| 外部证据重复映射 | UNVERIFIED | PASS |
| 外部缺少尾部匹配 | UNVERIFIED | PASS |
| 外部声明总数不匹配 | UNVERIFIED | PASS |
| 目录指纹不匹配 | UNVERIFIED | PASS |
| 缺少比较哈希 | UNVERIFIED | PASS |
| 同 host / 无 host 外部来源 | UNVERIFIED | PASS |
| caller_supplied_evidence | UNVERIFIED | PASS |
| 同源尾部重读 | UNVERIFIED | PASS |
| 只有调用方 version=true | UNVERIFIED | PASS |
| 修改外部章节哈希 | UNVERIFIED | PASS |
| 篡改持久化 VERIFIED_COMPLETE | recomputeState 降为 UNVERIFIED | PASS |
| 正文样本重复覆盖同一目录项 | UNVERIFIED | PASS |
| 空哈希 / 空正文 | UNVERIFIED | PASS |
| 目录条目缺正文覆盖 | UNVERIFIED | PASS |
| 目录存在隔离条目 | catalogVerified=false | PASS |
| 声明总数大于实际条目 | CONFIRMED_INCOMPLETE | PASS |
| N2 疑似异常 | 不得 VERIFIED_COMPLETE | PASS |
| N3 已确认缺陷 | CONFIRMED_INCOMPLETE | PASS |

## 对抗性覆盖

- 伪造 `comparedChapters`：与 `evidenceChapters` 数量不一致时失败。
- 重复 `evidenceChapters`：唯一性检查失败。
- 不同 sourceId、相同 host：host 独立性检查失败。
- 伪造目录总数：`declaredTotalVerified` 失败。
- 伪造 `catalogFingerprintMatched`：显式 false 失败。
- 伪造 `versionConsistent`：缺指纹/哈希时失败。
- 修改外部哈希：与主正文哈希不匹配失败。
- 篡改持久化 proofFacts/status：`recomputeState` 降级。
- 混入其他作品证据：`catalogEntryId` 不匹配失败。

## 未覆盖

- 没有真实生产第二来源证据，因此没有“真实外部来源正向证明”测试；这是能力与生产分离的有意结果。
- 过期证据没有独立 TTL 字段；当前通过来源/时间/指纹和调用方证据分类约束，未新增过期策略。
