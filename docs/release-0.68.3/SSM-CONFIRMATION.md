# BookFish 0.68.3 · SSM 审核确认记录

- 日期：2026-12-01
- 审核范围：`src/tool-schemas.ts`、`describe.json`
- 变更内容：`bookfish_review.limit` 最大值 5 → 20；新增 `maxChars` 2000–40000；`describe.json` 同步这两个字段。
- 未改变：Story 工具、SSM 数据结构、故事记忆协议、Persona。

## 确认

用户于 2026-12-01 明确说明“SSM 已签字”，并授权进入 0.68.3 发布。发布据此执行。

本文件只记录用户的确认与授权，不代替原始签字材料，也不把 `check:ssm` 的自动放行当作签字。`check:ssm` 工具仍会把两个共享文件列为 `review=2`，因为该工具不保存人工签字状态。

## 发布时状态

- 技术验证：通过。
- SSM 人工确认：用户确认已签字。
- 发布授权：用户明确授权自动执行合并、推送、npm、GitHub Release 和市场同步。
