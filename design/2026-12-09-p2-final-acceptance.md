# P2 最终三项验收

## 范围

原生子 Agent 控制、Computer-use Windows、全量回归准备。

## 验证

- protocol/core/desktop typecheck：0
- 58 个测试文件、659 项通过
- 原生子 Agent：Claude 后台 Task `stoppable`→stop_task；Codex/前台无单停，父回合 Stop 文案明确
- Computer-use Windows 真机（charmap）：多显示器枚举、快照、type/click/key/hotkey/scroll/drag、等待、monitor 范围拒绝、受保护应用拒绝
- 审计日志：500 条、不记录输入文字/按键/截图
- desktop/main + renderer-next 构建成功
- Electron 与 core 重启，新壳 live-core
- 设置页显示桌面控制审计/快捷键/关闭视图恢复/Diff/保存等新动作

## 未验证/阻塞

- 原生子 Agent 独立会话/继续：Claude/Codex 客户端协议无接口，未实现
- 真实多显示器/负坐标/125%-150% DPI：当前单屏 100%
- 真实密码管理器窗口未实测
- macOS helper 无 macOS 环境，保持 available:false
- 完整全量测试未跑；真实 Agent/PR/队列/请求/工作流全链路回归仍需最终执行
