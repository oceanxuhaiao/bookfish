# Phase 1 传统小说引擎真实端到端

## 环境

- 运行时：`bookfish-novel-runtime-1.12.0-bf1-win32-x64.zip`，85,784,286 字节，SHA-256 `b9f16f...`（来自官方运行时包）。
- 解包：189,431,419 字节。
- Java：Temurin 21.0.8+9-LTS。
- so-novel：1.12.0。
- 书源规则：13 条，SHA-256 `9ffaf5324138a7f62cf567175ef8a8d26af3037d42ee5bb772093a201625e92e`，与任务书一致。
- `verify:runtime`：PASS，Java/桥接自检通过，来源站点可达。
- 原始日志：`evidence/verify-runtime.log`；逐来源结果：`evidence/engine/results.json`、`evidence/engine-supplement/results.json`。

## 公开来源结果

测试查询优先《阿Q正传》，失败时依次尝试《狂人日记》《故乡》《孔乙己》《社戏》《药》。

| ID | 来源 | 结果 | 细节 |
|---:|---|---|---|
| 1 | 香书小说 | PASS | 搜索/目录/正文/统一审查/入架；N0_NORMAL |
| 5 | 笔尖中文 | PASS | 搜索/目录/正文/统一审查/入架；N0_NORMAL |
| 6 | 悠久小说网 | PASS | 搜索/目录/正文/统一审查/入架；N0_NORMAL |
| 7 | 阅读库 | PASS | 搜索/目录/正文/统一审查/入架；N0_NORMAL |
| 8 | 笔趣阁365 | BLOCKED | 《狂人日记》候选、目录、正文均取得，但下载在 90 秒边界内未完成，任务超时；未伪造质量报告 |
| 9 | 第八中文网 | PASS | 搜索/目录/正文/统一审查/入架；N3_CONFIRMED_PARTIAL，按可读残本保留 |
| 11 | 少年小说网 | BLOCKED | 六个公版标题均未返回可匹配候选 |
| 12 | 新笔趣阁小说网 | BLOCKED | 《阿Q正传》目录取得，正文下载超时；未入架 |

统计：5 PASS / 3 BLOCKED / 0 FAIL。外部来源不可用或超时按 BLOCKED 记录，没有用 Mock 冒充真实成功。

## 统一审查证据

- 5 个成功来源都产生 `qualityReport`，`admission.importable=true`；N3 来源保留残本语义。
- 每一次成功获取只扫描一次；引擎预检不再作质量否决。
- 没有正文时任务失败，不生成报告；有正文但引擎超时/非零退出时，正文保留并进入统一审查（新增回归测试 `reviews acquired bodies after the engine deadline`）。
- 来源 8 的补测显示目录 74 章、正文 74 章都已取得，但任务在 90 秒边界内没有完成状态提交；按 BLOCKED 处理，不以部分文件冒充完成。

## 5 条非公开规则

- 产品公开来源 ID：1、5、6、7、8、9、11、12（8 条）。
- 非公开 ID：2、3、4、10、13。
- `tests/phase1-novel-pipeline.test.ts` 断言公开 ID 集合精确为 8 条，并对 2/3/4/10/13 的候选启动请求全部拒绝；伪造 sourceId 会被服务端按 URL 主机重新映射，不能打开非公开规则。

## 安全保护

- 来源 ID、Host、bookPath 校验保留。
- 传输超时、无法连接、无正文仍停止。
- 不登录、不购买、不绕过验证码或付费限制。
- 目录疑点、缺章、重复和目录变化不再提前拒绝可读正文。

## 结论

传统引擎端到端：PASS（5 条真实成功，3 条外部来源 BLOCKED 且有证据）。

Java Bridge 正常；公开来源范围未扩大；统一审查覆盖所有成功获取的正文。
