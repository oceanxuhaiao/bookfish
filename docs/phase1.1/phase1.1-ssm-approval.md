# Phase 1.1 SSM 共享文件审核材料

## 当前状态

**APPROVED（2026-12-13）**

用户明确批准了 Phase 1.1 的 8 个共享文件用于 0.69.0 发布。审批原文：

> 批准这 8 个文件

`npm run check:ssm -- --accept-review "已获得用户明确同意：批准 Phase 1.1 的 8 个共享文件用于 0.69.0 发布"` 退出码为 0：

```text
blocked=0 review=8
已登记 review 放行理由：已获得用户明确同意：批准 Phase 1.1 的 8 个共享文件用于 0.69.0 发布
```

日志：`docs/release-0.69.0/check-ssm.log`。没有伪造审批；批准来自用户在发布前对 8 个文件的明确选择。

日志：`evidence/check-ssm.log`；完整 diff：`evidence/shared-files-diff.patch`；diffstat：`evidence/shared-files-diffstat.txt`。

## 文件与修改范围

| 文件 | Phase 1/1.1 修改 | 影响 |
|---|---|---|
| `describe.json` | 删除 `bookfish_import_txt`；`bookfish_review` 增加 integrity action/payload；环境提示词同步 | 工具面减少 1 个浏览器工具；主会话复核工具契约 |
| `src/ENV_PROMPT.md` | 删除浏览器 TXT 获取段 | 常驻提示词 |
| `src/config.ts` | 删除 9 个浏览器字段、旧配置校验 | 旧配置不再激活浏览器；allowNetwork 保留 |
| `src/library.ts` | 统一质量字段/报告复用/N4 保留/序列与批量接入；Phase 1.1 增加 identity/importSource 视图投影 | 共享书架状态；不改变磁盘 schema 8/内存 schema 4 |
| `src/stream-import.ts` | 质量相关纯函数拆分后的引用调整 | 流式导入边界 |
| `src/tool-schemas.ts` | 删除 import_txt；review 增加 integrity/payload | 模型工具 Schema |
| `src/world.ts` | 移除 TxtAcquisition；接入质量服务/复核队列/事件；Phase 1.1 合并真实复核计数 | World 生命周期、主会话事件与工具路由 |
| `tests/world.test.ts` | 浏览器字段移除断言；Phase 1.1 复核计数测试 | 共享 World 回归 |

## Phase 1.1 新增共享修改

- `src/library.ts`：`view()` 可选投影 `identity`、`importSource`，不改变持久化。
- `src/world.ts`：`reviewCounts()` 从持久化队列合并 `reviewPending/reviewApplied/reviewManual/reviewTotal/reviewStatus/reviewUpdatedAt`；`onIntegrityUpdated` 同样合并。
- `tests/world.test.ts`：真实 World 导入 N2 文本后断言 `reviewPending>0`。

## 安全边界检查

- 没有新增浏览器/Provider 网络能力。
- 没有新增模型工具；`bookfish_review` 仍要求已投递的 reviewId 与证据校验。
- 旧浏览器配置仍被忽略，设置保存仍拒绝旧字段。
- 质量报告仍按内容哈希/规则版本/报告哈希校验。
- 阅读进度、Selection、Persona、StoryStore 未被修改。
- 没有修改 SSM 专属 `src/story/`、`src/protocol/story.md` 或 SSM 测试。

## 需要负责人确认的问题

1. `world.ts` 的质量服务/复核事件接线是否可接受。
2. `library.ts` 的可选质量字段与视图投影是否可接受。
3. `describe.json`/`tool-schemas.ts` 的工具面变化是否可接受。
4. `config.ts` 删除浏览器字段是否可接受。
5. `tests/world.test.ts` 的负向断言和复核计数测试是否可接受。

## 结论

代码整改：完成。
审批：**APPROVED**。用户已明确批准 8 个共享文件用于 0.69.0 发布，`check:ssm` 已按审批理由通过；发布门禁关闭。
