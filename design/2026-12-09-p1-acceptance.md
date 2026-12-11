# P1 验收记录（2026-12-09）

范围：本轮交付卡、Diff 批注、检查回灌、文件单一搜索。

## 结果

| # | 项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 本轮交付卡 | 通过（单测/SSR） | 最新 turn 文件、浏览器截图、用量、检查、四个动作；无 turn/无证据不显示；9 项测试 |
| 2 | Diff 行批注 | 通过（真实窗口） | 打开 Markdown diff，点击行出现编辑器，添加“这里需要补充测试”，批注列表显示 `文件:行号` + 代码上下文 |
| 3 | 批注回灌 | 通过（代码/单测） | Quote 写入 composer；Send-to-Agent 队列；已解决意见排除；Ctrl/Cmd+Enter、IME 保护 |
| 4 | 检查失败回灌 | 通过（core 测试） | task-service 测试“信任后检查再提交”通过；失败命令和输出发给 Agent，任务保持 running |
| 5 | stale 检查 | 通过（代码/已有测试） | 提交前后 HEAD + diffHash 对比；工作区变化标记 stale |
| 6 | 运行检查按钮 | 通过（类型/静态） | 验收/检查页显示「运行检查并提交验收」，提交中锁按钮，失败刷新状态 |
| 7 | 文件单一搜索 | 通过（真实窗口） | 查询 `searchContent`：文件 0、内容 16；行号与预览；点击内容结果打开编辑器 |
| 8 | 搜索降级 | 通过（代码） | 新 capability `file-content-search`；旧 core 只显示文件名搜索 |
| 9 | 搜索限制 | 通过（测试） | 14 项 core 测试；80 条总上限、单文件 8 条、二进制/大文件跳过 |

## 验证命令

- protocol/core/desktop typecheck：0
- `pnpm vitest run packages/core/src/file-search.test.ts packages/desktop/src/renderer-next`：15 files / 131 tests passed
- `pnpm vitest run packages/core/src/task-service.test.ts -t "asks for trust first" --testTimeout=120000`：1 passed
- 真实 Electron：内容搜索 16 条、Diff 批注添加成功

## 未验证/风险

- 交付卡的任务检查数据与浏览器缩略图未在真实任务会话里注入；由 9 项纯逻辑/SSR 测试覆盖。
- “运行检查并提交验收”按钮未在真实任务上点击（当前 `~/.workbench` 无任务）。
- 内容结果只打开文件，未做行号聚焦；这是为避免破坏现有标签滚动状态。
- 旧 core 降级只做代码路径核对，未启动旧版本 core 实测。

## 追加：原生子 Agent 扇出

- 识别活动组内连续的原生子 Agent 工具调用（Task / Agent / spawn_agent）。
- 主 Agent 在左，子 Agent 卡片在右，SVG 虚线连接，显示状态、任务与耗时。
- 已结束显示勾，失败显示感叹号，中断显示停止符；没有 AgentCall 记录也按同样方式绘制。
- 真实会话验证：5 个子 Agent 卡片、主 Agent、连线与耗时均出现。
