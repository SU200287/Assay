# P2 第一批验收

## 范围

浏览器批注/光标、真实回合证据、Dock 懒加载、Workflow/编排。

## 验证

- protocol/core/desktop typecheck：0
- 71 个测试文件、582 项通过（1 skipped）
- 浏览器真实 Electron 页面预演 10/10：框选/元素/取消/指针生命周期
- Evidence：28 项测试；任务链路单测通过
- Workflow E2E：4 项通过（fake agentCalls）
- Dock：首屏 JS 1960.33→1531.73kB，CSS 345.31→316.15kB；8 个面板分块
- desktop build 成功；renderer-next build 成功
- Electron 与 core 已整体重启，新壳 live-core

## 未验证

- 浏览器批注未在真实 Agent 轮次走完整截图→附件→聊天链路
- Agent 指针无 turn-end 信号，依赖 900ms 淡出
- 回合证据只在内存，core 重启后历史回合无证据
- 单独运行检查不会自动挂到回合
- Workflow 未用真实模型/provider/daemon 重启；worktree setup/merge 未手工验证
- Dock 懒加载未在真实读屏/帧率测
- 原生子 Agent 控制、Computer-use、完整全量回归仍未完成
