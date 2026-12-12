# Phase 1 基线冻结记录

- 任务：BookFish Phase 1，小说质量审查架构独立移植、全入口接入与浏览器体系移除
- 正式包：`cortico-world-bookfish@0.68.4`
- npm SHA-256（任务书给定）：`400e8c1caf359cd9e8b9267cf35b3ebde7a0744da509ab3977a46c8362f33a09`
- 基线 Commit：`93cc64b54ee50842f42284a6362b16250124a1bd`
- 基线提交时间：2026-12-02 15:37:55 +0800
- 基线提交说明：`release: 0.68.4 cross-device import fix`
- 候选分支：`release/quality-review-0.68.4`
- 独立工作树：`output/quality-review-0.68.4-worktree`
- 研发参考工作树：`output/wp4-runtime-r2-worktree`
- 研发参考 HEAD：`196f604522008ed7236759576be406282c053682`（0.68.24）

## 基线核验

- `93cc64b54ee50842f42284a6362b16250124a1bd` 在候选仓库中存在，提交说明与 0.68.4 发布记录一致。
- 本机仓库没有 `v0.68.4` 标签；因此不以标签作为基线证明，只使用任务书给定 Commit 和逐文件内容映射。npm 包同样不提供 `gitHead`，报告不把它宣称为 npm 提供的 gitHead。
- 基线跟踪文件树：1348 条，逐条 blob 记录见 `evidence/baseline-tree.txt`。
- 基线提交正文见 `evidence/baseline-commit.txt`。
- 跨卷提交修复 `1089f506547d3d3071f3a1acf001e844d7286ec3` 是基线祖先（`git merge-base --is-ancestor` 通过）。
- `src/book-storage.ts` 中 `EXDEV` 分支保留：同盘 `rename` 失败后复制到目标目录旁、校验后再提交；本次没有删除或弱化该行为。

## 工作树与依赖

- 工作树从基线 Commit 新建，未从当前混合 WP-4 研发分支拉出。
- 依赖在独立工作树内按仓库锁文件安装，未引用开发主目录的 `node_modules`。
- 发布候选从该工作树构建；候选包不包含开发工作树、测试沙箱或私有运行数据。

## 不采用的基线

以下来源未作为正式基线：

- 当前混合 WP-4 研发分支。
- `0b8e363` 发布记录提交。
- `f0da0a2` 重建版本。
- 旧默认扩展目录中的脏代码。
- 任何未提交的研发文件直接冒充正式功能。

## 结论

基线：PASS。

基线 Commit、工作树、依赖来源和 EXDEV 行为均可复核；候选工作树在实施前与 npm 0.68.4 的源码锚点一致。
