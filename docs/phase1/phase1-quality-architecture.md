# Phase 1 统一质量审查架构

## 唯一内容处理入口

```text
传统小说引擎 ─┐
本地单文件   ─┼─→ ContentProcessor ─→ ContentIntegrityService ─→ 统一准入 ─→ Library
批量/ZIP     ─┤        │                       │
链接/连载    ─┘        └─ 解码/章节解析          └─ N0–N4 + 三态证明 + 复核队列
```

实现位置：

- `src/content-processing/index.ts`：唯一的本地内容协调入口。入口只提供来源事实和字节，不自行作质量判决。
- `src/content-processing/admission.ts`：唯一准入函数；只有 N4 阻止正常入架。
- `src/content-integrity/service.ts`：同步确定性路径、报告持久化、缓存和主会话复核回调。
- `src/content-integrity/engine.ts`：本地扫描、章节与目录异常检测。
- `src/content-integrity/verify.ts`：裁定校验、状态重算和证据约束。
- `src/content-integrity/review-queue.ts`：持久化复核案件、幂等提交和恢复。
- `src/content-integrity/store.ts`：按内容哈希保存报告，写入后回读校验哈希。

## N0–N4 语义

| 状态 | 含义 | 准入 |
|---|---|---|
| N0_NORMAL | 当前有效审查范围内未发现异常 | 允许；不等于全本完整 |
| N1_WARNING | 轻微提示或警告 | 允许 |
| N2_UNCERTAIN | 疑似异常，尚不能确认 | 允许并保留复核 |
| N3_CONFIRMED_PARTIAL | 有直接证据确认内容缺陷 | 可读部分按残本保留；自主获取需明确 partial import |
| N4_UNUSABLE | 解码后正文不能作为正常小说使用 | 阻止正常入架，保留原件与证据 |

`recomputeState` 的优先级固定为：先判 `decodedText`，再按 confirmed/suspected/warning 降级，不允许模型或旧字段直接改写为 N0。

## 完整性三态

- `VERIFIED_COMPLETE`：目录得到验证、每条目录记录有正文哈希覆盖、内容版本一致，并存在满足要求的独立外部对照。
- `CONFIRMED_INCOMPLETE`：N3 或有直接证据确认缺失。
- `UNVERIFIED`：其余情况；N0/N1/N2 不被升级为完整本。

`completeBook=true` 只对应 `VERIFIED_COMPLETE`。N2 不再保留 `VERIFIED_COMPLETE`；没有独立对照时保持 `UNVERIFIED`。

## 身份、质量、完整性分离

- 身份事实来自来源声明、目标书名作者和目录/正文身份线索；冲突只形成身份标签，不转换为 N4。
- 质量状态由本地扫描和证据决定。
- 完整性证明独立计算，不因 N0 自动成立。
- 统一准入返回 `identityIndependent=true` 与 `completeBookBlocks=false`，防止身份或完整性缺口产生第二套质量否决。

## 一次扫描与幂等

- 报告绑定内容哈希、规则版本、报告 ID、来源和审查范围。
- 入口预检报告在 Library 提交前可按哈希复用；报告文件或其哈希被篡改时重新扫描。
- ZIP/文件夹逐本处理；压缩包本身不被当作一本书。
- 同一异常簇已有有效复核结果时不再重复投递；已应用的 case 重复提交返回 `already_applied`。

## 失败处理

- 扫描异常、报告写入失败、主会话不可用、超时、复核失效：记录结构化故障，状态不高于 N2，不生成 N0。
- N4 拒绝时保留原始文件和 `.rejection.json`。
- 模型结果必须通过证据 ID、decision/action 白名单和状态重算校验；无效结果保留原异常和待复核状态。

## Token 统计

- 确定性检测优先，只有无法解释的异常簇进入主会话。
- 主会话路由的 `usageAvailable=false`、`modelIdentity=UNKNOWN`、输入/输出 Token 为 0 占位，并附 `usageNote=main_session_usage_not_exposed`。
- 10k/30k 是软预算参考，不写成已实现的硬上限。
- 报告单独记录复核案件数、已裁定数、未解释数；不能观测的部分明确标 UNKNOWN。

## 结论

架构：PASS。

N0–N4、三态证明、身份分离、一次扫描和失败保守语义均有代码与测试对应；旧 `novel-integrity` 不再参与运行时裁决。
