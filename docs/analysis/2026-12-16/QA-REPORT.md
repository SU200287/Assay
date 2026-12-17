# QA 报告（第一轮：会话与输入主循环）

以下记录为修复前基线。实施后的浏览器实测、回归失败及未验证场景见 [交付记录](./DELIVERY.md)；Codex 修复后的独立代码复核与残留问题见 [二轮复审](./REVIEW-AFTER-FIX.md)。

> 日期：2026-12-16 · 被测：`E:\代码\Orca\Workbench`（分支 `p1-4-shell-cutover`，HEAD `67753fb`，含 146 处未提交改动）
> 环境：Windows，Node 22.16，pnpm 12.29，Electron 44.4.3；本机装有 `claude`、`codex` CLI；开发实例运行在 `http://localhost:5173`（CDP 9222）。
> 方法：静态走查 + 仓库既有单元/集成测试 + 运行中界面只读 DOM 核对。为不干扰正在进行的真实会话，基线阶段未在运行中的用户数据上执行点击操作。本轮另用隔离浏览器上下文模拟 core，验证真实聊天组件的停止反馈和等待发送流程；所有结论按「已确认（代码 + 测试）」「代码推断（待运行复测）」标注。



## 0. 基线结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 新壳类型检查 | `pnpm --filter @antumi/desktop run typecheck:next` | 通过 |
| core 类型检查 | `pnpm --filter @antumi/core run typecheck` | 通过 |
| 新壳测试 | `pnpm exec vitest run packages/desktop/src/renderer-next/src --maxWorkers=2` | 98 个文件，688 项全部通过（66.55s） |
| 停止相关测试子集 | `pnpm exec vitest run packages/core/src/conversation-service.test.ts packages/core/src/turn-stop.test.ts packages/desktop/src/renderer-next/src/core/core.test.ts -t "stop\|interrupt\|cancel\|settle" --maxWorkers=2` | 3 个文件，41 项通过、196 项被过滤（36.43s）；其中「shares an ACP stop sequence (stop first, timeout)」实测 7.47s（含测试自身的真实开销） |
| core + daemon + protocol 全量 | `pnpm exec vitest run packages/core/src packages/daemon/src packages/protocol/src --maxWorkers=2` | 运行约 25 分钟未结束，本轮中止；列为待办的 long-run 基线。CI 注释也写明全量 700+ 文件需数十分钟，当前 PR 门禁只跑 6 个文件（见 QA 报告文末） |

结论：**本节列出的基线测试子集通过，但并不能证明主循环体验正确**——它们覆盖了状态机语义，没有覆盖「用户点击到界面响应」的时间与持续反馈。下面 6 条均已定位到具体代码；其中 QA-001 有既有测试印证。

## 1. 缺陷汇总

| 编号 | 级别 | 标题 | 证据强度 |
|---|---|---|---|
| QA-001 | P1 | AI 思考中点击停止要等数秒：停止请求与界面状态脱节，适配器取消宽限阻塞 RPC | 已确认（代码 + 既有测试） |
| QA-002 | P1 | 「中断并发送」/队列立即发送可能空等最多 20 秒，且超时后下一条发送会失败 | 代码推断（逻辑完整，待真实 Agent 复测） |
| QA-003 | P2 | 停止主回合前串行取消所有委派；子调用慢或报错时，主回合停止被拖延或直接失败 | 代码推断 |
| QA-004 | P3 | `/plan` 结束后恢复权限模式的轮询没有退出上限，回合卡死时每秒一次 RPC 永久轮询 | 代码推断（低概率资源泄漏） |
| QA-005 | P2 | 改写并重发带图片/引用的消息时，只传文本，图片与引用被丢弃 | 已确认（代码 + 协议对照） |
| QA-006 | P2 | 提问卡正在填写的答案只在组件局部 state，切换会话后回答进度丢失 | 代码推断（组件卸载行为确定） |

---

## QA-001 · P1 · 停止要等数秒，且没有持续的「正在停止」状态

### 用户报告

> AI 在思考时点暂停，会等几秒才暂停，而不是立马响应。

### 复现步骤（对应两条真实路径）

**通用步骤**：打开一个正在运行回合的会话 → 点击输入框右侧的圆形停止按钮（或按 Esc）。

1. **路径 A：适配器配置了 `stopAfterCancel`（DSH、Antigravity、Gemini、Kimi、Trae、CodeBuddy、CodeArts、Hermes、OMP 为 3000ms+2000ms；Cursor、OpenCode 为 2000ms+2000ms）**
   - 实际：点击后按钮禁用并转圈，`conversations.interrupt` 一直不返回，直到 core 先等 `cancelGraceMs` 看进程是否自己退出，再 `kill`，再等 `termGraceMs`/`KILL_GRACE_MS`，RPC 才返回。若 Agent 不理会取消，**3 秒是下限**（`dsh-adapter.ts:29`、`conversation-service.ts:3598-3622`）。
   - 期望：点击立即进入「正在停止」，取消帧立刻发出；后台在短宽限期后自动升级，不阻塞 UI 的停止反馈。
2. **路径 B：Claude Code（未配置 `stopAfterCancel`，也没有 `interruptTurnKey`）**
   - 实际：`conversations.interrupt` 仅写入 Claude 的 `control_request: interrupt` 帧并立刻返回（`claude-stream.ts:638-646`）；此时界面的本地 `stopping` 状态在 `finally` 里被清掉（`RealThread.tsx:4724-4752`），回合的真实状态仍是 `running`，直到 Claude CLI 自己发出 `result` 事件才变为空闲。这个间隔就是用户看到的「等几秒」。
   - 期望：点击后直到 core 确认回合结束，界面持续显示「正在停止」；若 Agent 在短宽限内不结束，自动升级为结束进程（或显式提供「强制停止」），不需要用户猜着点第二次。
3. **路径 C（触发条件：有委派/子会话）**：`interruptUserTurn` 先 `await profiles.cancelForParent(...)`，再发主回合的中断帧（`rpc-handlers.ts:559-572`）。子会话越多，用户点击到主回合开始停止之间的等待越长。对应 QA-003。

### 根因链（已确认）

1. **协议层没有停止中状态**：`ChatTurnActivity = z.enum(['idle', 'running', 'awaiting'])`（`packages/protocol/src/chat.ts:14`）。界面只能从 `idle/running` 推导，没有 `stopping` 可显示。
2. **前端 `stopping` 只覆盖 RPC 往返，不覆盖回合结束**（`packages/desktop/src/renderer-next/src/conversation/RealThread.tsx:4724-4752`）：
   - `setStopping(true)` → `await stop(force)` → `finally setStopping(false)`。
   - 第一次点击发 `conversations.interrupt`，第二次点击才发 `conversations.stop`（强制结束进程）；第二次点击必须发生在同一 `turnStartedAt/interruptTurnKey` 下（`core.ts:966-986`，`RealThread.tsx:4741-4745`）。
   - 没有任何文案告诉用户「再点一次是强制结束进程」，也没有自动升级计时器。
3. **适配器宽限阻塞了 RPC**：`ConversationService.interrupt()` 在 `stopAfterCancel` 存在时 `await this.stopAfterCancel(...)`（`conversation-service.ts:3283-3292`）；`stopAgent` 先等 `cancelGraceMs` 才 `kill`（`:3604-3614`）。UI 的 `core.stop()` 一直在等这个 Promise。
4. **Claude 中断不保证结束**：`ClaudeStream.interrupt()` 只返回取消帧（`:638-646`），`ClaudeStream` 依赖 CLI 的 `result` 事件收尾；core 对 Claude 不配置 `stopAfterCancel`，因此没有自动强杀路径，只有用户第二次点击触发 `conversations.stop`。
5. **测试空白**：既有测试覆盖了「中断目标校验」「ACP 停止序列」「只有 Agent 说结束才 settle」（`conversation-service.test.ts:1112-1160, 2812+`），但没有测试用户可感知的停止时延、没有测试「点一次后持续显示停止中」、没有测试「不响应取消时自动升级」。新壳替换旧壳时，旧壳 `composer-interrupt.ts:7,50-53,73-92` 里的「等待 5 秒后提示强制停止」可见流程没有迁移过来。

### 修复建议（按优先级）

**A. 前端（先解决可感知性）**
1. 停止状态按「回合」而不是按「请求」保存：`stopRequestedAt` 绑定 `{conversationId, turnKey}`，点击后立刻（同步）进入「正在停止」并保持到 `chat.turn` 变为 `idle` 或 `turnKey` 变化，不随 RPC 返回而消失。
2. 运行时按钮在「正在停止」阶段仍可点击，但文案改为「立即强制停止」；或显示一条轻量提示「Agent 还没停下？强制停止」。明确告知后果（结束当前 Agent 进程，下一条消息会重启会话，可能丢失进程内上下文）。
3. 在会话头部/输入框上方给停止中的回合一个状态点（对齐停止按钮，不新增第二个主按钮）。

**B. core（解决实际时延）**
1. 把「发出中断」与「确保停止」解耦：`conversations.interrupt` 在写完取消帧后立即返回；进程/会话清理放到后台，按短宽限自动升级为 `kill(false)` → `KILL_GRACE_MS` → `kill(true)`。
2. 自动升级必须绑定目标回合：已有 `interruptTurnKey`/`sessionId` 校验（`matchesInterruptTurn`）继续用；没有 `interruptTurnKey` 的适配器（Claude 等）以 `turnStartedAt` 或 core 侧生成的 turn token 作为身份，升级前再校验一次，避免误杀已经开始的下一轮。
3. 将 `cancelGraceMs` 从「阻塞 RPC」改为「后台升级等待」；默认 1000–1500ms（配置项可调，各适配器可覆盖），保留快速取消场景下 Agent 优雅收尾的好处。
4. `profiles.cancelForParent` 不应阻塞主回合停止帧：主取消先发，子调用取消并行进行；子调用取消失败记录到诊断，不阻断主回合的升级路径（见 QA-003）。

**C. 回归测试（验收口径）**
1. 假 Agent 不响应打断时：`conversations.interrupt` 在 100ms 内返回；后台在宽限后只发一次 `kill(false)`；RPC 返回后前端状态保持 `stopping`；收到 Agent `result` 或进程退出后，`chat.turn` 变 `idle` 且界面退出停止态。
2. 假 Agent 在宽限内自行结束：不发 `kill`；界面不闪回可发送状态。
3. 模拟第二次点击：只对同一回合生效；若新回合已经开始，第二次点击不会结束新回合。
4. 有草稿/图片时停止入口仍然可达（见 PM 报告）。
5. 真实 Agent 冒烟：Claude Code 与 DSH 各 10 次「思考中点击停止」，记录点击 → 停止按钮态 → `chat.turn=idle` 的时间，目标 ≤ 1.5s（Claude 若 API 自身延迟，可放宽并明确展示「已请求停止」）。

> 说明：本节列出的基线测试子集通过不能说明本问题不存在；本次只做了代码路径与已有测试的确认。真实 Claude/DSH 的毫秒级时长需在下一轮用隔离会话复测，复测脚本与录屏一并保留。

---

## QA-002 · P1 · 「中断并发送」/队列立即发送可空等 20 秒，随后发送失败

### 位置

`packages/desktop/src/renderer-next/src/conversation/RealThread.tsx:4700-4721`（`interruptAndSendHead`）：

```ts
await rpc.call('conversations.interrupt', { id, settle: true })
await rpc.call('conversations.sendQueued', { id, ref: head.ref, now: true })
```

### 问题链（代码推断）

1. 这次 `interrupt` **没有带 target**（`id` 之外只有 `settle: true`），所以走 `interruptUserTurn` 的通用分支（`rpc-handlers.ts:559-572`），即 `stopTurn` → `conversations.interrupt(id)`。
2. 对 Claude：只写中断帧就返回，不保证回合结束；`settle: true` 随后调用 `conversations.settled(id)`，其默认超时是 `SETTLE_TIMEOUT_MS = 20_000`（`conversation-service.ts:158, 3246-3261`），等待期间队列按钮一直显示「中断中…」，无进度、无超时说明，按钮处于 busy。
3. 若 20 秒内 CLI 仍没有发 `result`，`settled` 静默 resolve（不会抛错），紧接着 `sendQueued now` 很可能以 `chat-busy` 被拒；用户看到的是「中断并发送失败」，且原回合仍在跑、队列状态需要重新判断。
4. 对带 `stopAfterCancel` 的适配器更糟：`interrupt` 本身先等 3s 宽限，再叠加 `settled`。

### 建议

- 「中断并发送」复用 QA-001 的回合级停止管道：带 target 的 interrupt → 自动升级 → 回合 `idle` 后再发队首；如果超时，明确告诉用户「旧回合还没停下，消息仍在队列中」，并提供「强制停止并发送」。
- 或者让队列项进入「等待旧回合结束」的可见状态，UI 不把整个队列锁在 `queueInterrupting`。`settle` 的 20s 静默超时应改为更短的显式超时并返回可操作错误。

---

## QA-003 · P2 · 取消委派串行 awaited，主回合停止被拖延或被阻断

### 位置

- `rpc-handlers.ts:559-572`：`await profiles?.cancelForParent(id, ...)` 在 `await conversations.interrupt(...)` **之前**。
- `agent-profile-service.ts` 的 `cancelForParent` 使用 `this.serially(...)` 逐个处理 call，内部 `await this.stopChild(call)`，再 `this.end(...)`；`end` 在有 worktree 时还会 `await readWorktreeOutcome(...)`。
- 任何一步抛错会直接冒泡到 RPC，主回合的取消帧不会发出。

### 影响

- 有运行中的子代理/委派时，点停止，用户先等所有子调用取消完成，才轮到主回合中断；这正是「思考中还有子任务时停得更慢」的来源之一。
- 某个子调用取消失败（例如 worktree 读取/子进程错误）时，用户得到「停止失败」，主会话仍继续运行。

### 建议

1. 先向主 Agent 写取消帧（或与子调用取消并行），子调用取消用 `Promise.allSettled` 并带回合守卫（防止子结果唤醒旧回合）。
2. 子调用失败写入诊断与 toast，但不要阻断主回合的 `kill` 升级路径；target 校验保证不会误停下一轮。

---

## QA-004 · P3 · `/plan` 恢复权限模式的后台轮询没有上限

### 位置

`RealThread.tsx:3980-4006` 的 `restorePlanAfterTurn`：`for (;;)` 每 1 秒 `conversations.get` 一次，只有「会话不存在/请求失败」才退出；注释写明「The check keeps running after a chat switch」，没有按会话或回合取消的机制，也没有最大次数。

### 影响

- 正常路径无害；如果 `/plan` 回合永远停在 `running/awaiting`（Agent 卡死、断线重连后异常），这个循环会永久每秒请求一次 core，且切到别的会话也不停止。
- 属于低概率资源/维护问题，建议改成事件订阅（回合结算事件）或绑定 `turnKey` 的有限次检查（如 10 分钟上限），切会话/卸载时取消。

---

---

## QA-005 · P2 · 改写并重发带图片/引用的消息会丢附件与引用

### 位置

- `packages/desktop/src/renderer-next/src/conversation/RealThread.tsx:1675-1695`：`rewind()` 调用 `conversations.rewind` 时只传 `id/stageId/itemId/text/restoreFiles`；编辑态 UI 只有文本。
- 协议能力已存在：`packages/protocol/src/rpc.ts:908-918` 的 rewind 请求包含 `images`/`references`（可参见对照笔记 F10）；core `conversation-service.ts:1620-1625` 也接收 `imageIds`，但会拒绝「原处编辑 + 带图片」：`chat-images-unsupported`（「在原处编辑的消息不能带图片」）。**界面从不传图，所以用户看不到这个提示，而是静默把图片丢掉了。**

### 复现（预期路径）

1. 用户发一条带图片和 @ 引用的消息。
2. 点击该消息的「改写」，修改文本后提交。
3. 期望：原消息的图片与引用仍属于新消息（或至少在编辑框中可见并可保留/移除）。
4. 实际（代码路径）：只把新文本传回 core；原图与引用没有进入请求。

### 影响与建议

- 带图消息改写一次就丢图，是数据丢失类缺陷（P2；带图+改写不是每次发生，但一旦发生不可恢复）。
- 修复：进入改写时把原消息的图片/引用载入编辑草稿（显示缩略图/引用块，可删改）；提交时把 `imageIds`/`references` 一起传回。若 core 返回 `chat-images-unsupported`（原处编辑不支持图片），不要静默丢图：提示用户并给出「从此分叉改写（保留图片）」或「作为新消息发送」两条可行路径；若超过上限或上传失败，保留草稿并给出可操作错误；等待 rewind 完成后再更新消息列表。
- 回归测试点：带图消息改写后协议请求含原图片 id；改写失败不破坏原草稿；引用跨度正确。

---

## QA-006 · P2 · 提问卡答案草稿只在组件内，切走会话即丢失

### 位置

`packages/desktop/src/renderer-next/src/conversation/RequestDock.tsx:221-243`：`step`、`picked`、`typed`、`typing` 都是 `useState`，没有按 `requestId` 持久化；`QuestionRequestCard` 在对应请求项消失/重新挂载时卸载。

### 场景

1. Agent 提出一个多题问题（例如 3 题）。
2. 用户在第 1 题选择了一项或填了半句，然后切到另一个会话查看另一件事。
3. 切回原会话（或界面因重连/重挂载重建）：问题卡还在等待回答，但已选项、已填文字、当前题号都恢复为初始值。

### 影响与建议

- 用户会误以为答案还在；多题场景下重新填写成本更高（P2）。
- 修复：为每个 pending request 建草稿（`requestId + questionId` → 选择/自填/当前题号/附件），切会话、重连后恢复；提交、取消或请求消失时清理；与 composer 草稿一样处理写失败可见性。
- 若同时做附件回答（见 PM 场景 4），复用同一份草稿存储。

---

## 2. 待动态验证的嫌疑（不计入已确认 bug）

1. **用户实际使用哪个 Agent 决定 QA-001 的主路径**：Claude Code 走 CLI 自身收尾延迟；DSH/Antigravity 等走 3 秒宽限。下一轮需要分别在隔离会话中记录时间线（点击 → 请求返回 → 进程退出 → 界面显示空闲）。
2. **「中断并发送」在真实 Agent 上的实测**（QA-002）：用长思考提示词，运行中点 queue 的「中断并发送」，记录「中断中…」持续时长与最终结果；同时截取界面。
3. **队列编辑恢复、图片发送恢复、断线重连后的草稿**：`design/2026-12-09-self-audit.md` 已把它们列为「未真实 Agent 跑通」，本轮只验证了单元测试（相关文件全绿），需要在下一轮 GUI 冒烟清单中逐项实际操作。
4. **停止的二次点击强杀语义**：Claude 会话中第二次点击会走 `conversations.stop` 直接结束 Agent 进程（`core.ts:978`），之后下一条消息需要重启 Agent；需要确认重启耗时与上下文恢复是否符合用户预期，并把「强制停止」的后果写进界面。

## 3. 建议的下一轮测试清单（可在不污染现有会话的隔离数据目录里做）

1. 停止延迟：Claude / DSH 各 10 次，记录时间戳与截图；目标 ≤1.5s（按 QA-001 修复后）。
2. 停止后立刻发送：停止 → 立刻输入发送，确认不报 `chat-busy`、不丢消息、不乱序。
3. 运行中停止 + 队列中已有 2 条消息：确认队列保留、不自动发出旧消息；「中断并发送」只发队首。
4. 有一个委派子任务时停止主回合：确认主回合先停，子任务取消/超时状态可见。
5. 待处理审批/问题中按 Esc：确认按卡片提示执行（审批=停止回合，问题=跳过问题），且 Esc 不会在弹层里误触停止。
6. 断线重连后：草稿、队列、本地停止中状态都能正确恢复。
7. 把本报告的 QA-001–006 转成回归用例（属于修复阶段的验收脚本，归 DSH/QA 维护）。
