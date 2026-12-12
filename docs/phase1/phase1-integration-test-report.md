# Phase 1 集成测试报告

## 范围

- 统一质量核心与 Library 的真实集成。
- 传统小说引擎任务与统一审查。
- 本地入口（同步/面板/bytes/worker/多文件/文件夹/ZIP/EPUB/PDF/MD）。
- 主会话复核队列与 World 工具。
- 真实 Java 运行时与 8 条公开来源。
- 隔离 Coopanion 宿主（默认配置与旧浏览器配置）。

## 结果汇总

| 集成面 | 结果 | 证据 |
|---|---|---|
| 全量自动化测试 | PASS，1348/1348 | `evidence/full-tests-final.log` |
| 类型检查（Node + WebUI） | PASS，0 错误 | `evidence/typecheck-final.log` |
| 帮助内容官方检查 | PASS，21 guides / 17 releases | `npm run check:help` 输出 |
| 真实运行时自检 | PASS，Java 21 / 桥接 / 13 规则 | `evidence/verify-runtime.log` |
| 8 来源真实获取 | 5 PASS / 3 BLOCKED | `evidence/engine/results.json`、`engine-supplement/results.json` |
| 隔离宿主双模式 | PASS | `evidence/host-final/results.json` |
| 依赖闭包（main/webui/worker/zip） | PASS，0 违规 | `evidence/dependency-closures.json` |
| npm 候选包 | PASS，165 文件，无浏览器产物 | `evidence/npm-pack-files-final.txt` |

## 关键集成断言

- 同一文本通过不同本地入口得到相同 N0–N4 状态。
- 引擎先预检后下载的旧序列已移除；统一审查只运行一次。
- N3 人工残本：自主任务不自动入架，显式 `novel_import_partial` 后入架且不排队。
- N4：书架不增加，原始文件与结构化拒绝报告保留。
- 报告故障：记录 `integrityUnavailable`，不生成 N0。
- 主会话复核：真实模型读取案件并提交，书架摘要 `adjudicated=1`。
- 零浏览器：两种宿主配置、七个生命周期点，无浏览器进程/端口。
- Java Bridge：真实宿主健康检查通过；未因删除浏览器而关闭 `allowNetwork` 或 Java Bridge。

## 未完成项

- 三个外部书源 BLOCKED（详见 `phase1-novel-engine-e2e.md`）。
- `check:ssm` 对 8 个共享文件要求 SSM 负责人书面确认（详见 `phase1-known-limitations.md`）。
- 扫描 PDF 仍不支持 OCR；这是产品既有边界，不是本次回归。

## 结论

集成测试：PASS（外部来源部分 BLOCKED 已如实记录）。

没有用模块单测代替实际入口测试；入口矩阵、宿主上传和真实引擎均有独立证据。
