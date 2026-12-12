# Phase 1.1 候选包审计

> 本文件记录发布前的 0.68.4 内部候选；正式发布版本为 0.69.0，最终包与哈希见 `docs/release-0.69.0/RELEASE-REPORT.md`。

## 候选

- 包名：`cortico-world-bookfish`
- 内部版本：`0.68.4`（Phase 1.1 未发布候选，不是 npm 上的原始 0.68.4）
- 文件：`docs/phase1.1/evidence/cortico-world-bookfish-0.68.4-phase1.1-candidate.tgz`
- SHA-256：`c712a4c9a70b67b97eeb43b481cc26e05ae806f96f9aebf18a23b03f23ce8120`
- 文件数：165；package 1.9 MB；unpacked 3.9 MB
- 文件清单：`evidence/npm-pack-files.txt`
- 构建日志：`evidence/build-webui.log`、`evidence/npm-pack-final.log`

## 发布文件白名单

```text
assets
src/**/*.ts
src/ENV_PROMPT.md
src/protocol
src/novel-bridge
lib/import-worker.mjs
lib/zip-worker.mjs
lib/webui-reading-order-1c94a18fc100.js
README.md
CHANGELOG.md
LICENSE
THIRD_PARTY_NOTICES.md
CONTRIBUTORS.md
describe.json
```

## 产物

- `lib/` 仅三个文件：import-worker、zip-worker、当前 WebUI bundle。
- `cortico.webUiClient = lib/webui-reading-order-1c94a18fc100.js`。
- 旧 `29b12eae9e96` 与 `webui-txt-*` 浏览器 bundle 已删除。
- 无 `extension/`、BrowserBridge、CDP、PageChannel、Provider 搜索文件。
- `src/novel-bridge` 保留 Java Bridge。

## 检查

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` | PASS（131 文件 / 1376 项） |
| `npm run check:help` | PASS |
| `npm run check:ssm` | blocked=0 / review=8，等待负责人确认 |
| 依赖闭包（main/WebUI/import-worker/zip-worker） | PASS，0 违规 |
| npm pack 文件清单 | 165 文件，无浏览器产物 |
| 最终隔离宿主 | 见 `phase1.1-host-acceptance.md` |

## 版本声明

- 这是基于 0.68.4 的未发布 Phase 1.1 候选包。
- 未执行 npm publish、GitHub push、main 合并或正式环境安装。
- 正式版本号建议 0.68.5，需独立发布审核确定。

## 结论

候选包：PASS（浏览器零服务；SSM 审批仍为发布门禁待办）。
