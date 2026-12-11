# P1 第二批验收

## 范围

独立检查/PR rerun、设置行级搜索、首次引导、长会话性能。

## 验证

- protocol/core/desktop typecheck：0
- core checks/PR rerun focused tests：通过
- renderer-next：286 项测试通过（设置/引导新增 19 项）
- build:next 成功
- 真实窗口：
  - 设置搜索「权限」→ 6 个具体设置项，显示所属分类并提示跳转高亮
  - 长会话窗口化：当前 439 DOM 节点、1 个 thread chunk
- 性能基准：initialCommit 1987.3→173.7ms，firstPaint 2153.6→183.8ms，DOM 21,774→404，内存 72→29.5MB

## 未验证

- 独立运行检查/PR rerun 未在真实任务/PR 上点击
- 首次引导未在全新 home 实跑导入链路
- 旧轮次补挂、查找深历史、恢复深位置只做 bench harness/临时 Playwright
- 性能 expanded 场景未测得
- 快捷键重映射、PR AI Review Guide、多仓库/工作树清理仍待后续

## 第三批：快捷键 / Worktree

- 快捷键注册表、录入器、冲突/保留键、禁用/恢复；全局与聊天发送/查找已接入。
- Worktree 分组/大小/阻塞/无损清理/批量进度/自动清理设置；复用现有 core RPC，无假开关。
- 验证：typecheck 0；renderer-next 38 文件、324 测试通过；核心 worktree 测试 16 项通过；build 成功。
- 真实窗口：设置搜索「快捷键」→ 快捷键卡片；录入器显示 8 个动作；工作树面板空态与自动清理可见。
- 未迁移：DiffView 查找/批注 Enter、Explorer 保存、Sidebar 点击入口、RequestDock 局部键盘、Esc/菜单导航。
- 未完成：PR AI Review Guide、多仓库 Source Control、动态设置实例搜索。
