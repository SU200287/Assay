# 源码级功能与体验审计（2026-12-09）

审计范围：Orca 1.4.259、T3 Code、Antumi 的源码调用链，与 Assay `renderer-next` + `core` 当前实现逐域对照。结论均带源码位置；这是审计，不是功能清单。

## 结论

Assay 有一部分核心能力已经超过 Antumi（检查 stale、内容搜索、PR 自动化、归属），但**默认新壳 `renderer-next` 丢失了旧壳已经做过的能力**，同时基础状态机不完整。

最严重的不是视觉，而是：

1. 任务会话的 Git 操作被 core 拒绝，属于功能性死路。
2. 本轮交付卡对任务使用错误仓库路径，点击 Diff 可能什么都打不开。
3. 发送没有幂等 ref，超时/断线可能重复发送。
4. 队列编辑会先取消再塞回输入框，竞态下可能重复发送。
5. 草稿只保存文本，切会话/重启丢图片、引用、mention。
6. 已归档会话依赖本地索引的假设是错的，可能漂移或重新出现。
7. 请求（审批/问题）在消息流里，输入框仍可编辑；问题键盘不可达。
8. 原生子 Agent 只画了扇出，没有结果、子会话、取消/继续。
9. 默认壳把旧壳的 split diff、diff find、commit diff、文件查找、快捷键重映射、LRU 图片缓存丢了。
10. 窄窗口没有侧栏入口；图片缓存无上限；长会话无虚拟化。

## 一、确认的功能性 Bug（优先修）

| # | 严重度 | 问题 | Assay 位置 | 参考逻辑 |
|---|---|---|---|---|
| 1 | 致命 | 任务会话的 stage/commit/push/branch 全部用 `kind:'conversation'`；core 明确拒绝 task conversation | `dock/RealDock.tsx` Git 动作；core `git-service.ts:41-43`、`protocol/conversation.ts:275-279` | Orca/T3 按 task/worktree 目标路由 |
| 2 | 高 | 本轮交付卡把所有文件标成 `conversation.workspacePath`；任务 Diff 需要 `repo.path`，点击可能失败 | `conversation/ConversationChanges.tsx`；`task-service.ts:325-329` | `ReviewGuide` 已正确使用 `folder.path` |
| 3 | 高 | 发送没有 `ref` / `deliveryAttempt`；断线重试可能重复执行 | `RealThread.tsx` send；core 支持 `watchChat` deliveryStatus | Orca send slot / Antumi delivery receipts |
| 4 | 高 | 队列编辑未传 `requireQueued`；竞态下已发出的卡被取消后重新塞回，可能重复 | `RealThread.tsx` queue edit | Orca edit lease；Antumi edit receipt |
| 5 | 高 | 草稿只存纯文本；图片/引用/mention/队列编辑丢失 | `conversation/composer-draft.ts` | Antumi composer-drafts；T3 composerDraftStore |
| 6 | 高 | 已归档依赖本地索引，但 core 的 list 仍含 archived；索引会漂移 | `core/core.ts` archived index | T3/Orca 用权威 server state |
| 7 | 高 | 未读只在内存，重启后“已完成未读”消失 | `core/core.ts` unread | T3/Orca 持久 read marks |
| 8 | 高 | 请求卡在消息流内，composer 仍可用；问题卡没有 focus/文档级键盘 | `RealThread.tsx` approval/question | Antumi Request Dock；Orca question keys |
| 9 | 高 | 原生子 Agent 扇出只显示状态+耗时；无结果/子会话/取消/继续；单子 Agent 混合组退化为普通工具 | `SubagentFanout.tsx`、`RealThread.tsx` | Antumi ChatSubagents；Orca subagent sheet |
| 10 | 高 | Agent 启动器仍可能列未安装 Agent；已写好的 AgentPicker 未被引用；新聊天硬编码 Claude；设置里的默认权限未读取；provider 切换代码未渲染 | `App.tsx`、`RealThread.tsx`、`start-new-chat.ts`、`ui/AgentPicker.tsx` | Orca/T3/Antumi 的 readiness/defaults |
| 11 | 高 | 窄窗 ≤820px 侧栏完全 display:none，没有 trigger | `ui/shell.css` | T3 mobile sidebar；Antumi nav |
| 12 | 高 | 图片 base64 Map 永不释放 | `ui/AttachmentImage.tsx` | Antumi LRU object URL |
| 13 | 中 | 默认壳没有虚拟化/懒加载；基准 2.15s first paint、21,774 DOM、72MB | `renderer-next/.perf-bench/result-after.json` | T3/Orca virtualized transcript/lazy panels |
| 14 | 中 | split diff、diff find、commit diff、文件内查找都只在旧壳有，默认新壳缺失 | `dock/DiffView.tsx`、`ExplorerPanel.tsx` | Orca Monaco/T3 DiffPanel/旧壳 |
| 15 | 中 | 检查只能随“提交验收”运行，没有独立 run/rerun；PR 无 rerun/guide | `dock/RealDock.tsx`、`PullRequestsPanel.tsx` | Orca/T3 check rerun、T3 review guide |
| 16 | 中 | 文件链接不识别 `path:line:col`；内容搜索不定位行 | `ui/FileLink.tsx`、`ExplorerPanel.tsx` | Orca/T3 line routing |
| 17 | 中 | 本轮交付只覆盖最新 turn；文件来自工具 diffs，不是 VCS/checkpoint 证据 | `turn-delivery.ts`、`ConversationChanges.tsx` | T3 checkpoint diff；Orca turn diff |
| 18 | 中 | 队列没有 pause/resume/clear/reorder/head shortcut/发送时选项；send-all 使用陈旧快照 | `RealThread.tsx` | Orca queue controller |

## 二、三套产品的成熟逻辑（之前漏掉的）

### Orca

- Follow-up 默认 Queue；设置关闭才 Steer；Cmd/Ctrl+Enter 反向；Cmd/Ctrl+Shift+Enter 队首插入。
- 发送有真正的 send slot：ref、sending/issued、recorded/unconfirmed/returned、30s 预算。
- 队列 Pause/Resume/Clear all/Send all/Reorder/Edit lease/Interrupt & send。
- Agent 启动器按 readiness 分类，不可用有原因；模型/effort/permission 同面板。
- Cmd-J 统一跳转；keybinding remap；in-chat find 搜 journal/host index。
- 检查带 revision 快照，工作区移动标 out-of-date；PR rerun/fix with AI。
- Activity Inbox、attention policy、未读/静音/系统通知。
- 窄窗 rail/sidebar 模式；图片/终端/面板懒加载。

### T3 Code

- 完整线程生命周期：Pinned/Working/Settled/Snoozed/Archived，自动 settle，5 秒 Undo，离线 triage outbox。
- Provider handoff：restart_and_resume / create_with_handoff / apply_on_next_turn / reject。
- Turn diff 来自 git checkpoint，支持多仓库；PR Review Guide。
- Diff split/unified、review comment 作为 composer context；PR watch/rerun。
- Keybindings 可重映射；command palette 跨环境；missing-workspace recovery 三动作。
- 草稿含附件；关闭视图恢复；持久 read marks。

### Antumi

- 发送方式矩阵；delivery receipts（sending/sent/failed/uncertain）；中断恢复。
- 请求 Dock：多请求 tabs、键盘、notes、回执。
- Plan 卡版本、评论、执行模式；delegation 卡有结果/取消/继续。
- 草稿含 text/mentions/images/quotes/queue edits；档案/auto-archive。
- 图片 LRU object URL；任务板/worktree 清理。

## 三、用户体验感知问题

| 感知 | 问题 |
|---|---|
| 控制感 | 用户不知道消息为何排队；默认/反向/中断行为不完整 |
| 连续性 | 草稿、未读、归档、关闭视图、发送中状态在重启后丢失 |
| 信任 | 任务 Git 死路、错误仓库点击、过期检查、假 drag handle |
| 可发现性 | 请求在消息流、AgentPicker 未挂载、快捷键不可改、窄窗无侧栏 |
| 平静度 | 长会话无虚拟化、原图常驻、工具列表噪音 |
| 恢复 | 缺少 missing workspace、发送 uncertain、队列 held resume |
| 一致性 | 新壳丢了旧壳成熟的 diff/find/keybinding/image cache |

## 四、优化顺序

### Phase 0：止血（1–2 天）

1. 修任务 Git 目标和任务 Diff 仓库路径。
2. 发送加 ref/deliveryAttempt，消费 deliveryStatus。
3. 队列编辑加 `requireQueued`，防重复。
4. 归档改用 core 权威状态；未读持久化。
5. 草稿保存完整状态。
6. 窄窗侧栏入口。
7. 图片缓存 LRU/object URL。

### Phase 1：消息与请求状态机（3–5 天）

1. 完整 Queue/Steer/Interrupt/Pause/Resume/Clear/Reorder/Head shortcut。
2. 队列消息保留 Agent/模型/权限/附件。
3. Request Dock + 键盘 + 回执。
4. AgentPicker 挂载；readiness/default permission/provider/account。

### Phase 2：评审与证据（3–5 天）

1. Turn diff 改 checkpoint/VCS 证据；每 turn 内联 rollup。
2. split/unified、diff find、commit/branch diff、行号定位。
3. Diff 批注持久化/锚定/chips。
4. 独立 run/rerun check；PR rerun/guide。

### Phase 3：生命周期与工作区（5 天）

1. Settle/Snooze/Archive/Undo/auto-settle。
2. 关闭视图恢复；多仓库；worktree 分组/清理。
3. Missing workspace 三动作恢复。
4. Activity/inbox 持久化与系统通知。

### Phase 4：UX 基础与性能（3–5 天）

1. Cmd-J 统一跳转、keybinding remap、settings row search、onboarding/import。
2. 长会话虚拟化；Dock 面板懒加载；图片内存预算。
3. 浅/深/窄/900/a11y 全组件矩阵。

### Phase 5：差异化（P2）

- 子 Agent 详情/取消/继续/回传。
- 委派真实 profile/子会话。
- 真实验证证据链。
- T3 式工作流接入真实会话。

## 五、质量门槛

- 每条结论必须有源码路径和运行证据。
- 每个交互必须有正常/失败/空态/disabled/键盘/恢复。
- 任务、检查、等待、422、队列、断线必须有可重复测试数据。
- 不能再用“类型通过”代替完成。
- 新壳未对齐旧壳能力前，不允许删除旧壳能力或宣称超越。

## 六、Assay 已做对的部分

- core 的检查 stale、内容搜索、PR 自动化、归属、队列持久化在 Antumi 之上。
- 模型/effort、文件搜索、Diff 批注、needs 分类、交付卡已有基础。
- 但默认壳没有把这些能力完整暴露，也没有把旧壳成熟能力搬过来。
