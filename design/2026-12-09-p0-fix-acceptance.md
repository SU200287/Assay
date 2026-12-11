# P0 修复验收（2026-12-09）

## 范围

任务 Git/任务 Diff、发送幂等、队列编辑、完整草稿、归档/未读权威、窄窗侧栏、图片 LRU。

## 验证

- `typecheck:next`：0
- `build:next`：成功
- renderer-next：21 个测试文件、176 项测试通过
- 真实窗口：
  - 发送「只回复 OK」→ 用户 1 条、助手回复 OK
  - 窄窗 800px → 出现「打开侧栏」，抽屉/遮罩工作
  - 草稿「草稿持久化测试」→ 切到别的会话再切回，文字恢复
  - 上下文 3%；无运行时报错
- 测试会话已删除，应用已重载回原会话。

## 未验证

- 任务会话 Git/交付卡没有真实任务数据点选；由 24 项目标/仓库路由测试覆盖。
- 发送断线回执丢失未做真实断网注入；由 send-attempt 测试覆盖。
- IndexedDB 草稿图片未在 Electron 中实际重启恢复；元数据/降级路径有测试。
- 归档/未读未真实归档用户会话；纯状态测试 14 项。
- 图片 LRU 未做真实内存测量；缓存单测 14 项。

## 追加：请求 Dock / 队列 / 启动器

- 请求 Dock：审批/问题移到输入框上方，多请求标签，隐藏 composer，文档级键盘，回执显示具体选择；单元测试覆盖回执与恢复。
- 队列：moveQueued 上移/下移、held 放行、Cmd/Ctrl+Shift+Enter 队首、Interrupt & send（settle 能力门控）、Esc 停止。
- AgentPicker 已接入新会话；只允许 readiness 通过的 Agent；权限用 core 默认值与模型 autoMode 解析。
- 工作区缺失恢复：重新检查、选择文件夹、新建无项目会话。
- 最终：typecheck 0、build 成功、renderer-next 25 文件 202 测试通过。
- 真实窗口：新会话 AgentPicker 可见；权限 chip 显示「全部放行」；发送「只回复 OK」成功；无测试会话残留。

## 追加：队列暂停 / Provider / 统一跳转

- core/protocol 新增 pauseQueue/resumeQueue/clearQueue、ChatState.queuePaused、ChatQueued.options 快照与 feature。
- UI 新增暂停/继续/清空、暂停原因、选项快照提示；无能力时禁用并说明。
- 会话内 Provider/账号芯片接入，按 core 能力与可用账号显隐。
- 统一跳转实测：file-search 查询显示 4 个文件 + 23 条内容，分组/预览/快捷键正常。
- 最终：protocol/core/desktop typecheck 0，330 项相关测试通过，build 成功。
- 未验证：暂停/恢复真实运行队列、Provider/账号真实切换、任务数据。
