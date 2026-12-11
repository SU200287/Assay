# 跨产品逻辑与体验审计（2026-12-09）

对比对象：

- Orca `E:\代码\Orca\orca-1.4.259`
- T3 Code `E:\代码\Orca\T3Code\t3code-main`
- Antumi `E:\代码\Orca\antumi\antumi-main`

审计方式：按用户任务拆到 15 个域，逐域看源码中的状态机、失败路径、键盘/恢复逻辑，再对照 Assay 当前实现。只看页面不算完成。

## 结论

Assay 的问题不是“功能数量少”，而是：

1. **状态机不完整**：主路径能跑，分支/失败/恢复靠零散补丁。
2. **用户感知断层**：发送后等待、失败、排队、插入、恢复，没有统一反馈。
3. **生命周期缺失**：会话、队列、任务、worktree 没有完整的开始/暂停/恢复/归档/清理。
4. **可发现性差**：能力藏在 hover/菜单，设置不完整，用户不知道有 Steer/Queue/Pause 等。
5. **验证不足**：单测和类型检查多，真实任务/真实等待/真实检查少。
6. **重复实现**：AgentCall 扇出与原生 Task 扇出、demo 与 live 组件并存。

## 一、用户感知审计

| 感知维度 | 用户现在会感到什么 | 成熟产品怎么做 | Assay 目标 |
|---|---|---|---|
| 响应性 | 发送后可能空白、排队无反馈 | Orca/Antumi 立即出现 pending/乐观气泡/发送状态 | 100ms 内可见状态 |
| 控制感 | 想插话却进了队列，不知道为什么 | Orca 主发送按设置 Queue/Steer，Cmd/Ctrl+Enter 反向，卡片可 Steer/Interrupt | 行为可预期、可切换 |
| 连续性 | 切走/失败/重启后上下文、队列、草稿可能断 | T3 线程生命周期 + 恢复；Orca 重启续聊；Antumi delivery reconcile | 不丢草稿/队列/上下文 |
| 可发现性 | 很多能力藏在 hover 或代码里 | Orca 发送选项卡、活动 inbox、Cmd-J；T3 command palette | 关键动作有可见入口 |
| 平静度 | 侧栏/工具/状态词噪音 | Orca hover 控件、最小卡片；T3 分组侧栏 | 默认安静，操作时出现 |
| 信任感 | 检查/改动/证据可能过期或看起来像真的 | T3/Orca stale 检查、真实 diff 来源；Antumi 证据 | 每条证据可追溯、过期明确 |
| 可恢复性 | 出错只看到原文，重试可能无用 | Orca usage limit/账号；T3 error banner；Antumi delivery retry | 每个失败有下一步 |
| 一致性 | 同类操作在不同页面不同 | 三套产品都有统一 shell/键盘/组件 | 一套控件、一套状态词 |
| 性能感 | 长会话/原图/工具输出可能卡 | T3 性能作为 bug；Orca 原生 watcher/隐藏释放；Antumi 图片缩放 | 有预算并测量 |

## 二、功能逻辑逐域对比

### 1. 发送 / 停止 / Follow-up

**成熟逻辑**

- Orca：
  - 默认 Queue，设置关闭后 Steer（`native-chat-follow-up-behavior.ts`、`ChatBehaviorSetting.tsx`）。
  - 主发送执行默认行为；Cmd/Ctrl+Enter 执行相反行为（`use-native-chat-composer-keydown.ts`）。
  - `stops = isWorking && !hasDraft`（`NativeChatComposerActions.tsx`）。
  - 发送悬浮卡列出 Queue/Steer/Stop 与快捷键（`NativeChatSendModeCard.tsx`）。
- T3：
  - Queue/Steer 跟随设置；Cmd/Ctrl+Enter 反选；空输入快捷键插入队首卡。
- Antumi：
  - 发送方式矩阵：发送、排队、插入、中断后发送、发送到新会话；失败/中断保留队列。

**Assay 当前**

- 主发送已改为运行中默认 Steer；Cmd/Ctrl+Enter 反向；悬浮卡可切默认。
- 缺：正式设置页、Interrupt & send、steerInterrupts、队首快捷键。

**优先级：P0**

### 2. 队列

**成熟逻辑**

- Orca：Pause/Resume、Send all、Clear all、拖拽排序、队首 Steer、编辑/删除、发送时保留选项、失败 hold。
- Antumi：队列可编辑、reorder、release、send now；失败/中断保持队列。
- T3：队列消息保留选项，失败恢复。

**Assay 当前**

- 有编辑/删除/立即发送/全部发送/插入最早。
- 缺 Pause/Resume/Clear all/拖拽排序/队首快捷键。
- `ChatQueued` 不保留 Agent/模型/权限。

**优先级：P0**

### 3. Agent / 模型 / 推理强度

**成熟逻辑**

- Orca：只列可用 Agent；模型、effort、权限同一面板；搜索；记住默认。
- T3：按能力禁用并解释；项目默认覆盖；keybinding 选模型/effort。
- Antumi：ChatModelPicker，模型 label+description，effort chips。

**Assay 当前**

- 模型/effort 已可用；Agent 菜单过滤已安装。
- 缺统一 AgentPicker（组件已有但未挂载）、搜索、正式默认设置、项目覆盖。

**优先级：P0/P1**

### 4. 会话连续性与交接

**成熟逻辑**

- T3：线程生命周期；Provider 切换做预算内 handoff；rewind/fork；重启恢复。
- Orca：重启续聊、CLI↔native fork、usage limit 续跑。
- Antumi：handoff 工件、可见上下文、失败恢复。

**Assay 当前**

- 有 fork、agent handoff、草稿/队列恢复的部分。
- 缺生命周期、正式 handoff 预算、重启恢复验证、rewind workspace。

**优先级：P1**

### 5. 交付状态与失败恢复

**成熟逻辑**

- Antumi：乐观用户气泡；sending/sent/failed/uncertain；重试/编辑/恢复输入；中断等待→强制停止。
- T3：错误 banner 提取 provider 错误，给出 usage/admin/workspace 恢复路径。
- Orca：usage limit/账号切换、队列暂停/Resume。

**Assay 当前**

- 有发送失败提示、422 新会话恢复、模型提示。
- 缺消息级状态、逐条恢复、工作区丢失恢复、正式通知。

**优先级：P0/P1**

### 6. 提问 / 审批 / 计划

**成熟逻辑**

- Antumi：请求 Dock 固定在输入框上方，多个请求 tabs，键盘数字选择/Enter，审批理由、问题多题、notes-to-all、回执。
- Orca：问题进入 prompt band，答案可一次提交。
- T3：子 Agent approval 汇总到父会话。

**Assay 当前**

- 真实审批/问题卡在消息流内；没有请求 Dock、多请求 tabs、完整键盘、回执。
- `AskFlow` 是 demo 组件，不参与真实实时问题。

**优先级：P1**

### 7. 工具 / 回合 / 子 Agent

**成熟逻辑**

- Antumi：回合折叠、活动轨、文件/检查 rollup；工具卡按域分组；委派扇出；子 Agent 可查看。
- Orca：turn diff rollup、子 Agent sheet、工具卡、文件卡。
- T3：子 Agent 时间线、父会话审批。

**Assay 当前**

- 活动组、折叠、耗时、原生 Task 扇出已有。
- 缺真实 profile 名称、子会话详情、取消/继续、工具卡可复制/可展开细节。

**优先级：P1/P2**

### 8. 委派

**成熟逻辑**

- Antumi：主 Agent 圆环、连线、profile、工作树/scope、错误/结果、取消/继续、成员请求。
- T3：delegated subagent、隔离 worktree、模型选择、父会话审批。
- Orca：subagent sheet、per-agent transcript。

**Assay 当前**

- 有 AgentCall fanout 和原生 Task fanout；缺子会话详情、profile 名称、cancel/resume、结果回传交互。

**优先级：P2**

### 9. Diff 评审

**成熟逻辑**

- T3：turn/uncommitted/branch/commit 四种来源；行批注变成 composer chips；diff find；split/unified。
- Orca：diff 卡、note for AI、文件打开路由、Git 面板。
- Antumi：TurnChanges、评审意见。

**Assay 当前**

- 行批注、Quote、直接发送；缺 split view、diff find、chips、四种来源、每文件内联展开。

**优先级：P1**

### 10. 检查 / PR

**成熟逻辑**

- T3：PR checks 分组、Review Guide、watch PR、line comments。
- Orca：检查/PR、Create PR 靠近分支、检查失败回灌。
- Antumi：验收检查、失败回灌、stale。

**Assay 当前**

- 提交验收运行检查、失败回灌、stale 有；缺独立运行检查、PR 队列/watch、检查真实回归。

**优先级：P1/P2**

### 11. 文件搜索 / 打开路由

**成熟逻辑**

- Orca：一个搜索框搜文件名+内容；链接 hover 预览；文件按类型打开到正确位置。
- T3：项目内容搜索、文件标签、Markdown/HTML/CSV/PDF 预览。
- Antumi：文件面板、标签、路径菜单。

**Assay 当前**

- 文件名+内容搜索已做；缺行号定位、文件类型路由、链接预览。

**优先级：P1**

### 12. 任务 / Worktree 生命周期

**成熟逻辑**

- T3：Pinned/Active/Working/Settled/Snoozed/Archived；5 秒 Undo；自动 settle；PR 关联；worktree 清理。
- Orca：Workspace Cleanup、PR 保护、分支清理。
- Antumi：任务板、依赖、worktree 分组清理。

**Assay 当前**

- 任务板/依赖/worktree 有；缺 settle/snooze/archive/undo/自动规则/清理安全。

**优先级：P1**

### 13. 注意力 / 通知

**成熟逻辑**

- Orca：Activity Inbox、attention policy、Unreads/Mark all read。
- T3：通知 gate、Needs input/completion、远程审批。
- Antumi：attention model、request popup、通知去重。

**Assay 当前**

- 需要我分类/去重/直达；缺真实等待数据回归、Activity 中心、跨端/系统通知策略。

**优先级：P1**

### 14. 搜索 / 键盘 / 设置 / 引导

**成熟逻辑**

- Orca：Cmd-J 统一跳转、快捷键提示、onboarding。
- T3：command palette、可重映射 keybindings、session import onboarding。
- Antumi：SearchPalette、ChatFind、设置搜索、快捷键页。

**Assay 当前**

- Cmd+K 动作面板、聊天查找；缺统一跳转（会话/文件/任务/消息）、快捷键重映射、正式 onboarding/import。

**优先级：P1/P2**

### 15. 性能 / 视觉 / 无障碍

**成熟逻辑**

- T3：性能视为 bug。
- Orca：原生 watcher、隐藏工作区释放、Rust terminal、惰性加载。
- Antumi：图片缩放、对象 URL、回合折叠。

**Assay 当前**

- 长 DOM、原图全量、无虚拟化/内存预算；视觉只覆盖主矩阵。

**优先级：P1（基础性能）/P2（精修）**

## 三、优化方案

### Phase 1：消息状态机与队列（P0，3–5 天）

1. 正式 Follow-up 设置：Queue/Steer，默认明确，设置页持久化。
2. 主发送 + Cmd/Ctrl+Enter 反向 + Cmd/Ctrl+Shift+Enter 队首。
3. Interrupt & send（按 `steerInterrupts`）。
4. 队列 Pause/Resume/Clear all/拖拽排序。
5. 排队消息保留 Agent/模型/权限/附件。
6. 发送状态：sending/sent/failed/uncertain。
7. 真实 Agent 回归：命令运行中插入/排队/停止/重试。

### Phase 2：Agent 与 Composer（P0/P1，2–3 天）

1. 挂载统一 AgentPicker；Agent 搜索、可用性、模型、effort、权限。
2. 引用 pill（文件/图片/skill）。
3. 图片缩放/进度/重试/批注。
4. 失败恢复：工作区丢失、登录、额度、网络。

### Phase 3：请求与评审（P1，3–5 天）

1. 请求 Dock：审批/问题 tabs、键盘、回执。
2. 交付卡内联 Diff、检查、浏览器证据、用量。
3. Diff 行批注 → composer chips；diff find/split。
4. 检查独立运行/重跑/回灌/stale 真实回归。

### Phase 4：生命周期与工作区（P1，5 天）

1. 会话 Pinned/Active/Working/Settled/Snoozed/Archived + Undo。
2. 多仓库 Source Control。
3. Worktree 清理、徽章、项目设置。
4. 文件搜索定位行、按类型打开。

### Phase 5：差异化（P2，5–7 天）

1. 委派：真实 profile、子会话、取消/继续/回传。
2. 证据链：复现→修改→复测→检查→前后截图。
3. T3 式工作流接入真实会话/工作区。

## 四、质量门槛

每个功能必须同时满足：

- 正常路径、失败路径、空态、loading、disabled
- 键盘操作
- 持久化/恢复
- 真实 Agent/真实任务回归
- 参考源码逐项映射
- 浅色/深色/900px 截图
- 自动化测试覆盖纯逻辑

缺一项只能标“部分”，不能标“完成”。

## 五、停止事项

- 暂停新增高级入口，先补基础状态机。
- 不再用 typecheck 作为完成证据。
- 不再说“参考了”而不给源码路径和并排截图。
- 不再让多个代理同时修改共享 UI 文件。
