# P1 第一批验收

## 范围

Diff 评审完整化、线程生命周期。

## 验证

- protocol/core/desktop typecheck：0
- P1 定向测试：14 文件、321 项通过
- 历史迁移测试、lifecycle/undo 测试通过
- build:next 成功
- 真实窗口：Git Diff 打开，统一/并排切换可见；Diff 查找入口存在；侧栏显示进行中/已结算/已休眠/已归档与结算/稍后/自动归档菜单

## 未验证

- Split 视觉未逐行截图比对；Diff 查找输入未真实命中（焦点在聊天时 Ctrl+F 打开的是聊天查找）。
- commit/branch diff 未真实仓库点击。
- 批注持久化刷新未真实重开验证。
- 生命周期未在真实会话执行 settle/snooze/undo，仅纯测试。
- 设置/引导、检查/PR、性能虚拟化留到下一批。
