# M0 基线裁剪与 Claude 冒烟

日期：2026-12-05
仓库：`E:\代码\Orca\Workbench`（Antumi 0.22.4 快照）
目标：确认快照能在 Windows 构建、Claude 聊天/终端/检查能跑，并列出可删除模块；不改产品行为。

## 任务

- [x] 建独立仓库，复制 Antumi 快照与设计文档
- [x] `pnpm install --frozen-lockfile` 成功，锁文件不变
- [x] 基线 `typecheck` 通过
- [x] 基线 `test` 通过（6 个核心测试文件，345 通过 / 1 跳过）
- [ ] `@antumi/desktop` build 通过
- [ ] 依赖审计：列出非 P0 包、core 服务、desktop 页面及行数
- [x] 把 `packages/mobile`、`packages/harmony` 移出 workspace（`rm` 被权限拦截，暂放 `attic/`）
- [ ] 删除 `packages/plugin-sdk`、`packages/dsh-runtime`
- [ ] 更新根 `package.json` 与 `pnpm-workspace.yaml`，去掉已删包的脚本引用
- [ ] 删除 core 非 P0 服务：频道、来源收件箱、团队、定时/例程、知识库、插件、宠物、详细用量
- [ ] 删除 desktop 非 P0 页面：定时、团队、频道、宠物、知识库、插件、社区主题、详细统计
- [ ] 保留并验证：项目、会话、任务、worktree、检查、浏览器、终端、文件、源代码控制
- [ ] protocol 新增：`Session.surface`、`Task.originConversationId`、`Check.revision`
- [x] Claude + DeepSeek 最小真实调用（`deepseek-flash` 返回 `OK`，750ms）
- [ ] Claude 聊天冒烟：流式、工具调用、`/plan`、取消、恢复
- [ ] Claude 终端冒烟：TUI、斜杠命令、退出、重启恢复
- [ ] 检查冒烟：`.antumi/project.json` 的 `check` 成功与失败路径
- [ ] 记录基线：冷启动、空闲内存、构建产物大小
- [ ] 输出 `design/m0-baseline-report.md`

## 验收

- 安装和构建可重复，锁文件不漂移。
- 不删除 P0 能力；每删一块跑对应 typecheck/test。
- Claude + DeepSeek 走用户现有 CC Switch 环境，不注入路由。
- 所有失败项写入报告，不隐藏。

## 不做

- 品牌、安装包、更新器（M4）。
- 新 UI、右栏改造（M1/M2）。
- 任务转会话、验收流程（M3）。
