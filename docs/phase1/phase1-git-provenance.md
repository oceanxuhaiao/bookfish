# Phase 1 代码来源与移植台账

- 正式基线：`93cc64b54ee50842f42284a6362b16250124a1bd`
- 研发参考：`output/wp4-runtime-r2-worktree@196f604522008ed7236759576be406282c053682`
- 移植方式：逐文件、逐 hunk 判断；没有整体 cherry-pick 任何混合提交。
- 机器可读台账：`evidence/source-commit-map.json`

## 参考提交

| 参考 | 主题 |
|---|---|
| `adadc32` | unified content-integrity verification across acquisition routes |
| `eb73966` | close unified integrity safety, budget, scanner and partial-import gaps |
| `40ca8d2` | host-first cognition calls with soft budget accounting |
| `662b5a3` | add main-session integrity review opportunity and tool |
| `fcb6d6c` | make main-session integrity reviews recoverable and idempotent |
| `e6bd229` | integrate WP-4 runtime on 0.68.4 with schema 8, chapter normalization and main-session review |
| `a433d3a` | close R2.1 identity, English chapters, tool contract and recovery |
| `60c8df3` | unify quality evidence and acquisition admission for R1.3 |
| `f91fe57` | converge R1.3.1 N0-N4 admission, whole-book proof and HTML acquisition |
| `3c2e4ed` | multi-provider search registry, aggregation and 0.68.19 build |
| `69326eb` | bounded bridge queue, per-site search grants and hint/verified lead classes for 0.68.20 |

这些提交只作为代码来源参考。`e6bd229` 是混合提交，没有被整体 cherry-pick；其中浏览器获取、Provider 搜索和 bridge 部分全部排除。

## 文件归属

机器台账统计了候选工作树内 76 个相关源文件/资源文件：

- 60 个在研发 HEAD 中存在同名文件，可逐文件对照。
- 9 个与研发 HEAD 完全一致。
- 其余文件是在 0.68.4 基线上做的适配：拆除 `txt-acquisition`/浏览器依赖、改用主会话复核队列、把质量判断集中到统一准入。

主要归属：

| 候选模块 | 研发来源 | 处理 |
|---|---|---|
| `src/content-integrity/*` | 同名目录 | 移植 engine/model/verify/adapters/store/failure/service/adjudicate/review-queue；不移植 `host-model.ts` 的后台 cognition 路由，改由主会话复核队列承担 |
| `src/content-processing/admission.ts` | `txt-acquisition/admission.ts` | 抽出为无浏览器依赖的统一准入 |
| `src/content-processing/catalog-identity.ts` | `txt-acquisition/catalog-identity.ts` + identity/work/page identity 纯逻辑 | 只保留目录、章节和身份解析 |
| `src/content-processing/quality.ts` | `txt-acquisition/quality.ts` | 保留解码质量底层能力 |
| `src/content-processing/repair.ts` | `txt-acquisition/repair.ts` | 保留纯文本修复 |
| `src/chapter-heading.ts`、`src/novel-text.ts` | 研发章节分类与 `novel-integrity.ts` 纯函数 | 抽出共享解析/组合函数；旧判决函数不进入运行时 |
| `src/library.ts`、`src/import-job.ts`、`src/import-worker.ts`、`src/novel-fetch.ts`、`src/world.ts` | 研发集成点 + 0.68.4 实际架构 | 在主工作树统一接线，避免多 Agent 冲突 |
| `src/webui/quality.ts`、`src/webui/client.ts` | 研发质量展示 | 只展示持久化证据，不推导全本完整 |

## 明确排除

- `src/txt-acquisition/` 整个浏览器获取目录。
- BrowserBridge、BrowserClient、PageChannel、DynamicPageChannel、CDP、独立浏览器启动。
- 浏览器扩展、MV3 manifest、background、popup、alarm、pairing token。
- `bookfish_import_txt` 工具、RPC、模型提示、UI、配置项。
- WP-4 的 ProviderRegistry、ProviderAggregation、DeepSeek Search、GitHub resolver、多 Provider 搜索与网页探索。
- 研发 `host-model.ts` 的后台模型路由：本阶段按任务要求使用 Coopanion 主会话复核，不再额外建立内部模型客户端。

## 保留

- NovelEngine 的 Java Bridge、传统小说搜索/目录/正文/续传。
- 公开的 8 条书源规则及原始 SHA-256 映射。
- 本地文件、文件夹、ZIP、EPUB/PDF/MD 导入。
- 阅读、书架、记忆、进度、Selection 和 StoryStore 既有接口。

## 结论

来源与归属：PASS。

没有整体 cherry-pick；浏览器与 Provider 代码没有通过移植进入候选包。逐文件台账和排除清单足以复核每个新增模块的来源。
