# P1 第四批验收

## 范围

PR AI Review Guide、多仓库 Source Control、剩余本地快捷键。

## 验证

- protocol/core/desktop typecheck：0
- 42 个测试文件、362 项测试通过
- PR guide service 测试 17 项：prompt/解析/路径校验/行号钳制/上限/head 缓存/模型不可用
- 多仓库 RealDock：真实窗口显示仓库卡片、仓库路径、分支、独立提交/推送/拉取与禁用原因
- 快捷键：Diff 查找、批注提交、文件保存迁移到注册表；设置可录制
- build:next 成功；core 重启加载新 RPC，应用 live-core

## 未验证

- PR Guide 未请求真实模型服务；使用注入 ask 的单测
- 未在真实任务多仓库上执行提交/推送
- PR guide 行号链接到 Diff 只打开文件不定位行（RealDock 监听未扩展）
- 完整 core pull-request-service.test 旧套件超时
- 测试超时可能残留系统临时目录
