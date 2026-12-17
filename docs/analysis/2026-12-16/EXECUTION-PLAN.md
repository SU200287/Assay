# 下一轮优先级执行计划

> 日期：2026-12-16
> 依据：本轮产品走查、QA 静态审计、外部平台调研，以及此前 [PM-REPORT.md](./PM-REPORT.md)、[QA-REPORT.md](./QA-REPORT.md)、[RESEARCH-REPORT.md](./RESEARCH-REPORT.md)、[REVIEW-AFTER-FIX.md](./REVIEW-AFTER-FIX.md)。
> 原则：先修主循环的“状态可信与响应速度”，再补体验闭环和工程门禁，最后做差异化新功能；不继续按面板数量扩张。

## 0. 优先级判据

按以下顺序排序：

1. 是否打断主循环（发送、停止、回答、重连）。
2. 是否每天都出现。
3. 是否让用户失去信任（丢数据、假状态、误操作）。
4. 是否能放大已有资产形成差异化。
5. 实现成本与回归风险。

## 1. 优先级总表

| 顺序 | 编号 | 项 | 级别 | 范围 | 来源 |
|---|---|---|---|---|---|
| 1 | P0-1 | 停止升级：通用回合身份、宽限后台化、已停回合免杀进程、ACP 停止后冻结流、所有 Agent 强停 | P0 | core / desktop | QA-001、REVIEW §2 |
| 2 | P0-2 | 主循环输入缺陷组：带图重复发送、计划卡 Enter 误批准、带图发送清空新图 | P0/P1 | desktop | 本轮 QA BUG-01/02/03 |
| 3 | P0-3 | 发送失败与切换回滚：新会话残留、`/plan` 前缀丢失、Provider 切换失败回滚 | P1 | desktop / core | 本轮 QA BUG-04/05/06/07 |
| 4 | P1-1 | 停止结算窗口内发送进入 core 持久队列（`heldUntilSettled`），结算后自动发送 | P1 | core / protocol / desktop | PM 场景 2、T3 |
| 5 | P1-2 | 队列行状态/原因、编辑租约、多客户端防重复 | P1 | core / desktop | PM 场景 9、T12 |
| 6 | P1-3 | 输入框历史召回补全（引用、分页、带图策略）与回合状态行 | P1 | desktop | PM 场景 3/8、T7 |
| 7 | P1-4 | 工程门禁：renderer 测试进 CI、核心长跑隔离基线、关键 10 条真 Agent 金路径 | P1 | CI / scripts | 交付记录、CI 现状 |
| 8 | P1-5 | 数据与平台细节：TFS 探测缓存、文件名校验、侧栏添加项目 Agent、多仓库相对路径等 | P1/P2 | core / desktop | 本轮 QA BUG-08/11/12/13/14 |
| 9 | P2-1 | 差异化闭环第一批：复验门禁 + 环境医生 | P2（亮点） | core / desktop | RESEARCH F01/F02、T15/T16 |
| 10 | P2-2 | 值班能力：事件订阅自动回访、额度感知调度、值班班次与交班摘要 | P2（亮点） | core / desktop | 调研结论 |
| 11 | P2-3 | 多 Agent 升级：团队任务图/决策门、交叉评审自动修复、讨论→规格→团队 | P2（亮点） | core / desktop | RESEARCH、Orca/Claude 对照 |
| 12 | P2-4 | 项目共享记忆、Design Mode/diff 批量批注、PR 阻塞自动解除、渠道受控派活 | P2（亮点） | core / desktop | RESEARCH 候选池 |
| 13 | P3 | 战略下注：ACP/A2A 互操作、多设备同步、Worker 池、模板市场、语音 | P3 | 独立评审后立项 | 外部调研 |

## 2. 本轮执行范围（第一批）

先做 **P0-1 停止升级**，完成后接 **P0-2 主循环输入缺陷组**。两项都在最高频的输入框主循环，且可独立回归。

### P0-1 停止升级

**现状问题**

- 11 个适配器配置 `stopAfterCancel`（2000–3000ms 取消宽限 + 2000ms 终止宽限），`ConversationService.interrupt()` 会同步等待整个停止流程，停止 RPC 数秒不返回。
- `stopAgent()` 的宽限只等“进程退出”，即使 Agent 已响应取消结束回合，也会等满宽限并杀掉进程。
- 只有 Codex 提供 `interruptTurnKey`，Claude/ACP 等没有可校验的回合身份，前端无法提供“强制停止进程”。
- ACP 驱动在停止期间仍应用 `session/update`，界面继续显示流式输出。
- 无 target 路径的 `stopTurn` 仍先串行取消所有委派再中断主回合。

**实施方案**

1. `ChatHost` 在驱动未提供 `interruptTurnKey` 时，用 `activeTurnRef()` 生成稳定回合键（`turn:<ref>`），让 Claude/ACP 等所有普通会话都具备可校验的回合身份。
2. `ConversationService.interrupt` 与停止流程拆分：
   - 先写入取消帧并立即返回（RPC 不再等待进程 kill）；
   - 对配置了 `stopAfterCancel` 的适配器，后台执行有宽限的升级；
   - 宽限内等待“回合结束或进程退出”，回合已结束则不杀进程、直接解除 stopping；
   - 超过宽限仍未结束则按原有 TERM → KILL 顺序兜底；
   - 升级前校验会话与回合身份，避免误杀新回合。
3. ACP 驱动 `stopping` 期间忽略新的 `session/update`，停止观感即时一致。
4. 前端沿用现有 `turn-control` 的 `waiting → slow(1.5s)` 相位；通用回合键生效后，所有普通会话在 1.5 秒后都可看到并使用「强制停止进程」。
5. `CHANGELOG.md` 未发布修复补一条用户可感知说明。

**验收标准**

- `conversations.interrupt` 在写入取消帧后立即返回，不被适配器宽限阻塞。
- 有 `stopAfterCancel` 的适配器：宽限内回合自行结束时，不发 `kill`，`stopping` 被清除；不结束时后台按原有顺序 kill。
- 非 Codex 会话（Claude、ACP）运行中对外暴露 `interruptTurnKey`，`core.stop(true)` 和 UI 强制停止可用。
- ACP 发出 `session/cancel` 后收到的 `session/update` 不再追加到聊天条目。
- 定向测试通过，原有 Codex 中断/强停语义不回归。

### P0-2 主循环输入缺陷组（紧随其后）

- BUG-01：图片等非乐观发送在请求未返回时，锁定当前发送，避免重复提交。
- BUG-02：计划确认卡在输入框/文本域中按 Enter 不触发批准，只保留显式按钮/组合键。
- BUG-03：带图发送只清理本次消息对应的图片，发送期间新贴的图片必须保留。

## 3. 本轮不做 / 明确延后

- P1-1 的 core 持久 `heldUntilSettled` 队列：涉及协议与队列状态机，留到下一批。
- P2 新功能全部延后到 P0/P1 收口后，每项单独评审；不新增面板入口。
- 不修改既有并行委派上限、不改变数据目录、不做提交/发布。

## 4. 验证方式

- 先补最小回归测试，再改实现；定向运行相关测试文件。
- 涉及桌面代码的批次运行 `pnpm --filter @antumi/desktop run typecheck:next`。
- 完成后汇报：改动文件、测试命令与退出码、未验证项。

## 5. 执行进度

| 项 | 状态 | 说明 |
|---|---|---|
| P0-1 停止升级 | 已完成（定向测试通过） | `ChatHost` 兜底回合键；`ConversationService` 取消帧先返回、宽限后台化并支持回合自然结束后免杀进程；ACP 停止后忽略增量；通用回合键让所有普通会话可用强停 |
| P0-2 输入缺陷组 | 已完成（定向测试通过） | 非乐观发送会话内阻塞重复提交；计划确认卡排除输入控件回车；发送尝试记录图片键并只清理已发送图片（含发送到新会话/定时发送/回执核对路径） |
| P0-3 发送失败与切换回滚 | 部分完成（BUG-04/05/07 已修，BUG-06 经核对为既有设计） | BUG-04：新聊天重试复用同配置的空会话；BUG-05：`/plan` 失败恢复完整命令与引用并合并发送期间新输入；BUG-07：选项变更后广播重新读取的会话。BUG-06：`docs/ARCHITECTURE.md` 明确要求切换服务商后即使启动失败也保留显式选择、重试不回到本机账号，现有测试 `retains the explicitly chosen provider after a failed restart and never falls back on retry` 锁定该行为，本轮不改为回滚，避免破坏已承诺的路由安全语义 |
| P1-1 停止结算窗口发送 | 已完成（定向测试通过） | 协议新增可选 `ChatQueued.afterStop` 与 `chat-hold-until-settled` 能力；停止中的消息写入 core 会话队列，被中断回合不转为手动放行；停止结束或进程退出后自动发送（退出时自动拉起新阶段并恢复队列）；前端队列卡显示「停止后自动发送」并可撤回 |
| P1-5 数据与平台细节 | 已完成（定向测试通过） | TFS 失败/未映射改为 30 秒短缓存并支持显式重新探测；侧栏与欢迎页新建/添加项目改用 `startNewChat` 按就绪 Agent 选择；多仓库任务文件按实际 worktree 根打开；Windows 文件名保留名/尾点尾空格校验与 macOS 仅大小写重命名；删除会话按未归档列表计算相邻项 |
| P1-4 工程门禁 | 已完成（工具与清单已就绪，全量基线待长跑） | CI `verify` 增加 renderer-next 测试、`core-tests` 增加 chat-host/queue/log/turn-stop/files/TFS 回归；新增 `pnpm test:core-baseline`（`scripts/run-core-baseline.mjs`）按文件独立进程隔离长跑并输出报告；新增 `GOLDEN-PATHS.md` 10 条真 Agent 金路径清单与记录模板。全量 331+ 个测试文件的长跑未在本轮执行，应作为发布前/夜间基线运行 |
| P1-2 队列行状态与编辑租约 | 已完成（定向测试通过） | 新增 `queueRowState` 统一行状态/禁用原因；取回编辑带客户端 `editLease`，同租约重试幂等、不同租约拒绝并写入 ChatLog 持久记录；ChatLog 补存 `afterStop` 与 `editLease` |
| P1-3 历史召回与回合状态行 | 已完成（定向测试通过） | 通过 `userChatItems` 拉取完整历史并按 id 合并本地条目；召回还原引用块并平移结构化引用；输入框上方显示回合状态、当前动作与已用时间（停止中仍由原停止反馈展示） |
| P2-1 复验门禁 + 环境医生 | 首版闭环完成（待真机验收） | 任务复验清单进入 core（SQLite `task_review_notes` + `tasks.reviewNotes/addReviewNote/verifyReviewNote` + 能力 `task-review-notes`），`qualityBlocker`/`tasks.move(done)` 对未复验或相对最新证据未复验的批注阻断验收；浏览器标注与证据卡优先走 core，旧 core 回退本地存储；环境失败“诊断并起草修复”记录待复验回合，下一回合结束后自动 `environments.start` 并写入复验历史/提示。清单进入 Agent 上下文、真实项目 setup/dev 疗程与真机验收仍待补 |
| P2-2 值班能力 | 首版完成（待真机验收） | ①事件订阅：PR 自动化新增 `handoffReviews`，要求修改/未解决 diff 意见按 head+意见集合幂等回传，评审未决时暂缓自动合并；②额度感知：`rankAgents` 在交班摘要中输出按额度排序的 Agent 与 `recommendedAgent`，自动例程沿用 `agent: auto` 的额度选择；③值班班次与交班摘要：core `ShiftService`（SQLite 持久化班次时间/上次交班时间 + `shift.digest`/`shift.update` + `shift-digest` 能力），状态栏可查看摘要、设置班次、标记已交班、复制摘要，摘要包含任务/会话计数、额度状态与待处理事项。 |
| P2-3 多 Agent 升级 | 首版完成（待真机验收） | ①团队任务图：`SquadWork.dependsOn` + `squadWorkDependenciesMet`，派活工具/`squads.dispatch` 支持前置工作 ID，未满足前保持排队不创建成员会话，失败/取消沿重试链接续；②交叉评审自动修复：`SquadFields.autoReview`（默认关闭，旧配置兼容）开启后开发工作完成自动派只读评审（`SquadWork.reviewOf`），评审输出 `VERDICT: CHANGES` 时自动派回原开发成员修复（`fixOf`，最多 2 轮），`VERDICT: PASS` 结束；③讨论→规格→团队：`discussionSpec` 生成含议题/约束/结论/执行要求的规格，旧版讨论页“转为任务”与“转为任务并交给团队”使用该规格（团队存在时可一键带上最近活跃团队）。 |
| P2-4 差异化能力 | 进行中（剩渠道受控派活） | ①项目共享记忆：`ProjectMemory` 协议 + SQLite 存储（worktree 归一主工作区）+ `projectMemories.*` RPC；启动注记注入 `<project_memory>`（无 Profile 会话也生效，渠道/群聊/辅助除外）；记忆面板「项目共享」页签（已修复选择器引用导致的重渲染循环）。②Design Mode/diff 批量批注：core 新增 `tasks.addReviewNotes` 批量接口 + `task-review-batch` 能力；浏览器 Design Mode 开关收集多次标注，统一点击发送全部（插入图片/备注并写入复验清单）；Diff 批量意见发送时同步写入复验清单。③PR 阻塞自动解除：PR 自动化新增 `handoffConflicts` 开关，`mergeable=conflicting` 时自动把冲突交给任务 Agent（同 head 幂等、失败审计重试），`PullRequestHandoffKind` 增加 `conflicts` 并支持面板手动回传。④渠道受控派活待下一轮 |
| P3 | 待排期 | 见总表 |

已验证命令与结果见交付时的说明；真实 Agent 的停止时延仍需在运行实例上复测。

