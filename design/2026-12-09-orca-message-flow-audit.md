# Orca 消息处理逻辑审计与 Assay 对照

参考源码：`E:\代码\Orca\orca-1.4.259`

## 结论先说

Orca 能“运行命令时插入消息立刻生效”，不是因为默认就 steer，而是它有一条完整的 follow-up 链路：

1. 设置决定主发送是 **Queue** 还是 **Steer**。
2. 主发送按钮永远只执行当前默认行为。
3. Cmd/Ctrl+Enter 执行相反行为。
4. 支持 steer 的 Agent，消息直接进入运行中的 turn。
5. 不支持 steer 的 Agent，卡片提供 Interrupt & send。
6. 传入主回合的消息走 `queuedMessageSend`，不是重新起一轮。

Orca 的默认设置实际是 **Queue follow-ups = 开**。你看到“立刻执行”，说明当前走的是以下任一 Steer 路径：

- 关闭了 Queue follow-ups
- 按了 Cmd/Ctrl+Enter
- 在排队卡上点了 Steer
- 当前主机/Agent 走 legacy send，不排队

## 完整链路与源码

### 1. Follow-up 设置

- `src/shared/native-chat/input/composer/native-chat-follow-up-behavior.ts`
  - `nativeChatQueueFollowUps()` 默认 true，只有显式 false 才关闭。
  - `nativeChatSendFollowUp()` 返回当前默认行为，以及“相反行为是否真的不同”。
- `src/renderer/src/components/settings/chat/ChatBehaviorSetting.tsx`
  - 设置项「Queue follow-ups」：工作时消息先排队，关闭后直接插入运行回合。
- `src/renderer/src/components/settings/chat/chat-behavior-search.ts`
  - 设置描述：关闭后消息进入 running turn；Cmd/Ctrl+Enter 单条反向；空输入时该快捷键插入队首卡。

### 2. Composer 主按钮状态

- `src/renderer/src/components/native-chat/composer/submit/native-chat-composer-send-state.ts`
  - `stops = isWorking && !hasDraft`：空闲或有草稿时是 Send，只有空输入且工作中才是 Stop。
  - `hasDraft` 包含文字和图片。
  - `alternateSend`：当前默认行为与相反行为不同才展示。
  - `chordSteersHead`：空输入按 Cmd/Ctrl+Enter 把队首卡插入运行回合。
  - `steerInterrupts`：当前 Agent 的 steer 会先中断，文案变成 Interrupt & send。

- `src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx`
  - 主按钮：`stops` 时 Stop，否则 Send。
  - 主按钮只执行默认行为，不自己判断 Queue/Steer。

### 3. 发送选项悬浮卡

- `src/renderer/src/components/native-chat/composer/controls/NativeChatSendModeCard.tsx`
  - 工作中且有草稿：
    - 显示当前默认行为 + Enter
    - 显示相反行为 + Cmd/Ctrl+Enter
    - 始终提供 Stop
  - 默认行为 `queue` 时，相反行为显示「Steer into this turn」。
  - 默认行为 `steer` 时，相反行为显示「Queue after this turn」。

### 4. 键盘

- `src/renderer/src/components/native-chat/composer/editor/use-native-chat-composer-keydown.ts`
  - Enter：默认行为。
  - Cmd/Ctrl+Enter：相反行为（有草稿时）。
  - Cmd/Ctrl+Shift+Enter：把队首排队消息插入运行回合，不改当前草稿。
  - 空输入 + Cmd/Ctrl+Enter：在允许时插入队首卡。
  - Esc：停止当前回合（菜单打开时先关菜单）。
  - IME 组合输入时 Enter 不提交。

### 5. 发送准入：Queue 还是 Steer

- `src/renderer/src/components/native-chat/queue/structured-agent-session-queue-request.ts`
  - `structuredAgentSessionSendQueues()` 综合：设置、alternate、是否 working、是否 stopping、Host capability、prompt 状态。
  - 返回 true 时发送请求带 `delivery: 'queue-if-active'`，由 host 决定是否挂起为卡。
  - 返回 false 时消息直接进入运行中的回合。

- `src/renderer/src/components/native-chat/composer/submit/native-chat-structured-composer-dispatch.ts`
  - 组装消息 → 调 `transport.send`。
  - `alternate` 原样传给 host。
  - 命令不等同普通消息，命令不会 steer。

- `src/renderer/src/components/native-chat/session/structured/delivery/structured-agent-session-send-slot.ts`
  - `alternate?: true`：这次发送执行与设置相反的行为。
  - `delivery: 'queue-if-active'`：host 在 Agent 忙时挂起。
  - 只允许一个未完成的发送槽，防重复提交。

### 6. 排队卡自身的动作

- `src/shared/agent-session/view/queued-message-send-now-action.ts`
  - 不工作时：Send。
  - `steerInterrupts`：Interrupt & send。
  - 可 steer：Steer。
  - 命令、Paused、Returned 卡：不 steer。

- `src/shared/agent-session/view/structured-agent-session-queued-cards.ts`
  - `queuedMessageCardSteers()`：Paused/Returned/Command 不 steer。
  - `headSteerableQueuedMessageCard()`：只有队首可被快捷键插入。

- `src/renderer/src/components/native-chat/queue/use-structured-agent-session-queued-messages.ts`
  - `steer(messageId)` 调 `agentSession.queuedMessageSend`，不是再发一次普通消息。
  - 每个动作有 in-flight guard，防连点。
  - 队列暂停时仍可 Steer；Send 才覆盖 hold。
  - 支持 send all、clear all、resume、delete、编辑、拖拽排序。

- `src/renderer/src/components/native-chat/queue/NativeChatQueueHeader.tsx`
  - Send all、Clear all、Resume、Paused 状态、队首数量。
  - 队列暂停时 Send all 与 Resume/Clear 的禁用关系。

- `src/renderer/src/components/native-chat/queue/NativeChatQueuedMessageSendNow.tsx`
  - 三种按钮：Steer、Interrupt & send、Send。
  - 文案与图标由 `queuedMessageCardSendNowAction` 决定。

### 7. Agent 能力

- `use-structured-agent-session.ts`
  - `steerInterrupts: sessionSupport.steerInterrupts`
  - `sendFollowUp: nativeChatSendFollowUp(...)`
  - `sendsQueue: structuredAgentSessionSendQueues(queue)`
- Host capability 决定是否支持 queue，以及 steer 是否会中断当前回合。

## Assay 对照

### 修改前

- 主发送按钮固定 `queue: true`。
- 只有 hover 的小按钮 `插入当前轮` 会传 `steer: true`。
- 没有 Cmd/Ctrl+Enter 反向行为。
- 没有 Queue/Steer 默认设置。
- 没有 Interrupt & send。
- 队列有编辑/删除/立即发送/全部发送/插入最早一条，但没有 Pause/Resume/Clear all/拖拽排序/队首快捷键。
- `steerable` 曾只看 `busy`，命令运行但无流式文本时会被误禁用；已修成 `running && state.steerable`。

### 现在

- 工作中直接发送默认先尝试 Steer（`followUpBehavior` 默认 `steer`）。
- Cmd/Ctrl+Enter 执行相反行为。
- Hover 发送选项同时提供「排队发送」「插入当前轮」，并显示当前默认。
- 可在发送选项里切换默认行为（写入 `assay.followUpBehavior`）。
- core 支持 `conversations.send { steer: true }`。
- 实测：命令运行中插入消息后，`msgs` 从 1 变 2，`queue` 保持 0，消息进入当前回合。

### 仍未对齐

- Assay 没有 `steerInterrupts`，因此没有 Orca 的「Interrupt & send」；Agent 不支持 steer 时只能排队。
- Assay 队列没有 Pause/Resume/Clear all/拖拽排序。
- Assay 没有 Cmd/Ctrl+Shift+Enter 插入队首。
- Assay 的默认行为是 Steer，而 Orca 默认是 Queue；这是为匹配你当前感受到的行为，设置里仍应明确说明。
- 没有把 Follow-up 行为放进正式设置页，只在发送悬浮卡里切换。

## Assay 对应源码

- `conversation/RealThread.tsx`：`take()`、Enter/Cmd+Enter、发送选项、队列卡、`steerable`
- `conversation/follow-up-preference.ts`：默认 Queue/Steer
- `conversation/ConversationChanges.tsx`：交付卡
- `core/core.ts`：`conversations.create/send` 透传 effort/model
- `core/src/rpc-handlers.ts`：`conversations.send` 的 `steer/queue`
- `packages/protocol/src/rpc.ts`：发送参数契约
