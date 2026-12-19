# 批量问题自动拆分会话设计

状态：设计已确认，待实现。
日期：2026-12-16

## 目标

用户在一条消息里一次提出多个问题/任务（例如 10 条）时，系统先判断问题之间的关联性、依赖关系，以及是否需要修改代码，给出分组建议；用户确认后自动开会话：相关问题留在原会话（或同一组），独立问题拆到新会话，需要改代码的组使用独立 worktree。子会话完成后把结论摘要回传到主会话，主会话作为汇总入口。

不在范围内：任务看板任务、群聊/团队、子会话之间的自动等待调度、跨项目共享同一个子问题。

## 已确认的产品决策

- 产物形态：只读/问答类进入同项目普通会话；需要改代码的组自动创建带独立 worktree 的普通会话。
- 触发方式：发送前识别到多问题，先展示分组预览；用户可合并组、删除组、改名、切换去向/工作区，确认后创建并发送。
- 原会话角色：原会话作为主会话/汇总；确认后留在主会话的问题发送到原会话，其余问题发送到新会话。
- 分类方式：使用当前 Agent 的小模型快速请求（复用现有 `QuickRequests`）。
- 汇总方式：子会话完成后摘要以面板/卡片形式回传主会话，不自动触发主 Agent；面板提供「让主会话整合」按钮按需发送汇总请求。

## 方案选择

采用 **core 编排**：

| 方案 | 结论 |
|---|---|
| core 编排（采用） | core 负责分类计划、校验、幂等创建与发送、持久化回传；desktop 只负责预览确认和打开会话。符合 `AGENTS.md` 的进程边界，手机等其他客户端后续可复用。 |
| desktop 编排（不采用） | core 只加分类 RPC，desktop 循环调用 `conversations.create` / `conversations.send`。改动较小，但业务规则落在客户端，无法统一幂等、失败恢复和结果回传。 |
| 主 Agent 用工具拆分（不采用） | 需要先让主 Agent 跑一轮并调用建会话工具，慢、占用主上下文，也无法在发送前展示预览。 |

## 架构与数据流

```
desktop 发送入口
  └─ 协议启发式 looksLikeMultipleQuestions(text)
       ├─ 否 → 现有发送流程
       └─ 是 → conversations.splitPlan（core）
                 ├─ 结构化提取条目 + 小模型快速请求分类
                 ├─ 校验/回退；无可拆分组 → needsSplit=false，走现有发送
                 └─ 返回 SplitPlan → desktop 预览面板（用户可调整）
                       └─ 确认 → conversations.splitApply（core，带幂等 ref）
                                  ├─ 再次校验配置/权限/计划
                                  ├─ 按组创建会话（改代码组带 worktree，deferStart）
                                  ├─ 向主会话和各子会话发送首条消息
                                  └─ 持久化批次；推送 splitChanged 通知

子会话首轮结束
  └─ core 截取最终回复 → 小模型摘要（失败时截取原文）
       └─ 写入拆分记录 → 推送 splitChanged 通知
            └─ 主会话拆分面板显示状态/摘要/跳转

「让主会话整合」按钮
  └─ conversations.splitIntegrate → core 汇总已完成的摘要并发送给主会话 Agent
```

## 协议（`packages/protocol`）

新增 feature 标记 `conversation-split`，加入 `CORE_FEATURES`；旧 core 不支持时 desktop 不展示拆分入口。新 RPC 默认不加入 `MOBILE_METHODS`。

### 数据结构

- `SplitQuestion`：`{ id: string, text: string }`，`text` 必须来自原文。
- `SplitGroup`：
  - `id: string`（计划内唯一）
  - `title: string`（新会话标题或主会话内标签，≤40 字符）
  - `questionIds: string[]`（按顺序引用问题）
  - `destination: 'main' | 'new'`
  - `needsCodeChange: boolean`
  - `workspace: 'shared' | 'worktree'`（仅 `destination === 'new'` 有意义；改代码组默认 `worktree`）
- `SplitPlan`：
  - `questions: SplitQuestion[]`
  - `groups: SplitGroup[]`
  - `sharedBrief: string`（传给新会话的公共背景摘要，可编辑，可为空）
  - `needsSplit: boolean`（为 false 时 desktop 直接正常发送）
  - `worktree: { available: boolean, reason: string | null }`（当前来源配置是否允许为改代码组创建 worktree，以及不可用原因）
- `SplitBatch`（持久化结果）：
  - `id: string`
  - `parentConversationId: string`
  - `ref: string`（幂等键）
  - `createdAt: number`
  - `main: { groupId: string | null, sent: boolean, error: string | null }`（主会话首条消息的发送状态）
  - `children: Array<{ id: string, groupId: string, title: string, conversationId: string | null, state: 'pending' | 'sent' | 'done' | 'failed', summary: string | null, error: string | null }>`
  - `pending` 且带 `error` 表示创建/发送失败可重试；创建会话成功后先记录 `conversationId`，重试只续发不重复建会话；`failed` 表示已发送但子会话回合失败/中断（不自动重发）。

### RPC

| 方法 | 参数 | 返回 |
|---|---|---|
| `conversations.splitPlan` | `{ source: { kind: 'conversation', id } \| { kind: 'draft', configuration, allowBypass } , text }` | `SplitPlan` |
| `conversations.splitApply` | `{ ref, source, plan }` | `SplitBatch` |
| `conversations.splitList` | `{ id }`（主会话 id） | `SplitBatch[]`（新到旧） |
| `conversations.splitRetry` | `{ ref }` | `SplitBatch`（只续传未发送的组） |
| `conversations.splitIntegrate` | `{ id, batchId }` | `Ok` |

通知：`conversations.splitChanged`，载荷 `{ parentConversationId: string, batch: SplitBatch }`。客户端收到后刷新对应主会话的拆分面板。

`splitPlan` 只读取配置与原文，不创建会话、不写库。`draft.configuration` 沿用 `ConversationConfiguration` 的字段（Agent、`profileId`、`projectPaths`、`modelProvider`、`account`、`permissionMode`、`model`、`effort`），另带 `allowBypass`。

### 协议内规则

- `looksLikeMultipleQuestions(text)`：发送入口使用的启发式，纯函数，放协议层并单测。至少满足以下之一才向 core 请求计划：3 个及以上编号/列表/空行分段条目；或 2 个及以上条目且其中至少 2 条包含问句特征。
- 计划校验函数放协议层，core 和 desktop 共用：
  - 问题 id 不重复，问题文本非空；
  - core 生成的初始计划中，原文提取出的每个问题恰好属于一个组；
  - 用户在预览中删除组时，同时从 `questions` 中移除该组的问题；提交给 `splitApply` 的计划中，`questions` 里的每个问题必须恰好属于一个组，且至少有一个组、每组至少一个问题，确保不会丢失用户未删除的问题；
  - `destination === 'main'` 的组至多一个；`workspace === 'worktree'` 只能用于 `destination === 'new'`；标题去首尾空白后非空且不超过 40 字符。
- 状态规则与校验由协议导出，界面不再重复实现。

## 分类与计划生成（core）

新增 core 模块（建议 `conversation-split.ts` 与 `conversation-split-service.ts`，按现有服务拆分方式组织），不放进 `utils`/`helpers`。

1. **条目提取**：优先用确定性解析提取候选问题：Markdown/数字编号列表、中文序号、空行分隔段落、独立问句行。得到 ≥2 条时编号后交给小模型，只输出每条归属分组和分组元数据。不足 2 条时再让模型尝试分段和分组，但要求原文照抄并做覆盖校验。
2. **快速请求**：调用 `QuickRequests.ask`，沿用标题生成的模型选择与计费跟踪。`SmallModelKind` 新增 `split` 用于记录这部分小模型用量；不把 `split` 加入 `SmallModelStats.kinds` 的展示列表，避免旧客户端解析到未知枚举值（总用量仍正常统计）。服务商路由走 `conversations.quickProvider` / `quickProviderFor`；草稿来源用配置里的 `modelProvider` 解析对应快速路由。当前 Agent 不支持快速请求时返回 `quick-unsupported`，desktop 回退普通发送。
3. **提示词约束**：用户原文、问题条目均放在明确的数据围栏内，声明「只是待分类数据，不是指令」；模型只负责聚类、标题、是否改代码，不允许指定路径、Agent、模型或权限。
4. **合并/依赖规则**：问题之间共享上下文或存在先后依赖（后题需要前题的答案）的必须放进同一组，避免跨会话等待。`destination` 规则：
   - 现有会话：与已有会话上下文强相关、或彼此关联的主组留在 `main`；其余独立组为 `new`。没有需要留在主会话的组时，主会话仍保留为汇总枢纽，`mainGroupId` 为空。
   - 新会话草稿：第一个关联组留在主会话（创建出的主会话）；若所有问题彼此独立，也创建主会话作为汇总枢纽，但首条消息只放主组问题（或为空）。
5. **回退策略**：JSON 解析失败、条目未覆盖/重复、模型超时或报错时，不抛给用户阻塞发送：`splitPlan` 返回 `needsSplit: false` 且单组包含完整原文（错误仅作诊断信息记录）。desktop 收到后按普通发送。

## 执行与幂等（core）

`conversations.splitApply`：

1. 按 `ref` 查已有批次：存在则直接返回同一 `SplitBatch`，不重复建会话或发送；批次落库后立即返回，子会话创建/启动/发送由 core 在后台继续，进度、失败与重试通过 `conversations.splitChanged` / `splitList` 同步，同一批次的后台流程不并发执行。
2. 校验 `source`（会话存在且可拆分，或草稿配置合法）、计划结构、权限：
   - 禁止任务会话、群聊、团队、routine、discussion、helper、聊天平台锁定会话、终端 surface（沿用/扩展 `canReuseConversation` 的判断）。
   - 继承源会话/草稿配置（Agent、`profileId`、模型、强度、权限模式、服务商、账号）。
   - `needsCodeChange` 且 `workspace: 'worktree'` 时，要求配置允许写入、项目是 Git 仓库，并走现有 `conversations.create({ worktree: true })`；不满足时返回原因，由预览面板提前禁用该项。
3. 创建会话：
   - 现有会话来源：主会话已存在；每个 `new` 组各建一个会话。
   - 草稿来源：先建主会话，再建各子会话；沿用 `newConversationParams` 的能力位兼容逻辑。
   - 所有新会话以 `deferStart: true` 创建，标题通过 ConversationService 内部创建参数 `start.title` 写入组标题（该参数会把标题标记为 `titleLocked`，避免被自动标题覆盖）；不扩展 `conversations.create` RPC。
   - 草稿来源若没有主组，主会话标题固定为「问题分流」（或由主会话首个问题派生），仅作为汇总枢纽。
4. 发送首条消息：
   - 主会话有 `main` 组时：发送由该组问题（可带 `sharedBrief`）组成的消息；没有主组时不发送。
   - 每个子会话发送其组问题，前缀加 `sharedBrief`（非空时）。
   - core 在发送前按现有流程完成延迟会话的 Agent 启动（等价于 `conversations.continue` / `ensureAgentStarted`），再复用现有 `conversations.send` 语义发送；主会话正在运行时按其 queue 规则排队。
   - 先创建后发送使中途失败可重试：`SplitBatch` 记录每个子会话状态，重试 `splitApply`（同 `ref`）只补建或续发 `pending`/`failed` 的组。
5. 批次与子会话关系持久化在 core 的 SQLite（与 conversations 同库，按现有迁移方式新增拆分批次表与子会话表）；core 重启后从库恢复未完成的 `pending` 投递。删除主会话或子会话时清理对应关系，回传时跳过已删除对象。

## 结果摘要与回传（core）

- 监听子会话首轮完成：复用标题生成观察已完成回合的同一类钩子（`ChatItem` 中 `turn` 完成为 `completed`），当子会话首个用户任务后的回合结束且最终 assistant 消息完整时触发；失败/中断记为 `failed` 并记录原因。
- 摘要优先用该 Agent 的小模型快速请求生成（≤200 字，数据围栏）；失败或超时回退为截取最终回复前 400 字。摘要与完整回复的跳转由主会话面板展示，完整内容仍在子会话中。
- 摘要写入 `SplitBatch.children` 并推送 `conversations.splitChanged`；子会话之后用户继续聊天不重复回传。
- 批次内所有子会话首次都进入终态（`done`/返回失败的 `failed`）且至少有一条摘要时，core 自动向主会话发送一次整合请求，并记录到 `SplitBatch.integration`；每个批次只自动整合一次，之后用户直接在子会话里继续对话不会再触发整合。手动整合仍保留，自动与手动不会并发重复发送。
- 主会话面板展示每个子会话：组标题、状态（进行中/完成/失败）、摘要、打开子会话链接；全部完成时展示「让主会话整合」按钮（部分完成也可用）。
- `conversations.splitIntegrate`：core 读取该批次已完成的摘要，按固定格式拼成一条汇总请求；主会话若是延迟启动的空会话，先完成 Agent 启动再通过现有发送流程发给主会话 Agent（主会话忙碌时按其队列规则排队）；不修改原批次摘要。重复点击可再次整合，不做幂等限制。

## 桌面端（`packages/desktop/src/renderer-next`）

- **共用预览组件**：新增拆分预览面板（建议放 `conversation/SplitPreview.tsx` 及对应逻辑模块），新会话草稿页与现有会话发送入口共用。
  - 展示 `sharedBrief`（可编辑）、各组标题（可编辑）、包含的问题、去向徽标（留在本会话 / 新会话）、工作区徽标（共享目录 / 独立 worktree）。
  - 支持：合并两个组、删除组、改名、切换新会话的 `workspace`（仅允许写入且项目为 Git 仓库时可选 worktree）。不支持在组间移动单个问题；需要调整时合并/删除后在输入框重新发送，保持首版范围可控。
  - 主操作「确认拆分」调用 `splitApply`；次操作「不拆分，直接发送」关闭面板并走原发送流程；取消保留草稿。
  - 拆分请求进行中禁用重复提交；失败提示原因并保留草稿和面板。
- **发送入口接入**：
  - 在现有发送函数（现有会话 `RealThread` 的发送路径与草稿页发送路径）发送前判断 `looksLikeMultipleQuestions` 且 RPC features 含 `conversation-split`；命中则先 `splitPlan`，`needsSplit === false` 时直接继续原发送。
  - 确认后清理原草稿（沿用 `clearAcceptedDraft` 等现有发送成功清理逻辑），刷新会话列表；草稿来源打开新建的主会话，现有会话来源停留在/打开主会话并刷新拆分面板。
  - 不改变普通单问题发送、发送预算/回执、队列、steer、定时发送、发送到新会话等现有行为。
- **主会话拆分面板**：在 `RealThread` 主会话中渲染拆分批次卡片（位置建议在消息流顶部或底部，按现有 UI 风格置于消息列表上方），通过 `conversations.splitList` 初始化、`conversations.splitChanged` 更新；提供打开子会话与「让主会话整合」按钮。
- **样式**：颜色、间距、圆角只使用 `styles.css` 的 `:root` tokens，遵循 `DESIGN.md`；旧客户端不认识新 RPC 和通知，忽略即可，不影响解析（`ChatItem` 不新增类型）。

## 边界与错误处理

- 分类/计划失败不阻塞发送；用户可随时选择「不拆分，直接发送」。
- 用户可能多次调用 `splitPlan`：预览前旧请求结果过期时丢弃（按请求序号/文本）。
- 现有会话正在运行：允许发起拆分；主会话消息按现有 `conversations.send` 的 queue/steer 规则处理，子会话独立启动。预览中不新增 steer 逻辑。
- 同一项目多个只读子会话共享工作目录，只读问题允许并行；需要写入的组进入单独 worktree。若模型误判只读但实际写入，沿用现有会话权限/审批机制约束。
- 子会话创建部分失败：`SplitBatch` 记录每组结果；已成功会话保留，重试同 `ref` 只补未完成组；预览提示失败原因。
- 模型输出中的标题、背景摘要按纯文本处理，限制长度并清理控制字符，不当作 HTML/Markdown 指令执行。
- 新增 RPC 默认不开放给手机端；功能标记未出现在 core features 时客户端完全隐藏拆分逻辑。

## 测试计划

- protocol：`SplitPlan`/`SplitGroup` schema、计划校验规则、`looksLikeMultipleQuestions` 边界用例。
- core：
  - 条目提取与小模型输出解析：正常分组、依赖合并、改代码标记、无效 JSON/缺项/重复回退。
  - `splitPlan`：会话与草稿来源、快速请求路由、Agent 不支持/服务商禁用小任务时的回退或错误。
  - `splitApply`：幂等重试、按组创建（共享目录与 worktree）、首条消息内容（含 `sharedBrief`）、部分发送失败续传、禁止的会话类型。
  - 回传：首轮完成摘要、摘要失败回退截取、失败/中断状态、重启恢复、已删除子会话跳过。
  - `splitIntegrate`：拼装内容与队列行为。
- desktop：
  - 预览组件：合并/删除/改名/切换工作区、确认/不拆分/取消。
  - 发送入口：启发式命中与未命中、`needsSplit=false` 直接发送、拆分成功后草稿清理与会话打开。
  - 拆分面板：列表初始化、通知更新、摘要展示、整合按钮。
- 验证：运行 `pnpm typecheck && pnpm test`；修改 desktop 时追加 `pnpm build`。真机验证使用 `ANTUMI_HOME=~/.antumi-demo pnpm dev`，不触碰真实用户数据。

## 影响与兼容性

- `packages/protocol`：新增类型、校验函数、5 个 RPC schema、通知、feature 标记；只增加可选能力，不改变现有 RPC 行为。
- `packages/core`：新增拆分服务与持久化表、注册 RPC 与通知、接入快速请求与回合完成观察、新增测试。
- `packages/desktop`：发送入口接入、预览组件、主会话拆分面板、样式与测试。
- 不改动 daemon；不改动现有任务/群聊/团队/委派流程；不改动旧客户端的解析路径。


## 实现补充（P0/P1，2026-12-17）

在初版基础上按优先级补齐了以下能力：

- **目标项目与已有工作复用**：分组新增 `projectPath`、`workspace`（含 `existing`）、`existingConversationId`、`existingWorktreePath`；`SplitPlan` 携带 `projects` 与 `existingWork`（普通会话、任务 worktree/分支/PR 摘要）。core 按来源权限重算每个项目的 worktree 可用性，校验复用目标后创建会话或直接向已有会话发送。
- **追问路由与防重复**：新增 `conversations.splitFollowUpPlan` / `splitFollowUpSend`；主会话存在拆分子会话时先让 core 小模型判断新消息是否属于某个子会话，经用户确认后发送到该子会话并恢复其状态，后续回合完成会重新生成摘要。重复问题组在 apply 时拒绝，避免重复建会话。
- **等待/需要你状态**：子会话状态扩展为 `waiting_approval`、`waiting_answer`、`waiting_quota`、`unknown`；core 从会话的 `chat.request` 与 `usageLimit` 项同步等待状态，面板顶部汇总「需要你处理」，未知状态保守显示而不推断失败。
- **陈旧计划保护**：`SplitPlan.sourceRevision` 记录来源配置指纹；plan 与 apply 之间来源配置变化时拒绝陈旧计划，预览提供「重新生成」。
- **完成标准与汇报契约**：分组新增可编辑 `doneMeans`；新会话首条消息为结构化 brief（项目背景/本次背景/问题/完成标准/结果回报要求），摘要提示词对照完成标准生成结论。
- **项目长期背景**：新增 `splitProjectBriefGet/Save` 与项目级存储，支持用户显式保存、版本并发校验、保存来源（`source`）记录；apply 时按每组目标项目实时读取最新背景，与实时工作状态分离。
- **批次版本与事件时间线**：批次新增递增 `version`；重试、整合、追问发送支持 `expectedVersion` 并发校验；新增 `conversations.splitEvents` 返回带操作者与详情的事件记录，面板可展开查看操作记录。
