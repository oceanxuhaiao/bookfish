# Phase 1.1 真实宿主验收

> 本文件记录 0.68.4 内部候选的宿主验收；0.69.0 正式包另做了一次 27 项 PASS 的最终宿主验收，记录在 `docs/release-0.69.0/host-acceptance/`。

## 环境

- 最终候选：`cortico-world-bookfish-0.68.4-phase1.1-candidate.tgz`（SHA-256 `c712a4c9...`）。
- 宿主验收执行后，最终包只更新了 `src/protocol/selection.md` 的模型文案，使“单任务内有界换源”与运行时一致；没有运行时逻辑、工具或配置变化。
- 隔离 Coopanion Core：独立 `CORTICO_HOME`、独立扩展目录、`CORTICO_START_PAUSED=1`；短 ASCII 沙箱路径避免 Java 长路径问题。
- Provider：复用已有隔离 DeepSeek 配置，只复制配置，不输出密钥。
- 运行时：官方 1.12.0 运行时（Java 21 / so-novel 1.12.0 / 13 规则）。
- 结果：`evidence/host-final/results.json`；快照与 `core.log` 在 `evidence/host-final/*/`。

## 自动化宿主验收（最终候选）

两种模式：`default` 与 `legacy-browser-true`（显式注入旧浏览器字段和端口）。

- 27 项 PASS，0 FAIL，0 BLOCKED。
- 生命周期：启动、挂载、空闲、配置变化、World 重启、Core 重启、World 禁用/启用。
- 每步零浏览器进程/端口快照 PASS。
- Java Bridge 真实自检 PASS（两模式）。
- 真实 worker 上传 + 统一报告 + 未读进度 PASS。
- N4 拒绝并保留结构化证据 PASS。
- 真实主会话复核 PASS（adjudicated=1，N2_UNCERTAIN）。
- 旧浏览器配置未重新激活服务。

## 真实 WebUI 观察

隔离 Core 的 WebUI 在真实 Workspace Browser 打开（不是 jsdom）：

- 书架显示 `ui-N0.txt`、`ui-N2.txt`、`ui-N3.txt`。
- N3 详情展开显示：N3 含义、`已确认不完整`、7 项证明事实、异常分类“章节正文重复×1”、来源、时间、规则版本、报告 ID。
- N2 详情展开显示：`尚未证实`、异常总数 2、分类“章节编号重复×1；疑似缺章×1”、**复核队列：待处理 2**、状态 pending。
- N2 异常证据展开显示 `ev1..ev5` 的标题/序列证据。
- N0 未显示“已证实完整”。
- 质量面板未渲染整本正文。

原始文本：`evidence/ui-host/ui-observed-text.txt`；书架摘要：`evidence/ui-host/ui-books.json`。

## 覆盖边界

- 真实宿主 UI 直接验证了 N0/N2/N3、UNVERIFIED、CONFIRMED_INCOMPLETE、复核计数和证据展开。
- UNKNOWN 与 VERIFIED_COMPLETE 的展示由 `tests/webui/quality.test.ts` 受控夹具覆盖；没有在宿主中伪造一份“已证实完整”的真实书。
- 没有重复消耗模型成本验证两个相同模式；真实主会话复核只执行一次。

## 结论

真实宿主验收：PASS。

候选包可独立安装、启动、重启和卸载；零浏览器服务、Java Bridge、主会话复核与质量 UI 均正常。
