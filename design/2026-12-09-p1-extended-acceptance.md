# P1 扩展验收

## 范围

PR 行内评审、项目级多仓库、插件/MCP/技能深度。

## 验证

- protocol/core/desktop typecheck：0
- 51 个测试文件、500 项测试通过
- PR review actions：70 项聚焦测试；head 冲突/能力门控/一稿一次/空评论拒绝
- Project group：39 项相关测试；扫描/分组/仓库路由
- MCP/skills/plugins：121 项 app 测试；探针分类、动态搜索锚点
- build:next 成功
- core 重启加载新 RPC，应用 live-core
- 设置搜索 MCP 返回具体设置项；空测试会话已清理

## 未验证

- 真实 GitHub/GitLab PR 评论/review 未实机调用
- GitLab request-changes 明确不支持并拒绝
- 项目组未在真实多仓文件夹端到端建会话/提交
- MCP 探针未连接真实服务器
- 插件页面打开仍不支持（未伪造按钮）
- 旧 core 测试套件在 Windows 仍有超时/EBUSY
