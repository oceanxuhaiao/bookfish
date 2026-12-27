# BookFish 0.71.0 发布记录

发布日期：2026-12-28（Asia/Shanghai）
候选内容提交：`29d6190840916552b57810eee5275e9f663f32c1`（`release/0.71.0`）
标签与最终发布提交：待发布后记录

## 一、候选

- 版本：`0.71.0`（minor），主题为书籍详情新增「更新这本书」并支持把新章节追加到原书末尾。
- 候选包：`cortico-world-bookfish-0.71.0.tgz`，183 个文件，1,937,661 字节，解包 4,147,901 字节。
- 候选 SHA-256：`154beb64377f23befe69f64cd342828d1b7085981e21c8f6c6e5962b9dbd18c8`。
- npm shasum：`21afc0a290958d62cf6613b5cc5fa5b400dab3ac`。
- npm integrity：`sha512-jnVm4Xt1fNa9IIpl+H/NrLRdllS50kSr2a/ETqAcYgGq2twk0JJUx7aDA7IHGYoOJXaBx6NPeqf+eymID2fkzg==`。
- WebUI 资源：`lib/webui-reading-order-5a07659cee09.js`，SHA-256 `5a07659cee09c2db9136c33d9994f6d1f1fafa503c0d0af01a4e7f41754ab30c`。
- 真实 Coopanion 宿主已加载同一 WebUI 资源，World 为 active，15 个工具正常注册，用户已确认当前版本无问题。

## 二、验证

- 全量测试：166 个测试文件、1617 条通过。
- 两套 TypeScript 检查通过。
- `check:boundaries` 通过（files=135 edges=349 runtimeEdges=253 cycles=3 runtimeCycles=0）。
- `check:help` 通过：package 0.71.0，8 categories，21 guides，20 releases，5 progress items，22 online announcements，current-version post present。
- `check:ssm`：blocked=0、review=3。依据用户明确发布授权登记 3 个共享区段变更（`src/library.ts`、`src/paged-book.ts`、`src/world.ts`）；未修改 `src/story/` 等 blocked 模块。
- Cortico 官方 `describe:extension` 与 `check:extension` 通过，Contracts: world v6 / provider v6 / bot v7。
- `verify:world --no-fetch` 通过；运行时 ZIP SHA-256 `b9f16f858150a8370fb59a2c4df582b99f133b2b60419434c579d7485060b71e`。
- 候选包不含 `output/`、旧 WebUI 资源、凭证或运行时 ZIP。

## 三、发布结果

- npm：待发布。
- GitHub Release：待发布。
- 在线动态：待推送 `announcements.json` 并核验 Raw。
- 扩展市场：待同步并核验索引。
