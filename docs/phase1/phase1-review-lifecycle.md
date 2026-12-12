# Phase 1 主会话复核生命周期

## 闭环

```text
本地扫描 → 异常聚类 → 持久化复核案件（pending/<reviewId>.json）
        → bookfish.integrity_review 延迟事件
        → 主会话读取案件（bookfish_review action=integrity）
        → 模型提交结构化裁定（同一 action + payload）
        → 校验证据 ID/decision/action/范围
        → 更新报告与 Library 质量字段
        → 面板展示复核结果
```

## 实现

- `src/content-integrity/review-queue.ts`
  - `enqueue`：只收 `needsAdjudication` 且未裁定的异常簇。
  - 案件按 `reviewId` 持久化，进程重启可恢复。
  - `submit`：逐 case 校验；已应用返回 `already_applied`；无效结果累计次数，超过上限转人工复核。
  - `onUpdated`：报告更新后回写 Library，保留原报告 ID 关联。
- `src/world.ts`
  - 构造 `IntegrityReviewQueue` 与 `ContentIntegrityService`，注入 `mainSessionReview:true`。
  - `pushIntegrityReview` 使用 `host.pushDeferred`（内部事件，默认 flush）。
  - 记录投递次数、最近投递时间、剩余 case；未送达的事件在 60 秒节流后重试。
  - `onIntegrityEventsSettled` 区分 delivered/discarded，失败不会静默删除案件。
  - `bookfish_review` 的 `integrity` action：无 `reviewId` 列表；有 `reviewId` 读取；有 `payload` 提交。
- `src/webui/quality.ts` 与书架面板：显示 N0–N4、完整性三态、审查范围、待复核/已裁定数量、报告 ID。
  - **Phase 1.1 审计更正：** Phase 1 实际 `renderQuality()` 只展示状态、三态、范围、缺失证据和报告 ID，没有展示复核队列数量与异常证据详情。该描述不准确；Phase 1.1 已补齐并增加 UI 测试。

## 失败与超时

- 模型不可用、主会话不可用、提交超时、无效 JSON、无效证据：保留案件与本地异常，状态不升级为 N0。
- 过期案件由 TTL 清理，不删除原报告或正文。
- 已应用 case 重复提交幂等。
- 新内容版本使旧复核任务失效：`reviewJobs` 相关测试验证取消而非复用旧结论。

## 重启与恢复

- `pending/` 下的案件在 World 重新挂载后可再次投递。
- 任务/报告中的内容哈希和规则版本决定是否可复用；内容变化会要求新审查。
- 测试：`tests/integrity-review-queue.test.ts`、`tests/integrity-review-reliability.test.ts`、`tests/phase1-local-quality.test.ts` 的更新/陈旧报告场景。

## 真实宿主验证

最终候选在隔离 Coopanion Core 中：

- 上传一份含重复章节号（不同正文）的文本 → N2_UNCERTAIN、1 个待复核 case。
- 内部事件触发主会话；模型调用 `bookfish_review` 读取并提交裁定。
- 书架摘要 `adjudicated=1`，状态保持 N2_UNCERTAIN（裁定没有把疑似异常强行升级为确认缺陷）。
- 记录见 `evidence/host-final/results.json` 的 `real-main-session-integrity-review`：PASS。

## Token 口径

- 主会话路由无法观测宿主 Token：`usageAvailable=false`、`modelIdentity=UNKNOWN`、`inputTokens/outputTokens=0` 占位，并写明 `main_session_usage_not_exposed`。
- 报告记录待裁定数、已裁定数、未解释数；不宣称节省了无法测量的 Token。
- 10k/30k 只是软预算参考。

## 结论

主会话复核闭环：PASS。

案件创建、持久化、事件投递、工具读取、提交、校验、幂等、重启恢复和 UI 更新均有实现与测试；真实宿主完成了一次模型裁定。
