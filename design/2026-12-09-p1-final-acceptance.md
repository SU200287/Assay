# P1 最后四项验收

## 范围

委派详情/控制、动态设置搜索、关闭视图恢复、PR Guide 行跳转。

## 验证

- protocol/core/desktop typecheck：0
- 45 个测试文件、407 项测试通过
- PR Guide 服务测试通过；多仓库/快捷键/关闭视图/委派详情测试通过
- build:next 成功
- core 重启加载 PR Guide RPC；应用 live-core
- 设置动态搜索、生命周期、多仓库 Git 卡片已在真实窗口可见
- 测试产生的 3 个空「新会话」已删除

## 未验证

- 委派卡详情/取消/续跑/子会话未在真实 AgentCall 数据上点击
- 原生子 Agent 详情只读，core 无取消/继续接口
- PR Guide 真实模型调用、真实 PR 行跳转未实测
- 关闭视图跨重启恢复未实测
- 动态设置深链滚动/高亮未点击验证
- 多仓库提交/推送未在真实多仓库任务上执行
- 旧 core 测试套件仍有个别 Windows 环境超时/EPERM
