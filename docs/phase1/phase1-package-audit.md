# Phase 1 候选包审计

## 候选

- 包名：`cortico-world-bookfish`
- 版本：`0.68.4`（不预先决定下一次公开发布版本号）
- 文件：`evidence/cortico-world-bookfish-0.68.4.tgz`
- 大小：1.9 MB；解包 3.9 MB；165 个文件
- SHA-256：`7e1c17dab2b8f5387e1edcfa0796b63502f0dffa240dc7d5ed197a1389a61c7b`
- 文件清单：`evidence/npm-pack-files-final.txt`
- 宿主验收从该 tarball 临时解包到隔离沙箱安装；解包目录不作为审核包的一部分（其中包含 SSM 文件的副本），tarball 与文件清单保留。

## 发布文件白名单

`package.json.files`：

```text
assets
src/**/*.ts
src/ENV_PROMPT.md
src/protocol
src/novel-bridge
lib/import-worker.mjs
lib/zip-worker.mjs
lib/webui-reading-order-29b12eae9e96.js
README.md
CHANGELOG.md
LICENSE
THIRD_PARTY_NOTICES.md
CONTRIBUTORS.md
describe.json
```

不再使用宽泛的 `src`、`lib`、`extension` 目录。

## 产物核验

- `lib/` 只有三个文件：import-worker、zip-worker、当前 WebUI bundle。
- `webUiClient` 指向 `lib/webui-reading-order-29b12eae9e96.js`。
- 旧 `webui-txt-*` 浏览器 bundle 已删除。
- 旧 `webui-reading-order-*` 仅保留当前版本。
- 无 `extension/`、浏览器 manifest、bridge/CDP 文件、浏览器专属权限文件。
- `src/novel-bridge/SonovelBridge.java` 与 `.class` 保留，用于传统 Java Bridge。
- `src/protocol/*.md`、`src/ENV_PROMPT.md` 与源码一致。

## 官方/项目检查

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | PASS |
| `npm test`（130 文件 / 1348 项） | PASS |
| `npm run check:help` | PASS（21 guides、17 releases、当前版本动态存在） |
| `npm run check:ssm` | REVIEW：8 个共享文件需 SSM 负责人确认，blocked=0 |
| 依赖闭包审计 | PASS，四入口 0 违规 |
| `describe.json` 与运行时工具定义 | 一致（15 工具、无 import_txt） |
| 帮助/README 浏览器宣传 | 已清除当前能力描述，历史动态保留 |

## 依赖

- 运行时依赖：`cheerio@1.2.0`、`ipaddr.js@2.2.0`、`unpdf@2.1.0`。
- 无 Playwright、Puppeteer、CDP、浏览器扩展依赖。
- 传统 Java 运行时是用户安装的独立包，不在 npm 包内。

## 结论

候选包审计：PASS。

包内容与源码/构建产物一致，不含浏览器运行产物；唯一未闭环的项目是 SSM 共享区段需要负责人确认，不影响零浏览器结论，但发布前必须完成。
