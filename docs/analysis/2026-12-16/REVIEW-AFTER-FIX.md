# Assay 二轮复审：Codex 修复后的代码状态

> 复审时间：2026-12-16（Asia/Shanghai）
> 代码基线：`E:\代码\Orca\Workbench`，分支 `p1-4-shell-cutover`，HEAD `67753fb`；工作区 174 处未提交变更（包含 Codex 本轮修复，无新提交）
> 方法：通读变更后的停止/发送/草稿/回答/环境/复验链路 + 复跑类型检查与定向测试；未操作正在运行的真实会话，也未完成真实 Agent 的毫秒级手测。下文区分「已复核」与「仅交付记录声明」。

## 1. 复审结论

上轮的主要问题大多有了代码落地：停止按钮不再被草稿顶掉、停止过程有持续状态和超时后的重试入口、停止中发送可等待并撤回、「中断并发送」从 20 秒空等降到有界超时、问题草稿已持久化、`/plan` 轮询有 10 分钟上限、改写会带上图片与引用、草稿保存失败有提示。

但**用户最初报告的「AI 思考中点停止要等几秒」尚未完全闭环**：界面反馈已即时化，进程级停止仍可能等待 Agent/适配器宽限，而且**强制停止入口只对有 `interruptTurnKey` 的 Agent 出现——目前只有 Codex**。你当前正在使用的 Claude Code，以及 DSH、Antigravity 等适配器，在 1.5 秒后只能看到「重试中断」，没有「强制停止进程」。这是本轮复审最重要的残留 P1。

| 上轮缺陷 | 当前状态 | 一句话依据 |
|---|---|---|
| QA-001 停止慢 / 无持续状态 | **部分修复（P1 残留）** | UI 有持续状态与重试；core 宽限仍阻塞；强停仅 Codex |
| QA-002 中断并发送空等 20s | **基本修复** | `interruptBeforeSend` 6.5s 上限 + `requireSettled` 5s；失败保留消息 |
| QA-003 取消委派阻塞主回合停止 | **部分修复** | 仅带 target 的中断走并行 `interruptParent`；非 target 仍走旧 `stopTurn` |
| QA-004 `/plan` 无限轮询 | **已修复** | 10 分钟上限并在超时后提示 |
| QA-005 改写丢图片/引用 | **部分修复** | 请求已带 images/references；core 对原处带图仍报错且无分叉替代路径 |
| QA-006 提问卡答案切会话丢失 | **已修复** | 新增 `request-draft.ts`，按会话/阶段/请求持久化选择、自填、题号 |

## 2. 用户报告的停止问题：新实现与残余缺口

### 2.1 已修好的部分（已复核）

- **停止入口常驻**：`RealThread.tsx` 在 `turnRunning` 时始终渲染停止按钮（约 6280 行），有草稿时旁边同时出现排队/插入/中断并发送选项；输入内容保留。
- **持续状态与阶段**：`turn-control.ts:36-82` 用 zustand 保存 `waiting → slow(1.5s) → forcing → failed` 的尝试状态；界面显示「正在停止，等待本轮结束…」「仍在等待 Agent 停止，可重试中断」「正在结束当前 Agent 进程…」。切会话再返回，同回合状态仍在。
- **重试与显式强停**：`requestStop(conversation, 'retry' | 'force')`；强停走 `conversations.stopInterruptedTurn`，core 先校验 `sessionId + interruptTurnKey` 且要求 `chat-interrupt-recovery` 能力（`core.ts:966-990`、`protocol/src/rpc.ts:980-982`）。
- **「中断并发送」有界**：`turn-control.ts:129-153` 用 6.5 秒上限调用 `conversations.interrupt({ ..., settle: true })`，并在返回后再次核对会话、连接、进程、回合；超时/变化都保留原消息不发送。core 的 `requireSettled` 默认 5 秒，比旧的 20 秒 `settled` 短得多。

### 2.2 仍存在的核心问题（P1）

**问题 A：强制停止只覆盖 Codex，Claude/DSH 等没有强停入口。**

- 界面条件在 `RealThread.tsx:2511-2514`：`canForceStop` 要求 `conversation.chat?.interruptTurnKey` 存在。
- core 的强停分支也要求同一个字段：`core.ts:973-984` 只有在 `sessionId && interruptTurnKey` 才构造 target，否则直接报「无法安全地强制停止，请刷新回合状态」。
- 协议 schema 同样要求 `sessionId + interruptTurnKey` 成对出现：`packages/protocol/src/rpc.ts:119, 980-982`。
- 全仓只有 `packages/core/src/agents/codex/codex-app-server.ts:683` 实现 `interruptTurnKey()`；Claude、DSH、Antigravity、Gemini、Kimi、Cursor 等都没有。

结果：用户当前使用的 Claude Code 会话点击停止后，若 1.5 秒还未结束，界面只能「重试中断」；重试仍是再发一次 interrupt 帧，无法结束一个不响应中断的 CLI 进程。DSH 等 11 个配置了 `stopAfterCancel` 的适配器还保持旧行为——`conversation-service.ts:3277-3300` 会阻塞等待 `cancelGraceMs=3000` 再 `kill`，所以「1.5 秒后显示仍在等待，3 秒后才真正结束」还会发生。**原定验收「≤1.5s 结束或自动升级」没有达到。**

建议（按顺序）：

1. **给停止身份一个通用回合标识**：`interruptTurnKey` 只有 Codex 提供，至少应把 `turnStartedAt` 或 `stageId + turnStartedAt` 纳入 target/stop 校验；接口上不要把强停绑死在 `interruptTurnKey`。
2. **宽限不再阻塞 RPC**：`conversations.interrupt` 写完取消帧即返回；3 秒宽限与 kill 放到后台状态机，并在 1.5 秒左右自动升级（可由设置覆盖）。Claude 这类仅写控制帧的适配器也需要可升级路径。
3. **重试中断要真的不同**：当 `stopAttempt.phase === 'slow'` 时，重试应触发「升级」而不是重复发送同一个中断帧；否则对不响应中断的 Agent 只是重复等待。
4. 回归测试：对无 `interruptTurnKey` 的适配器（Claude/DSH）模拟不响应取消时的停止，断言 100ms 内返回、1.5s 内升级、不会误杀下一回合；并做真实 Claude/DSH 会话计时。

**问题 B：非 target 路径仍先串行取消所有委派，再中断主回合。**

`turn-stop.ts:13-21` 没有改：`stopTurn` 仍先 `await profiles?.cancelForParent(id)` 再 `conversations.interrupt(id)`。新的并发实现 `interruptParent`（`agent-profile-service.ts:447-475`）只在 `interruptUserTurn` 的 target 分支使用（`rpc-handlers.ts:559-578`）。Claude 等没有 `interruptTurnKey` 的适配器走 `interruptUserTurn` 的无 target 分支 → `stopTurn` → 先等所有子调用取消。子调用慢时，主回合的取消帧仍然被推迟（QA-003 的主体仍未修）。

建议：把 `interruptParent` 的思路应用到所有中断：先发主取消帧，再并行取消进入本次操作的子调用；强停时在已封住回传的前提下跳过重复取消。需要覆盖无 target 的回合身份校验（同上 A.1）。

## 3. 其他缺陷状态

- **QA-002 中断并发送**：`interruptBeforeSend` 的 6.5 秒上限已复核，超时不会继续发送；测试 `turn-control.test.ts` 覆盖「迟到回执不提交」「切会话/换进程不提交」。仍需真实 Claude/DSH 验证 6.5 秒是否足够；超时失败后的提示与重试路径已保留消息。
- **QA-004 `/plan`**：`RealThread.tsx:4091` 起改为 `while (Date.now() - started < 10 * 60_000)`，超时提示「请检查会话权限模式」，已复核。
- **QA-005 改写**：`RealThread.tsx:1709` 起已把 `item.images` 的 id 与 `editReferences` 传入 `conversations.rewind`；但 core 在 `conversation-service.ts:1620-1625` 对「原处编辑 + 带图」直接抛 `chat-images-unsupported`。界面会 toast「改写失败：在原处编辑的消息不能带图片」，但**没有「从此分叉（保留图片）」或「作为新消息发送」的替代入口**——这是 DELIVERY 已承认的 T8 残留。
- **QA-006 提问草稿**：`request-draft.ts` 已实现持久化；`RequestDock.tsx:231/238/740/983` 读取、保存、清理；`key={answerKey(...)}` 挂在卡片上。已复核；附件回答仍未做（需确认协议），DELIVERY 亦注明。
- **草稿保存失败**：`composer-draft.ts` 新增 `draftSaveFailed` / `subscribeDraftSave` / `flushDraft`，`RealThread` 显示「草稿未能保存到本机…」+「重试保存」；本地 IDB 图片方案保留。DELIVERY 注明未实现独立卸载 journal，跨窗口同时修改也未做合并。
- **历史召回**：`thread-actions.ts` 的 `historyEntry` 只召回已加载、非 undelivered、无图片的用户消息；`quotes` 没有恢复，分页外更早的消息没有召回。属于部分实现。
- **T1–T20 其余**：按 DELIVERY 表，只有 T2（有草稿停止）、T4（有界中断并发送，代码层面）、T6 部分、T9、T14 等达到了可关闭或基本可关闭的状态；T3、T5、T7、T8、T10–T13、T15–T20 均为「部分实现」。特别是 T15 环境医生目前只是把错误映射成固定建议 + 本地最近十次复验记录，不保存原始日志、不自动修复、不关联修复回合；T16 复验门禁只在 renderer 的 localStorage 中，未进入 core 的任务门禁或 Agent 上下文；T17 交接预算按字符而非 token，无 manifest 与回查句柄。不要把「有入口/有首版代码」当成 BACKLOG 验收完成。

## 4. 本轮复核的测试结果

| 检查 | 结果 |
|---|---|
| `pnpm --filter @antumi/desktop run typecheck:next` | 通过 |
| `pnpm --filter @antumi/core run typecheck` | 通过 |
| `pnpm exec vitest run packages/desktop/src/renderer-next/src --maxWorkers=2` | **103 个文件，705 项全部通过**（38.86s，16:23 复跑） |
| `pnpm exec vitest run packages/core/src/turn-stop.test.ts packages/core/src/agent-profile-service.test.ts packages/core/src/conversation-service.test.ts -t "stop\|interrupt\|cancel\|settle\|委派\|delegat" --maxWorkers=1 --testTimeout=45000` | **3 个文件，112 项通过、186 项按表达式跳过**（251.67s，16:23 复跑） |
| 全仓测试 | 未在本轮完成复跑。DELIVERY 记录此前全仓中止前至少 28 个文件、109 项失败；其中 4 个 conversation-service 用例和 74 项委派专项后在单线程复跑通过，但其余失败根因未逐项确认。需要单独的隔离长跑，不能以两组定向测试通过代表全仓回归关闭。 |
| 运行中的真实 Agent | 未做真实 Claude/DSH 的停止计时；DELIVERY 的 3.8–6.5 ms 是隔离浏览器 DOM 属性变化，不等于真实回合结束时间。 |

## 5. 下一步（按优先级）

1. **P1 停止升级**：为所有适配器提供可校验的回合身份；把取消宽限从 RPC 里移出并自动升级；让重试与强制停止对所有 Agent 可用。先用 Claude Code 和 DSH 复测你的原始场景（思考中点击停止）。
2. **P1 非 target 路径的委派并发取消**：覆盖 Claude 后台任务/委派场景。
3. **P2 补齐 T8 的替代路径**：原处不能带图时给出「分叉改写」或「作为新消息发送」。
4. **验证闭环**：在隔离数据目录跑真实的 Claude/DSH 停止、停止中发送、带图改写、问题回答、断连重连五条路径；另排一次全仓测试（单线程/分文件）产出确定性结果。
5. **后续新功能**：DELIVERY 已落地的 T15/T16/T17 只是首版子集。按 BACKLOG 阶段 3 把「环境医生」做成诊断→修复回合→复验、「复验门禁」接入 core 任务验收、「交接包」改为 token 预算 + manifest，再谈差异化亮点。

> 本复审只新增此文件并更新状态说明，没有修改业务代码；业务代码的改动来自 Codex 本轮工作。完整实施记录见 [DELIVERY.md](./DELIVERY.md)，修复前基线见 [QA-REPORT.md](./QA-REPORT.md)。
