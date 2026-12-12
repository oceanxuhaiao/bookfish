# Phase 1.1 阶段总结

## 结论

**GO（0.69.0 已发布）**

代码整改、真实宿主验证、SSM 审批和 npm/GitHub/市场发布均已完成。

## 完成情况

### 质量 UI

- [x] N0–N4 与含义。
- [x] 完整性三态与 7 项证明事实。
- [x] 异常分类、数量、已裁定/无效/未解释。
- [x] 真实复核队列计数（来自持久化队列）。
- [x] 异常详情与证据 ID。
- [x] 来源、身份、时间、规则版本、报告 ID。
- [x] UNKNOWN 失败阶段/原因/重试提示。
- [x] 不渲染整本正文，使用 textContent。
- [x] 真实 WebUI 观察 N0/N2/N3、复核计数、证据展开。

### 完整性证明

- [x] 目录 `quarantined=0`、声明总数匹配。
- [x] 目录条目与正文一一对应，不允许重复/空哈希/空正文。
- [x] 独立来源 host 可追溯且不同于主来源。
- [x] 外部证据覆盖全部目录条目且哈希匹配。
- [x] `catalogFingerprintMatched`、`declaredTotalMatched`、`tailMatched`、`hash` 纳入正向证明。
- [x] 版本一致绑定指纹/哈希，不信任裸布尔值。
- [x] N2/N3 不能 VERIFIED_COMPLETE。
- [x] 篡改持久化状态会被 `recomputeState` 降级。
- [x] 18 项正向/反向/对抗测试通过。

### UNKNOWN

- [x] 本地入口保留正文并记录 UNKNOWN。
- [x] 传统引擎审查失败不再丢弃已获取正文；任务完成并入架为 UNKNOWN。
- [x] 不生成 N0，不伪造 N4，不推进阅读进度。
- [x] 引擎 UNKNOWN 测试通过。

### 书源

- [x] 笔趣阁365：生产超时下 PASS，74/74 章，N2_UNCERTAIN，入架。
- [x] 新笔趣阁：PASS，9/9 章，N3_CONFIRMED_PARTIAL，按人工任务入架。
- [x] 少年小说网：BLOCKED，无可验证目录，未放宽候选身份。
- [x] 未使用 Mock。

### 回归

- [x] 131 个测试文件 / 1376 项全部通过。
- [x] 类型检查 0 错误。
- [x] 最终候选隔离宿主 27 PASS / 0 FAIL / 0 BLOCKED。
- [x] Java Bridge PASS。
- [x] 零浏览器服务 PASS。
- [x] 主会话复核真实裁定 PASS。
- [x] 依赖闭包 PASS。
- [x] `check:help` PASS。
- [x] npm 包 165 文件，无浏览器产物。

## 发布门禁

用户已明确批准 8 个共享文件（`describe.json`、`src/ENV_PROMPT.md`、`src/config.ts`、`src/library.ts`、`src/stream-import.ts`、`src/tool-schemas.ts`、`src/world.ts`、`tests/world.test.ts`）用于 0.69.0 发布。`check:ssm --accept-review` 退出码 0；官方 `check:extension`、`check:help`、类型检查和全量测试均通过。详见 `phase1.1-ssm-approval.md` 和 `docs/release-0.69.0/`。

## 正式发布

- 版本：`0.69.0`
- npm：`cortico-world-bookfish@0.69.0`，latest
- GitHub：`v0.69.0` tag + Release + tgz/SHA256SUMS/RELEASE-NOTES
- 扩展市场：包索引 `version=0.69.0`；同步 issue #1363
- 候选/下载 SHA-256：`91ada9bdccbc3bbf365eb37e78a0cf56f5417c27f89e1b82cee2031e07f54977`
- 发布证据：`docs/release-0.69.0/`、`evidence/release-0.69.0/`

## 未关闭/限制

1. 少年小说网外部 BLOCKED。
2. 扫描 PDF 无 OCR（既有边界）。
3. 宿主 UI 的 UNKNOWN/VERIFIED_COMPLETE 由受控 DOM 测试覆盖，未在宿主中伪造真实完整书。
4. 主会话 Token 用量仍不可观测，报告保持 UNKNOWN。

## 下一步

1. 观察 npm/市场安装后的真实用户反馈。
2. 少年小说网恢复可用时再复测。
3. 保持 announcements.json 与后续版本同步。
