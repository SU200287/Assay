# 产品体验研究与优化方案（2026-12-09）

## 研究依据

- Orca 源码：`E:\代码\Orca\orca-1.4.259`
- T3 Code 源码与文档：`E:\代码\Orca\T3Code\t3code-main`
- Antumi 源码：`E:\代码\Orca\antumi\antumi-main`
- Orca 发布日志：<https://github.com/stablyai/orca/releases>，重点阅读 v1.4.271–v1.4.297，并用 v1.4.298 做对照。

先给结论：

> Orca 最近十几个版本的重点不是“再加一个大功能”，而是清理日常路径：更安静的侧栏、更少的悬停噪音、更清楚的 Agent 选择、聊天可恢复、队列可控、上传有进度、活动有收件箱、长回复更顺、性能更轻。  
> T3 Code 的强项是“一个线程 = 一个任务 = 一个 worktree”，以及模型/Provider 交接、Diff 批注、远程监督。  
> Antumi 的强项是把执行过程做成可读的卡片：委派连线、请求 Dock、计划决策、队列语义、注意力模型。  
> Assay 现在功能并不少，缺的是把这三家的“日常操作手感”连成一条连续路径。

## 研究结论：三套产品的共同规律

- **Orca：把“每天都会碰到的细节”做到不需要思考。** 最近版本集中在更安静的侧栏、hover 才出现的控件、Agent 选择器、队列 send all、消息回复、聊天查找、上传进度、活动收件箱和性能；不是继续堆大功能。
- **T3 Code：把“一个线程”做成完整工作单元。** 线程有 worktree、分支、生命周期、Diff、PR、检查和恢复；切换 Provider 会做上下文交接，而不是重开。
- **Antumi：把执行过程做成可读的连接组织。** 发送方式矩阵、队列、请求 Dock、计划卡、委派扇出、交付状态和注意力模型，让用户知道“现在发生了什么、下一步该做什么”。

三者的共同点：**输入框是控制面，不是文本框；一轮结束要有可读交付；失败必须有下一步；高级能力默认不打扰。**

## 方案复盘：上一版哪里不可信

上一版方案看起来完整，但有三个问题：

1. **按功能清单而不是用户任务排序。** 读了 Orca 发布日志后，把很多“Orca 有”的功能直接搬进方案，没有区分高频/低频。
2. **漏掉基础控制。** 模型和推理强度是每次发消息都影响质量、速度和成本的选择，却被我当成“模型名称显示”一笔带过。
3. **没有给出“不做”的硬边界。** 多仓库、PR 栈、浏览器导入、远程/手机都写进路线图，会稀释真正影响日常体验的工作。

### 影响评估标准

一个功能进入 P0，必须同时满足：

- **高频**：几乎每个任务都会用。
- **缺失会阻断或明显降质**：不是“有了更好”，而是没有会做错、做慢、做不下去。
- **可在当前架构内完成**：不需要重做进程模型或引入新平台。

### 真正影响体验的功能（按优先级）

| 功能 | 频率 | 缺失后果 | 证据 | 结论 |
|---|---|---|---|---|
| 模型 + 推理强度选择 | 每次发消息 | 选错模型/强度，质量、成本、速度都不可控 | Antumi AgentModelPicker/ChatPicker；Orca v1.4.291/298；T3 keybindings | P0，必须 |
| Agent 启动器只列可用项 | 每次新会话 | 选了不可用 Agent，直接失败 | Orca v1.4.298；T3 provider readiness | P0，必须 |
| 新会话入口一致 | 每次新任务 | 卡在空白页/旧会话，第一条就受挫 | 当前真实 bug | P0，必须 |
| 队列/插入当前轮 | 每个长任务 | 不能纠偏，只能等或中断 | Antumi send-ways；Orca queue header；T3 queued runs | P0，必须 |
| 失败恢复 | 每次失败 | 用户不知道下一步，只能重开 | T3 error banner；Antumi delivery；Orca usage limit | P0，必须 |
| 本轮改动/Diff | 每个编码任务 | 不知道 Agent 改了什么 | T3 turn changes；Orca turn diff；Antumi TurnChanges | P0，必须 |
| 聊天查找/回复单条 | 长会话 | 找不到上下文，重复解释 | Orca v1.4.291；T3 chat.find；Antumi ChatFind | P0，必须 |
| 需要我收件箱 | 每次等待/审批 | 请求散落，容易漏 | Orca Activity inbox；Antumi attention | P0，必须 |
| 安静侧栏/状态 | 全程 | 噪音持续消耗注意力 | Orca v1.4.295/296/298 | P0，必须 |
| 流式输出/性能 | 全程 | 卡顿、跳字、长会话变慢 | Orca v1.4.278；T3 performance | P0，必须 |
| 图片缩放/上传进度 | 经常 | 大图卡顿、上传失败无反馈 | Antumi image pipeline；Orca v1.4.297 | P1，高 |
| Diff 批注回灌 | 经常 | 评审意见要手工复制 | T3 diff comments；Orca note for AI | P1，高 |
| 线程生命周期 | 重度使用 | 会话列表失控 | T3 settle/snooze；Orca cleanup | P1，中 |
| 多仓库 Source Control | 部分用户 | 多仓项目割裂 | Orca v1.4.292；T3 multi-repo | P1，按用户群 |
| PR 栈/Review Guide | 部分用户 | 高级评审效率 | T3；Orca | P2，后置 |
| 浏览器扩展/历史导入 | 少数场景 | 迁移成本 | Orca v1.4.297 | P2，后置 |
| 远程/手机/多端 | 少数场景 | 离开电脑无法操作 | T3/Orca | 暂不做 |

结论：**先把前 10 项做到不需要解释，再谈多仓库、PR 栈、浏览器导入。**

## 一、当前体验为什么显得差

| 用户阶段 | 现在的感受 | 根因 |
|---|---|---|
| 打开应用/新建 | 页面和入口会变，选择分散 | 新会话、草稿、项目、Agent 选择没有统一成一个动作 |
| 选择 Agent/模型 | 原生下拉、同名模型、配置错误直出 | 启动器没有按“可用 Agent + 真实模型 + 努力级别”组织 |
| 发消息/插话 | 排队、插入、停止不是一个清晰模型 | 队列只是事后卡片，不是控制面 |
| 等待/失败 | 失败后不知道下一步 | 错误只显示原始 CLI/系统文本，恢复动作不足 |
| 看结果 | 改动、Diff、检查、截图分散 | 没有稳定的“本轮交付”汇总 |
| 回来继续 | 找不到上次上下文/草稿/队列 | 会话生命周期和恢复语义不完整 |
| 长期使用 | 侧栏/面板越来越吵，性能下降 | 缺少“安静界面”和性能预算 |

## 二、需要增加的功能（按用户价值排序）

### P0：先把日常路径做顺

#### 1. Agent 启动器 2.0

不要继续用三个原生下拉。合并为一个启动面板：

- 只列出已安装、已登录、可用的 Agent。
- Agent 左侧列表，模型、努力级别（effort）、权限在右侧同一面板。
- 模型按 Antumi 的方式显示：保留真实标签 `deepseek-flash`，下方显示描述 `Custom Opus/Sonnet model`，不把别名替换掉。
- 同一个模型菜单底部提供推理强度（低/中/高/很高/最高），随模型支持项变化。
- 搜索；Enter 选第一个；记住上次模型和推理强度；项目可覆盖默认。
- 不可用项显示原因，不静默消失。

依据：Orca v1.4.298 的 agent picker 清理、v1.4.291 的 Agent 左轨/模型行/effort；T3 的按能力禁用并解释原因。

#### 2. 新会话就在原地开始

- 新聊天 / Ctrl+N 直接进入普通空会话，不再先跳独立欢迎/草稿页。
- 项目、Agent、模型、权限都在输入框附近完成。
- 记住上次项目/Agent/模型/权限，但允许一键改。
- 空会话给出 3 条与当前项目相关的起步指令，不显示通用说明墙。

依据：T3 的 thread 默认继承上次模型/模式；Orca 的 new workspace 和 composer 一体化。

#### 3. 队列从“展示”升级为“控制面”

- 一键“全部发送”。
- 键盘“插入最早一条排队消息”。
- 编辑排队消息时保留当前草稿。
- 每条排队消息保留发送时的 Agent/模型/权限/附件。
- 失败/中断时队列暂停，可“继续发送第一条”，不静默冲刷。
- 队列发送后，spinner 显示具体在等哪个 Agent。

依据：Orca v1.4.290 的 Send all queued、v1.4.291 的 queued messages keep options；Antumi 的 send-ways matrix 和 editable queue。

#### 4. 聊天内查找与“回复这条消息”

- Cmd/Ctrl+F 搜索整段会话，包括折叠的工具和计划内容，命中后自动展开并定位。
- 对单条消息“回复”，把引用作为上下文芯片带进输入框。
- 从 Diff 行、文件路径、检查结果也能把上下文带回输入框。

依据：Orca v1.4.291 的 reply to a message；T3 的 `chat.find`、Diff 行批注 → composer chips；Antumi 的 ChatFind。

#### 5. 统一的“需要我”收件箱

把所有需要用户处理的事情放进一个入口：

- 等待回答的问题
- 待批准的命令/权限
- 失败的检查/运行
- 已结束但未读的会话
- 等待用户确认的交接

每行给出：哪个项目/会话、在等什么、等了多久、一个直接动作。点击回到原会话并定位到请求。

依据：Orca v1.4.282 的 Activity inbox、v1.4.297 的 activity bell；Antumi 的 attention model 和 request popup。

#### 6. 可行动的失败恢复

失败时不要只显示原文：

- 模型不可用 → 切换模型/更新配置。
- 未登录/额度不足 → 登录/切换账号/等待重置。
- 工作区丢失 → 重新选择目录/继续无项目/Check again。
- 网络/守护进程断开 → 重连并保留队列。
- 每个错误都提供“重试、编辑后重试、复制原始错误”。

依据：T3 的 ThreadErrorBanner 和 missing workspace recovery；Antumi 的 delivery reconciliation 和手写错误恢复；Orca 的 usage-limit/账号切换。

#### 7. 安静侧栏

- 折叠、更多、添加等项目操作 hover 才显示。
- 搜索默认收在图标后，输入时展开。
- 会话显示状态点，不堆长状态词。
- 活跃/等待/失败优先排序，最近会话置顶。
- 高级入口默认收起。

依据：Orca v1.4.296/298 的 hover 控件和 file explorer search；v1.4.295 的 tab 关闭按钮 hover；Antumi 的 urgency-first 状态。

#### 8. 统一跳转（Cmd/Ctrl+J）

- 一个入口搜索：会话、项目、文件、任务、设置、动作、消息内容。
- 结果带最近使用、筛选 chips、直接执行动作。
- 与现有 Cmd+K 命令面板合并，避免两个搜索框。

依据：Orca 的 Cmd-J unified jump palette；T3 的 command palette 跨环境搜索；Antumi 的 SearchPalette。

### P1：把评审和长期使用做顺

#### 9. 本轮交付卡

- 只显示本轮实际改过的文件（已修）。
- 显示 Diff、检查、浏览器前后截图、用量。
- 提供“打开 Diff / 运行检查 / 回灌失败检查 / 继续修复”。
- 空会话、仅聊天、仅回答问题不显示。

依据：T3 的 turn changes 明确排除 pull/merge 文件；Antumi 的 TurnChanges；Orca 的 turn diff rollup。

#### 10. Diff 评审直接回灌 Agent

- 行选择 → 批注 → 作为上下文芯片进入 composer。
- 查找 Diff、折叠未改文件、只看本轮/未提交/分支对比。
- 评论未提交前先本地保留，提交时一次发出。
- Diff 行批注的占位文案直接用“给 AI 的说明”，发回时带文件、行号、patch 上下文。

依据：T3 的 inline review comments；Orca 的 DiffCommentPopover 与 v1.4.279 的 Git review 重构。

#### 11. 文件搜索一个框

- 文件名 + 文件内容同一个搜索框。
- 搜索结果可直接打开、定位行、加入上下文。
- 文件路径 hover 菜单统一：打开、默认应用、资源管理器、复制。
- 点击文件时按类型选择正确目标（编辑器 / Markdown 预览 / 浏览器），并在 tooltip 里说明会去哪。
- 链接 hover 可预览 GitHub/网页，不离开会话。

依据：Orca 的 NativeChatFileCard、NativeChatLinkPeek、LinkActionPopover。

依据：Orca v1.4.291 的 one search box in Files；T3 的 project content search；Assay 已有 FileLink，但覆盖不全。

#### 12. 会话生命周期

- Pinned / Active / Working / Settled / Snoozed / Archived。
- 归档、删除、清理 worktree 前明确影响；5 秒 Undo。
- 自动 settle 规则；有未回答请求时不自动 settle。
- 关闭后再打开能回到上次位置。

依据：T3 的 thread lifecycle；Orca 的 Workspace Cleanup 和 undo；Antumi 的归档/清理。

#### 13. 图片与附件体验

- 大图上传前缩放，缩略图不加载原图。
- 上传进度环、失败重试、按顺序发送。
- 图片批注（编号/框选）后作为消息发送。
- 粘贴文本不被图片逻辑拦截。

依据：Antumi 的 downscale/chunk/object URL；Orca v1.4.292 的 annotate images、v1.4.297 的 background uploads。

#### 14. Provider/模型交接与回退

- 中途换模型/Provider 时做有预算的上下文交接，不清空线程。
- “从这里改写”可以只回退对话，或同时回退工作区文件。
- 失败/额度不足后可恢复，队列继续。

依据：T3 的 portable handoffs、rewind/fork；Antumi 的 handoff 工件；Orca 的自动账号切换和 resume。

#### 15. 多仓库项目与 Source Control

- 一个项目可包含多个仓库，统一 Diff/提交/PR。
- 每个仓库 worktree 独立；切分支时提示受影响工作区。
- 修复“文件页/ Git 页跳错”的所有旧入口。

依据：Orca v1.4.292 的 multi repo source control；T3 的 multi-repo projects。

### P2：在不影响主路径时再做

- 浏览器扩展/历史/Cookie 导入（Orca v1.4.297）。
- 浏览器页面/截图批注（Orca v1.4.279/292），以及 Agent 操作时的光标可见。
- 子 Agent 独立 sheet / view bar，而不是只折叠成一张卡（Orca 的 NativeChatSubagentSheet；Antumi 的 delegation group 已接近）。
- PR 队列、检查聚合、Review Guide、跨 forge（T3）。
- 多模型并行发送、子 Agent 编排（T3/Orca）。
- 命令面板增强、可重映射快捷键（T3）。

## 三、需要优先优化的现有问题

1. **Agent/模型选择仍像配置表单**：原生下拉、同名、无 effort、无搜索。
2. **新会话与草稿/空会话语义不一致**：入口必须只有一个。
3. **排队卡可操作但不可控**：缺 send all、steer oldest、保留选项、失败暂停。
4. **错误提示不够可行动**：模型/登录/工作区/网络要分别给恢复动作。
5. **改动、Diff、检查、截图分散**：本轮交付卡仍是半成品。
6. **会话查找/引用缺失**：长会话里找一句话只能滚动。
7. **侧栏信息噪音**：状态词、操作按钮、搜索占位太多。
8. **图片内存与加载**：缩略图仍可能加载原图，长会话成本高。
9. **设置面过深**：高级能力默认暴露，用户不知道从哪里开始。
10. **性能缺少预算**：隐藏会话、终端、图片、长回复都要有上限。

## Assay 已有，不要重造

- 委派卡片与连线：DelegationCards.tsx、RealDelegation.tsx
- 计划卡：PlanCard.tsx
- 提问/审批：AskFlow.tsx
- Diff/归属：DiffView.tsx、diff-attribution.css
- 文件树/文件标签：ExplorerPanel.tsx、file-tabs.ts
- 任务板/依赖：TaskBoard.tsx、TaskDependencies.tsx
- 工作流/编排：WorkflowPanel.tsx、OrchestrationBoard.tsx
- 命令面板：CommandPalette.tsx
- 终端/浏览器/PR/检查：TerminalPanel.tsx、BrowserPanel.tsx、PullRequestsPanel.tsx

问题不是“没有”，而是入口分散、状态不连续、可发现性差。优先整合这些已有能力，不要重复造组件。

## 四、明确不做的功能

- 手机 App、远程多端同步、云 VM。
- Slack/飞书/钉钉机器人、Issue 收件箱、Squad 主界面。
- 自动合并、无人值守 auto-fix 默认开启。
- 浏览器扩展/历史/Cookie 全量导入（除非基础浏览器稳定）。
- 多账号自动切换、插件市场、语音输入、宠物/弹幕。

这些会扩大维护面，但不会让“一个任务做得更顺”。

## 五、路线图

### R1：Daily Driver（2 周）

Agent 启动器、空会话入口、队列控制面、聊天查找/回复、失败恢复、需要我收件箱、安静侧栏。

验收：新项目到第一条消息 ≤ 3 次操作；任何失败 ≤ 1 次操作找到下一步；0 死按钮。

### R2：Review & Workspace（2 周）

本轮交付卡、Diff 批注回灌、文件搜索、会话生命周期、图片缩放/进度、多仓库 Source Control。

验收：一轮结束到看懂改动 ≤ 2 次点击；评审意见一次带回 Agent；空会话/无关改动不出现。

### R3：Assay 差异化（3 周）

真实证据链、委派连线、计划/请求 Dock、Provider 交接、浏览器批注。

验收：一个真实 Bug 从复现到修复到证据可回看，不依赖手工整理。

## 六、产品指标

- 首次可用时间：打开项目 → 第一条消息 ≤ 30 秒。
- 操作预算：新建 ≤ 3 次点击；发送全部排队 ≤ 1 次；查找消息 1 个快捷键。
- 恢复率：失败/重启后继续任务成功率 > 90%。
- 噪音：主界面永久可见按钮数量不增加；高级入口默认收起。
- 质量：每轮交付前 10 个 smoke 场景全过，不允许“typecheck 即完成”。

## 七、执行原则

- Orca 已经在每天修细节，我们不能靠“功能更多”追上；要靠更连续的 Assay 任务流。
- 先对齐基础操作，再做 T3 式编排和 Antumi 式可视化。
- 任何新功能先回答：它让用户少点几次、少等多久、少一次迷路？
- 共享 UI 文件不允许并行子代理同时改。
- 每个 UI 行为先读参考实现，再决定复用或创新。

## 参考实现索引

### Orca

- 队列与发送：`native-chat/queue/NativeChatQueuedMessageSendNow.tsx`、`NativeChatQueueHeader.tsx`、`use-structured-agent-session-queued-reorder.ts`
- 输入框引用 pill：`native-chat/composer/editor/NativeChatPromptEditor.tsx`、`NativeChatFileReferencePill.tsx`、`NativeChatImageReferencePill.tsx`
- 本轮 Diff 卡：`native-chat/tools/diffs/NativeChatTurnDiffRollup.tsx`、`NativeChatDiffCard.tsx`
- 文件卡片与打开去向：`native-chat/files/NativeChatFileCard.tsx`、`use-native-chat-changed-file-open.ts`
- 链接预览与路由：`native-chat/links/previews/NativeChatLinkPeek.tsx`、`link-actions/LinkActionPopover.tsx`
- Git 面板与 diff 批注：`right-sidebar/source-control/panel/SourceControl.tsx`、`diff-comments/DiffCommentPopover.tsx`
- 统一跳转：`worktree-jump/worktree-jump-palette-surface.tsx`、`cmd-j/PaletteFilterMenu.tsx`
- 新工作区与引导：`new-workspace/composer/NewWorkspaceComposerCard.tsx`、`onboarding/OnboardingFlow.tsx`
- 浏览器操作可见性：`browser-pane/agent-cursor/use-browser-agent-cursor.ts`、`annotate/browser-page-annotation-tray.tsx`
- 活动收件箱：`activity/inbox/ActivityInbox.tsx`、`attention/agent-attention-policy.ts`
- 会话连续性：`tab-bar/session-actions/CliChatResumeMenuItems.tsx`、`native-chat/subagents/NativeChatSubagentSheet.tsx`

### T3 Code

- Worktree 与线程启动：`apps/web/src/components/BranchToolbar.tsx`、`WorktreeBaseBranchPicker.tsx`、`worktreeLayoutApproval.ts`
- 线程生命周期：`apps/web/src/components/Sidebar.snooze.ts`、`state/olderSettledShelf.ts`、`settings/ArchivedThreadsPanel.tsx`
- Provider 交接/回退/分叉：`packages/client-runtime/src/handoff.ts`、`apps/server/src/orchestration-v2/ContextHandoffService.ts`、`apps/web/src/components/chat/useTimelineRewind.ts`
- 委派与多模型：`apps/server/src/mcp/toolkits/orchestrator/tools.ts`、`apps/web/src/components/chat/ChildThreadApprovals.tsx`、`useMultipleModelSend.ts`
- Composer 控制面：`apps/web/src/components/chat/useComposerSend.ts`、`QueuedRunsControl.tsx`、`queuedMessageEdit.ts`
- Diff 批注回灌：`apps/web/src/components/diffs/DiffCommentAnnotation.tsx`、`reviewCommentContext.ts`、`DiffFileTree.tsx`
- PR/Issue 工作流：`apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx`、`PullRequestComposer.tsx`、`issue/IssueThreadLinks.tsx`
- 通知与审批：`apps/web/src/components/ThreadNotificationCoordinator.tsx`、`threadNotifications.ts`
- 首次导入：`apps/web/src/components/onboarding/WelcomePage.tsx`、`apps/server/src/project/AgentSessionImporter.ts`
- 错误恢复：`apps/web/src/components/chat/ThreadErrorBanner.tsx`、`apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts`

### Antumi

- 回合折叠与改动汇总：`ConversationChat.tsx`、`chat-state.ts`、`ChatActivityStep.tsx`
- 工具/预览/图表卡片：`ChatToolCard.tsx`、`ChatPreviewCard.tsx`、`ChatDiagram.tsx`
- 委派扇出：`ChatDelegationGroup.tsx`、`ChatDelegationCard.tsx`、`delegation-timeline.ts`
- 请求 Dock：`ChatDock.tsx`、`ChatRequestCards.tsx`
- 计划卡与评审：`ChatPlan.tsx`、`PlanComments.tsx`
- 发送方式与队列：`ChatComposer.tsx`、`chat-send-ways.ts`、`chat-queue.ts`
- 交付/中断恢复：`chat-deliveries.ts`、`composer-interrupt.ts`、`ErrorToast.tsx`
- 图片管线：`ChatImages.tsx`、`attachment-images.ts`、`image-fit.ts`
- 搜索/快捷键：`SearchPalette.tsx`、`ChatFind.tsx`、`keyboard-shortcuts.ts`
- 注意力模型：`notifications.ts`、`attention.ts`、`RequestPopup.tsx`

## Orca 近期发布日志对应关系

| 版本 | 对用户的改进 |
|---|---|
| v1.4.298 | 侧栏/右栏更干净、文件搜索收进图标、Agent picker 只列可用 Agent、Enter 选第一项 |
| v1.4.297 | 后台附件上传进度/重试、自动账号切换、Activity bell、浏览器扩展/历史/Cookie 导入 |
| v1.4.296 | 侧栏控件 hover 才出现、Project Settings 总览、Pi 会话跨重启、Mac 触控板前进后退 |
| v1.4.295 | 更安静的侧栏、tab 关闭按钮 hover、Claude 用量重置、冷启动更快 |
| v1.4.292 | 多仓库 Source Control、图片批注、圆角 tab、Fork/Rewind 工作区 |
| v1.4.291 | 回复单条消息、聊天字号、Agent picker 重构、文件单一搜索框 |
| v1.4.290 | 队列 Send all、发送后 spinner 显示等待的 Agent、跨 forge PR |
| v1.4.288 | 极简 worktree 卡片、Find 搜索整段会话、Activity inbox |
| v1.4.287 | 原生聊天重开/rewind、Windows 启动性能 |
| v1.4.284 | 统一状态栏 pill、内存/存储压缩 |
| v1.4.283 | PR diff 更宽、后台任务更轻 |
| v1.4.282 | Activity inbox、草稿保留粘贴图片、/mcp 预检 |
| v1.4.280 | 问题答案回到输入框上方、浏览器 Grab 批注 |
| v1.4.279 | Git 评审侧栏更干净、Create PR 靠近分支 |
| v1.4.278 | 长回复平滑流式、子 Agent sheet、worker chip |
| v1.4.277 | 一次回答多个问题、Workspace Cleanup 分组 |
| v1.4.272 | /btw 侧聊、Waiting 原因、失败轮 Resume |
| v1.4.271 | 更安静的会话行、文件夹 @ 菜单、聊天删除/用量后继续 |
