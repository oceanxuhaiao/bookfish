# BookFish 0.71.1 —— 追加新章节支持 EPUB 和 PDF

0.71.1 是「更新这本书」的格式扩展版本。之前只能选择 TXT / Markdown，现在也可以直接选择 EPUB 和带文字层的 PDF；解析、预览、确认追加、撤销和阅读连续性规则保持不变。

## 更新内容

- 「更新这本书」的文件选择器新增 EPUB 与带文字层的 PDF。
- 支持只含新增章节的 EPUB / PDF，也支持完整新版文件并自动截出新增部分。
- EPUB / PDF 沿用本地导入的解析和上传路径，扫描版 PDF、DRM 或损坏的 EPUB 会明确失败，且不改动原书。
- 手动纠正新增起点时，服务端复用已提取内容重新预览，无需重复上传和解析文件。
- 原书阅读进度、手账、读后感、阅读顺序和分享记录保持原样；未读追加仍可撤销。

## 验证

- WebUI 构建产物 `lib/webui-reading-order-0127d8ee8e2b.js`，SHA-256 为 `0127d8ee8e2b302c6b0324915fab0bb5dddafb759eaf59bf170330c8fed8d176`。
- 全量测试 166 个测试文件、1619 条通过。
- 两套 TypeScript 检查、`check:boundaries`、`check:help`、`check:ssm` 通过。
- Cortico 官方 `describe:extension`、`check:extension` 与 `verify:world --no-fetch` 通过。
- 真实 Coopanion 宿主已加载同一个 0.71.1 本地候选；手工测试样例见 `测试样例/追加新章节-EPUB-PDF-20261230/`。
