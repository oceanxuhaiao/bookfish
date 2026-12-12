# Phase 1 隔离宿主验收

## 环境

- 最终候选：由 `evidence/cortico-world-bookfish-0.68.4.tgz`（SHA-256 `7e1c17...`）临时解包安装，不是开发目录；安装沙箱在宿主验收后清理。
- 宿主：本机已安装 Coopanion Core（`E:/zcdfy/Coopanion/resources/app`）。
- 隔离方式：独立 `CORTICO_HOME`、独立扩展目录、`CORTICO_START_PAUSED=1`，不触碰正式部署、正式书架或正式扩展。
- Provider：复用已有隔离 Provider 目录（`E:/zcdfy/Coopanion/data-c2/home/providers`，DeepSeek 端点），只复制配置，不输出密钥。
- 运行时：官方 1.12.0 运行时包解包后复制进沙箱；使用短 ASCII 沙箱路径，避免 Windows Java 对长路径的限制。
- 原始结果：`evidence/host-final/results.json`；每个阶段的进程/端口快照与 `core.log` 见 `evidence/host-final/*/`。

## 场景

每个模式都执行：

1. 全新 Core 启动，BookFish World 挂载。
2. 空闲 1.5 秒。
3. 真实分块上传 + import-worker 提交，检查统一报告且已读进度为 0。
4. 二进制 N4 导入，检查书架拒绝与结构化证据。
5. 配置变化（关闭 allowNetwork）。
6. World 重启。
7. Core 关闭并重新启动。
8. World 禁用/重新启用。
9. 进程树与 TCP 端口快照。

模式：

- `default`：全新默认配置。
- `legacy-browser-true`：显式写入 `txtAcquisitionEnabled=true`、`browserBridgeEnabled=true`、端口 47891/9333、PageChannel、普通模式同意等历史字段。

## 结果

| 检查 | default | legacy-browser-true |
|---|---|---|
| Core 启动/挂载 | PASS | PASS |
| 零浏览器进程/端口快照（挂载/空闲/配置变化/World 重启/Core 重启/禁用/启用） | PASS | PASS |
| Java Bridge 真实自检 | PASS | PASS |
| 真实 worker 上传 + 统一报告 + 未读进度 | PASS | PASS |
| N4 拒绝且保留证据 | PASS | PASS |
| 主会话真实复核裁定 | PASS（adjudicated=1） | 未重复调用模型，避免重复成本 |
| World 禁用/启用 | PASS | PASS |
| 旧配置是否重新激活浏览器 | 不适用 | 否 |

补充：

- 两模式均无 `bookfish_import_txt` 工具，`bookfish_review` 存在。
- `status` 中没有 `txtAcquisition` 字段。
- N4 报告文件保存在 `content-integrity/` 下，原始文件保留。
- 主会话复核案例为“重复章节号、不同正文”，模型提交后 `adjudicated=1`，状态保持 `N2_UNCERTAIN`，没有被升级为确认缺陷或 N0。

## 未覆盖

- 本次宿主场景没有再次执行真实外部书源下载；该项由独立的 8 来源端到端脚本完成（5 PASS / 3 BLOCKED）。
- OS 快照是时间点证据；与源码搜索、依赖闭包和 npm 包清单合并判定。
- 复用已有隔离 Provider 会消耗真实模型调用；只执行一次复核闭环，未对两个模式重复调用。

## 结论

隔离宿主验收：PASS。最终候选双模式共 27 项 PASS、0 FAIL、0 BLOCKED。

候选包可独立安装、独立启动、独立卸载；旧浏览器配置不会复活服务；传统 Java Bridge 和主会话复核均正常。
