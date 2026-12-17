# Assay × Orca × T3Code：聊天主循环体验对照（2026-12-16）

## 0. 版本与核对范围

| 项目 | 版本 / 快照 | 说明 |
| --- | --- | --- |
| Assay（Workbench） | `antumi` 0.22.4，git HEAD `67753fb` | 工作目录 `E:\代码\Orca\Workbench`；本次只读审查，未改任何业务代码 |
| Orca | 工作区 HEAD `183b471a6c08455053fad8b31fd6991e9bd4f84b`（2026-12-10，package 1.4.214）；已执行 `git fetch --depth=1 origin main` 成功，`origin/main` 为 `fb08e2bafb19b3fd223f6e4a77c6a019a07b7b20`（2026-12-15，package 1.4.214） | **未 checkout**，工作区保持原样；下文 Orca 行号全部取自 `origin/main` |
| T3Code | `t3code-main` 快照，无 `.git`；根包 `@t3tools/monorepo`，Web 包 `@t3tools/web@0.1.13` | 按现有快照审查；本次未联网核对更新版本 |

**引用约定**：Assay 相对 `E:\代码\Orca\Workbench\`；`Orca:` 相对 `E:\代码\Orca\Orca\`（origin/main）；`T3Code:` 相对 `E:\代码\Orca\T3Code\t3code-main\`。

标注：**[代码推断]** = 从源码行为与调用链推断；**[需运行态验证]** = 依赖具体 Agent 适配器 / core 版本 / 真实计时与竞态，需要在运行态确认。

---

## 1. 对照表（场景 × 三方实现）

| 场景 | Assay 现状（文件:行） | Orca 做法（文件:行） | T3Code 做法（文件:行） | 差距 / 机会 | 建议改法 | 优先级 |
| --- | --- | --- | --- | --- | --- | --- |
| 1. 发送 / 运行中输入与追加（steer、queue、interrupt-and-send） | `packages/desktop/src/renderer-next/src/conversation/RealThread.tsx:4165-4372` 统一 `take()`：queue/steer/interrupt 三路、审批自动拒绝、乐观更新；`:4229-4240` 用 `ref/attempt` 幂等；`:5992-6054` 明示三个发送按钮；`send-ways.ts:9-26` 备用发送键；`follow-up-preference.ts:5-20` 默认 queue/steer 偏好；停止中发送会被 core 拒绝：`packages/core/src/conversation-service.ts:2816-2822`、`chat-host.ts:711` | `Orca:src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx:125-167,188-209`：运行中有草稿时 Send 取代 Stop，按住 Cmd/Ctrl 实时预览 Queue / Steer / Interrupt & send；`:127-137` 双击防护（第二次按下不会把 Send 误当 Stop）；`composer/editor/use-native-chat-composer-keydown.ts:158-180`：备用键执行相反动作、Cmd/Ctrl+Shift+Enter 插队首；`composer/native-chat-composer-types.ts:74-76` + `NativeChatStructuredSession.tsx:374,390`：Stopping 期间把新发送/插队交给宿主持有到结算；队列批处理用操作 ID 幂等：`agent-session-wire/delivery/structured-agent-session-queue-batch.ts` / `use-structured-agent-session-queue-actions.ts:61-91` | `T3Code:apps/web/src/components/chat/ComposerPrimaryActions.tsx:273-283` 根据是否按住修饰键判断本次是 queue 还是 steer，`:394-432` 按钮文案随状态变为 Submit / Queue message / Steer message / Update queued message 并给键盘提示；`QueuedRunsControl.tsx:187-218` Send now 在“可立即发送”与“提升为 steer”间选择，`:220-251` 快捷键 steerNext/editLatest；`ComposerPrimaryActions.tsx:98-140,299-307` 停止请求挂起期间仍保留 Stop 与新消息发送两个动作，不把用户输入丢掉 | 三方都有 queue/steer/备用发送键；**主要缺口是“停止结算窗口内发送”**：Assay 直接报 `chat-busy` 并把草稿退回错误态；Orca 由宿主持有并在结算后送出；T3Code 用停止相位与 stopBlocksPromotion 明确阻挡/恢复。另 Orca 的按住修饰键实时预览最直观 | 在 core 会话状态里持久化 `stopping`；`conversations.send` 在 stopping 时改为入队并带 `holdUntilSettled`；宿主在 turn settle / 进程退出后自动放行；前端在输入区提示“停止后自动发送”，并保留乐观气泡；发送按钮增加 modifier 预览与双击防抖 | P1 |
| 2. 停止 / 中断（按钮、Esc、超时、强制终止、停止后立即发送） | `packages/desktop/src/renderer-next/src/core/core.ts:16-22`（15s interrupt / 30s kill 预算）、`:966-985` 先 interrupt 后续 force stop，带目标 turnKey；`RealThread.tsx:4723-4778` 本地 `stopping`、同轮二次 Esc/点击升级为 force、断线先重连（`connect(5)`）、`:4764-4778` Esc 在查找/菜单/弹窗/等待请求时让位；`RealThread.tsx:6083-6097` 按钮转圈“正在停止”；`conversation-service.ts:3264-3293` 定向校验 + 适配器 cancel grace / stop-after-cancel；`:3572-3622` SIGTERM→等待→force kill；`turn-stop.ts:13-21` 连同子 Agent/小队一起停；`rpc-handlers.ts:559-570` | `Orca:src/renderer/src/components/native-chat/composer/submit/use-native-chat-composer-interrupt.ts:8-31`：先取消挂起发送，结构化会话走 Stop，否则向 PTY 写 ESC；`composer/editor/use-native-chat-composer-keydown.ts:138-145` Esc 先去掉引用目标再中断；`NativeChatComposerActions.tsx:191-198` Stopping 时按钮禁用并读作 Stopping…；停止状态由宿主派生、绑定到具体 turn，完成后自动清除：`agent-session-wire/termination/structured-agent-session-stopping.ts:17-63`；停止回执先持久化再执行，失败时不中断：`operations/structured-agent-session-stop-acceptance.ts:68-103`；取消失败会落“取消未确认”提示：`termination/structured-agent-session-stop-unconfirmed-note.ts:15-39` | `T3Code:apps/web/src/components/chat/ComposerPrimaryActions.tsx:98-140`：stopping 相位机 pending → 10s timedOut 重新可点 → landed（500ms 点击保护防重复 Stop 落到新回合）；`:142-188` 按钮 disabled/aria “Stopping” 并在超时后恢复；`:299-307` pending/timedOut 阶段 Stop 与新动作并存；`:344-353` 等回答卡片提交时同样有 stop 共存 | Assay 的“同轮二次点击升级强杀 + 定向 turnKey + 进程 SIGTERM→force”更完整；Orca 的“停止状态属于宿主、可跨重连/刷新并落未确认提示”更可靠；T3Code 的 10s 超时重新武装 + 500ms 点击保护把“点了没反应/连点误触”处理得最好。Assay 的 `stopping` 是 React 局部状态，切走/刷新即丢，重连后只剩 core 仍在跑 | 将 stopping/turnKey 写入会话状态并随 `conversations.get/watchChat` 下发；前端实现 pending/timedOut/landed 相位与点击保护；保留二次确认/二次触发才强杀，但给出“再次停止将结束进程”的可见提示；停止失败写入可重试提示条目而非只弹 toast | P1 |
| 3. 排队消息的编辑、撤回、重排 | `RealThread.tsx:4480-4530` 编辑=先取回附件、core 确认撤回后放回输入框（`queue-edit.ts:21-38` 带 `requireQueued` 防已发出消息被复活），`:4499/2813` 有跨切会话恢复记录；`:5334-5353` 上移/下移一步；`:5214-5283` 暂停/继续/清空/插入最早/中断并发送/全部发送；`:4602-4624` 每个禁用都有原因；core：`conversation-service.ts:3014-3049`、`chat-host.ts:635-745`、`chat-queue.ts:21-79`，队列记录日志可重放 | `Orca:src/main/native-chat/agent-session-journal/queued-messages/queued-message-edit-leases.ts:1-6,120-171,249-257`：120s 编辑租约 + fingerprint/state 复核，租约期间阻塞自动发送；`queue/NativeChatQueuedMessageCard.tsx:58-91` 区分 returned/paused/sending/couldn't send 并用 Retry 文案，`:120-125,152-155` 每行动作按 Steer / Send / Interrupt & send 变化，`:177-189` 行内编辑器，`:203-226` 拖拽插入线，`:356-391` 每行保留独立 Steer 动作；拖拽任意重排且乐观预览：`queue/use-structured-agent-session-queued-reorder.ts:12-41,58-137`；批处理 `use-structured-agent-session-queue-actions.ts:61-91` 带操作 ID 幂等 | `T3Code:apps/web/src/components/chat/QueuedRunsControl.tsx:187-218,220-251` 仅 Send now（按状态提升/恢复）、编辑最新一条、取消；`:265-266` 超过 3 条折叠；`:290-356` 每条上下文化 tooltip（开始新轮 / 跳过压缩 / 移命令到队首 / 插入当前轮）；`:364-435` 在输入框编辑并显示“Editing in the composer”/取消；`queuedMessageEdit.ts:101-156,158-182` 编辑退出时按改动决定保留或丢弃，恢复模型选择、引用与附件，`:158-182` 保存前准备上传与图片 | Orca 的**行内编辑 + 编辑租约 + 任意拖拽**最成熟，且行状态/动作文案可操作；T3Code 的“在输入框编辑”与 Assay 同路线，但它的退出恢复判断（保留/丢弃、模型选择）更细，且不支持重排；**Assay 的“上下移 + 批量全部发送 + 暂停/继续”已强于 T3Code**。Assay 当前缺：编辑期间阻塞自动发送的租约、拖拽任意落点、每行 interrupt & send | 在 `cancelQueued(requireQueued)` 前为 ref 申请编辑租约（服务端保存 fingerprint/到期时间，自动 drain 跳过 leased 项）；新增 `moveQueuedBefore/After(ref, anchor)` 与拖拽 UI，保留上下移作为键盘可达路径；队列行按状态渲染暂停原因/失败/发送中并给每行动作文案 | P2 |
| 4. 草稿与附件（图片、@ 引用、长粘贴、定时发送） | `composer-draft.ts:1-3,147-211` 每会话草稿、250ms 合并、内存+localStorage、图片元数据+字节 IndexedDB、光标/引用/多引用；`:233-235` 存储失败静默丢弃；`:250-258` 仅本地无未落盘改动时采纳其他窗口；`:403-440` 只移除本条已发内容，发送期间新增内容保留；`:524-565,589-615` IDB 字节替换/恢复并校验 revision；`composer-files.ts:4-5,21-82` >4000 字符长粘贴转文本文件，未建会话时内存暂存、失败回填原文；`RealThread.tsx:4045-4163` 发送到新会话 + 定时发送（配额恢复/指定时间）；`ScheduleSend.tsx:13-149`；图片上传进度/重试 `ComposerImages.tsx:174-218,447-450`；无暂存抽屉、无草稿保存失败提示 | `Orca:src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-persistence.ts:72-87`（仅保留可持久化图片，其余降级为不可用名）、`:118-136` 写失败标记 refused、`:152-191` 卸载/隐藏时把未确认改动写 journal、`:226-248` immediate/deferred 双通道、`:259-300` BroadcastChannel 采纳其他窗口写入；`composer/controls/NativeChatComposerActions.tsx:43-44,301-303` 存储拒绝时显示“草稿未保存”图标；`drafts/native-chat-staged-uploads.ts:105-173,210-303` 附件分片上传、进度、取消、重试、stalled 状态；`composer/submit/use-native-chat-composer-submit.ts:234-239` 粘贴准入；无聊天定时发送 | `T3Code:apps/web/src/composerDraftStore.ts:119-134` 单 key 版本化、300ms 防抖、localStorage；`:158-216` 基线三方合并（只写本标签改动的部分）、`:218-252` beforeunload flush；`:254-261` 图片 dataUrl 持久化（受配额约束）；`ComposerHeldSendBanner.tsx:12-52` 图片准备期间的 held send 可取消（Esc）；`useComposerStash.ts:92-134,189-275` 提示词暂存抽屉（含图片压缩、附件校验、24h 文件过期，见 `:511-539`） | Assay 的**图片字节放 IDB + 发出后只清理已发内容**是三者里最抗配额、最不丢源的方案，定时发送/发送到新会话也是独有；缺口是：草稿保存失败静默、无卸载 journal/三方合并、没有暂存抽屉、没有回答附件的草稿位。Orca 的失败可见性与卸载保护最完整；T3Code 的多标签合并与暂存体验最好 | 新增 `draftSaveError` 状态并在输入区显示可重试/可复制的“草稿未保存”徽标；pagehide/visibilitychange 时提交待写 IDB 事务并记录未确认元数据；参照 T3Code 以 baseline 合并其他窗口改动（按会话粒度）；暂存抽屉可先用现有 composer 内容实现“暂存并清空/恢复” | P1 |
| 5. 运行状态显示（thinking/working/waiting approval/idle、停止中、重连） | `RealThread.tsx:481-521` 每个工具/思考项的已用时长（运行中 Date.now-item.at，完成用 durationMs）；`:5152-5175` 首个条目前“正在思考…”占位；`:1893-1949` 回合结束后的耗时/状态/用量/思考/速率/请求次数；`:1423-1498` 配额限制卡（恢复时间、自动继续、重试、定时接管）；`core.ts:1059-1074` 侧栏统一状态：启动中/执行中/等你回答/本轮失败/已停止/已完成/空闲；`:4762-4778` 重连用于停止路径；**没有贯穿运行中的回合状态条，停止状态为局部 state** | `Orca:src/renderer/src/components/native-chat/conversation/turns/NativeChatWorkingStatus.tsx:47-83` 回合级“Working for X / Worked for X / Interrupted after X / Failed after X”，已结算时长优先取宿主记录（`use-native-chat-turn-status.ts:11-63`）；`messages/reasoning/NativeChatTurnActivityLine.tsx:31-43` Thinking / Working… / Stopping…，`:45-80` 限流/服务繁忙重试倒计时（含次数）；`NativeChatStructuredSession.tsx:318,374` 把 stopping 贯穿到转录与队列；停止状态持久绑定 turn（`structured-agent-session-stopping.ts:17-63`） | `T3Code:apps/web/src/components/chat/ComposerPrimaryActions.tsx:98-140,142-188` Stop pending / timedOut / landed 相位与按钮文案；`ComposerHeldSendBanner.tsx:12-26` 图片准备期显示“Sending once image is ready”并在 aria-live 播报；未见与 Orca 等价的回合级计时条（本次只核对主循环相关文件） | Assay 的逐项计时与回合统计已经很细，缺的是**一条权威的当前回合状态**（核心状态 + 已用时长 + 等待批准/停止中）+ 自动重试倒计时；并且 stopping 必须由宿主提供，才能跨切会话/重连一致。Orca 的“已结算时长优先宿主 + 实时时钟”可直接借鉴 | 复用 `chat-state` 的 activity / steerable / starting，增加 `activeTurn {state, startedAt, stopping, retry?}`；在转录尾部渲染回合状态行（tabular-nums）；把 `conversations.get` 的 stopping 纳入状态来源；在 `NoticeCard`/usageLimit 增加重试倒计时 | P2 |
| 6. 计划审批 / 请求回答（plan、question、approval） | `RequestDock.tsx:224-240` 问题回答的 picked/typed/step 为组件局部 state（切会话/重渲染即丢，无附件入口）；`:257-270` 多题一起提交，支持多选、自填、freeTextField；`:410-438` 多题页签与进度；`:714-861` 计划卡：执行模式选择、完整计划 `<pre>`、退回备注、Esc 停止、Enter 批准；`:985-1013` 数字选择/方向/左右切换请求、Esc 兜底；`RealThread.tsx:3054-3071` 问题上下文全文查看；`:1100+` 回执逐题列出选项与自填；**没有回答附件**，且答案草稿不持久化 | `Orca:src/renderer/src/components/native-chat/prompts/NativeChatApprovalCard.tsx:99-105,133`（计划审批保留完整卡片、Esc 可折叠/取消）、`:301-348` 计划全文 Markdown 渲染 + 计划文件路径；`prompts/NativeChatQuestionAttachments.tsx:10-38,43-99` 回答可附加文件/图片并可移除；`NativeChatStructuredSession.tsx:340-356` 问题卡挂接附件草稿存储；`prompts/use-native-chat-question-auto-advance.ts:5-15` 单选后延时自动跳到下一题 | `T3Code:apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx:133-148` 单选乐观选中 + 200ms 自动前进，`:154-180` 数字键选择（排除可编辑区/弹窗），`:228-263` 折叠、进度、可关闭问题；`usePendingThreadRequests.ts:82-98,130-186,193-217` 问题附件使用 composer 草稿 key，同时跟踪上传阻塞；`questionAttachments.ts:29-33` 回答草稿仅在内存（未持久化），`:35-50,53-80` 附件草稿 id/生命周期；`ComposerPendingApprovalActions.tsx:28-42,59-64` 默认 Cancel/Decline/Always allow/Approve 与更多选项菜单；`ProposedPlanCard.tsx:99-108,194-214,295-367` 长计划折叠、复制、下载、保存到工作区；`ComposerPrimaryActions.tsx:309-370` 问题模式把主按钮变成 Next/Submit 并与 Stop 并存 | Assay 的审批闭环（模式选择，计划退回可带修改意见）与键盘操作比 T3Code/Orca 更接近“一键继续干活”；**缺口**：回答没有附件、答案草稿与当前题号不持久化（切换会话容易丢正在填的答案）、计划全文只是 `<pre>` 不是 Markdown、无复制/导出/保存计划。T3Code 的回答附件与草稿联动、Orca 的完整计划卡值得抄 | 给每个 pending request/question 建草稿 key：保存 picked/typed/step/附件 id；输入区复用既有上传队列，未就绪时禁用提交；计划详情复用消息 Markdown 渲染并加复制/下载/保存；保留现有模式选择与退回备注 | P1 |
| 7. 会话阅读（长会话、搜索、跳转）与错误恢复 | 搜索：`conversation/chat-find.ts:19-42`（按消息数据计数，含折叠内容；`:42-79` CSS Custom Highlight 打亮），`RealThread.tsx:2393-2427` 打开时调用 core 全量 `searchChatItems`，`:4904-4960` 查找栏（1/N、前后、关闭），`:3854-3888` 命中在未加载历史时先按 id 取附近再滚动；长会话：`transcript-window.ts:10-20,94-128,140-211` 按轮次分块、6 块尾窗 + 6 块 overscan、带 key/offset 的滚动恢复；`:5207-5212` 只有“回到最新”；**无新消息分隔/未读提示；未展示搜索 truncated**；错误恢复：`RealThread.tsx:1675-1695` 改写并重发只传 text + restoreFiles（协议其实支持 images/references：`packages/protocol/src/rpc.ts:908-918`），`:1723-1737` 编辑框只有文本；`:4373-4444,4452-4476` 发送结果未知核对；`:3300-3340` core retryTurn；`:5179-5202` 失败重试/不兼容历史转新会话 | `Orca:src/renderer/src/components/native-chat/viewport/find/NativeChatFindBar.tsx:49-53` 显示“检索不完整/无结果/位置 N”、`:73-79` Enter 步进；宿主/折叠内容查找协同（`use-native-chat-find.ts` / `use-native-chat-host-find.ts`）；`viewport/new-rows/NativeChatNewRowsMarker.tsx:9-47` 离开底部期间新到的消息有“New”分隔线（仅用户输入清除），`:50-62` 读屏播报；`ProposedPlanCard` 等折叠内容配合查找展开（T3Code 同思路） | `T3Code:apps/web/src/components/chat/useThreadFind.ts:55-85,104-160` 服务端全量命中 + 本页迭代替换 + streaming 后刷新，`:76-85` 明确区分计数中 `complete === false`；`chatViewSend.ts:165-260` 改写并重发前先等待回退完成，恢复原文、mentions、附件和文件，附件超限先报错且不动草稿；`composerPromptHistory.ts:159-195` 召回时恢复上下文 mentions | Assay 的全量搜索与有界 DOM 已经很强；缺 Orca 的“新消息分隔线/未读感知”和搜索不完整提示；错误恢复上 T3Code 的改写重发会恢复附件/引用，Assay 即使协议/核心支持也只传文本，带图消息一改就丢图。Assay 的发送结果未知核对明显强于两者，应保留 | 阅读：在“离开底部”且收到新条目时插入“新消息”分隔（点击可定位、输入即消失）；`searchChatItems` 的 `truncated` 显示“结果过多，已截断”；错误恢复：rewind 进入编辑时把原消息的图片与 references 还原为可编辑草稿（不改动 core 参数），并处理音频/文件上限与等待回退完成提示 | P2 |

---

## 2. 可执行发现（按 体验收益 / 实现成本 排序）

> 收益/成本为产品判断；每条都附代码证据。同一主题的不同侧面合并为一条。

### F1. 停止结算窗口内允许先写、先发，由宿主持有并在结算后自动送出（P1，收益高 / 成本中）
- 现状证据：Assay 在 `conversation-service.ts:2816-2822` 对 `this.stopping.has(sessionId)` 直接抛 `chat-busy`；`chat-host.ts:711` 对 `sendQueued` 同样拒绝；前端 `RealThread.tsx:4351-4372` 失败后走 `restoreOptimisticDraft` 把草稿退回并显示错误；`stopping` 只是本地 state（`:4725`）。
- 对照：Orca 明确设计“Stopping 期间把发送/插队交给宿主持有直到结算”（`composer/native-chat-composer-types.ts:74-76`，`NativeChatStructuredSession.tsx:374,390` 同时禁用 steer/steerHead）。T3Code 用 `stopBlocksPromotion`（`QueuedRunsControl.tsx:133-138,224-225`）和停止相位机（`ComposerPrimaryActions.tsx:98-140,299-307`）避免用户输入丢失。
- 建议：core 新增 `holdUntilTurnSettled`（或扩展 queue 语义），停止中发送不报错、入队并标记 held；宿主在 turn settle / 进程退出事件后自动 release；前端乐观显示并可撤回；需要 [需运行态验证] 各 Agent 的 interrupt 路径是否进入 `stopping`（当前只有走 stopAfterCancel / force stop 的适配器会命中，普通 interrupt 可能不会）。

### F2. 输入框 ↑/↓ 召回历史发送（P1，收益高 / 成本低）
- 现状证据：`RealThread.tsx:5605-5672` 的 keydown 只处理触发菜单、建议、发送快捷键、steer-queued；`ArrowUp/ArrowDown` 仅在触发菜单内使用（`:5614-5623`）；无已发送提示词历史召回。
- 对照：Orca `Orca:src/renderer/src/components/native-chat/composer/editor/use-native-chat-composer-keydown.ts:182-209` 在草稿为空或光标位于视觉首/尾时用 ↑/↓ 步进历史，并恢复正文；T3Code `T3Code:apps/web/src/components/chat/composerPromptHistory.ts:44-79,159-195` 召回条目并恢复 thread/machine mentions，`T3Code:apps/web/src/components/chat/ChatComposer.tsx:2683-2714` 接入。
- 建议：从 `items` 的 user 消息或 core 日志维护每会话最近 N 条（含 references/quotes），草稿为空时 ↑ 进入召回、↑/↓ 切换、输入即退出；不覆盖未发送草稿（除非用户再次输入）。成本低于 1 人日。

### F3. 提问卡支持附件回答，并持久化“正在填写的答案”（P1，收益高 / 成本中）
- 现状证据：`RequestDock.tsx:224-240` 的 `step/picked/typed/typing` 都是局部 state；全文无 attach/upload/file 入口；`RealThread.tsx:3171-3172` 有 pending question 时只提示“先在上方回答问题”。
- 对照：Orca `Orca:src/renderer/src/components/native-chat/prompts/NativeChatQuestionAttachments.tsx:10-38,43-99` 回答可附带图片/文件，`Orca:src/renderer/src/components/native-chat/NativeChatStructuredSession.tsx:340-356` 接入附件草稿；T3Code `T3Code:apps/web/src/components/chat/usePendingThreadRequests.ts:82-98,130-186` 把每道题的附件绑定到 composer 草稿 key，并统计上传阻塞；`T3Code:apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx:133-148` 单选后 200ms 自动前进，`:154-180` 数字键。
- 建议：按 `requestId/questionId` 建立草稿记录（选择、自填、当前题号、附件 id），切换会话/重启后恢复；附件复用既有上传队列并在回执中显示；Agent 协议若不支持附件，则 UI 隐藏入口避免“看得见传不了”（[需运行态验证] 各 Agent 的 question response schema）。

### F4. 草稿保存失败可见 + 卸载补写 + 多标签合并（P1，收益中高 / 成本低到中）
- 现状证据：`composer-draft.ts:233-235` 写入异常被静默吞掉；`:250-258` 只有本地无未落盘修改时才采纳其他窗口草稿（没有合并）；只在 localStorage 的 pagehide 里 flush 文字，没有未确认元数据 journal。
- 对照：Orca `Orca:src/renderer/src/components/native-chat/drafts/native-chat-composer-draft-persistence.ts:118-136` 拒绝写入时标记 refused 并通知界面，`:152-191` 卸载/隐藏时 journal 未确认改动，`:259-300` BroadcastChannel 采纳；`Orca:src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx:301-303` 显示“草稿未保存”徽标。T3Code `T3Code:apps/web/src/composerDraftStore.ts:158-216` 用 baseline 做三方合并，`:248-252` beforeunload flush。
- 建议：给 `writeStored` 失败加状态与 composer 徽标（点击重试/复制全文）；pagehide 时同步把未落盘草稿写 journal（下次启动重放）；多窗口按会话对比 baseline 合并而不是整条覆盖。成本低，直接减少“草稿莫名没了”。

### F5. 当前回合状态条：Thinking / Working / Waiting approval / Stopping + 已用时长 + 自动重试倒计时（P2，收益中 / 成本中）
- 现状证据：Assay 逐项计时（`RealThread.tsx:481-521`）、首个条目前的“正在思考…”（`:5152-5175`）、回合结束统计（`:1893-1949`）、配额卡（`:1423-1498`），但运行中没有一个跨条目持续可见的回合状态；`stopping` 在组件本地。
- 对照：Orca `conversation/turns/NativeChatWorkingStatus.tsx:47-83` 回合级 Working/Worked/Interrupted/Failed + 时长，`use-native-chat-turn-status.ts:11-63` 已结算时长优先宿主；`messages/reasoning/NativeChatTurnActivityLine.tsx:31-43,45-80` 显示 Thinking/Working/Stopping 与“限流，X 秒后重试（1/3）”；T3Code 把停止相位显示在主按钮（`ComposerPrimaryActions.tsx:142-188`）。
- 建议：在转录尾部固定一行“回合状态”，数据取 core 的 `activity`/`starting`/`stopping`/`retry`；等待批准显示“等你回答/批准”；停止中显示“停止中 · 已等 Xs”；超时后重新可操作；断线时显示“重连中，最后已知：执行中”（[需运行态验证] core 是否已有 retry 元数据；Assay 的 usageLimit 仅有 resetsAt）。

### F6. 队列行状态与动作语义精细化（P2，收益中 / 成本低）
- 现状证据：Assay 队列行只显示“暂缓 · ”（`RealThread.tsx:5300`），行内“立即发送”在不可插话时直接禁用（`:5389-5397`），失败/暂停原因不落在行上；head 才能“中断并发送”（`:5265-5273`）。
- 对照：Orca `queue/NativeChatQueuedMessageCard.tsx:58-91` 用 returned/paused/sending 文案说明“Stopped before it was sent / Couldn't send，按 Send 重试 / Paused”，`:120-125,152-155,356-391` 每条动作按上下文显示 Steer / Send / Interrupt & send / Retry 并带快捷键。
- 建议：给 `ChatQueued` 增加/派生 `deliveryState`（waiting/held/paused/failed/sending）与原因；每行按状态渲染按钮文案与 tooltip，失败行可直接重试；不可 steer 的 Agent 在行内提供“中断并发送”而不是禁用“立即发送”。

### F7. 队列编辑租约与内联编辑（P2，收益中 / 成本中）
- 现状证据：Assay 取回编辑先撤回（`RealThread.tsx:4480-4530`，`chat-host.ts:642-656` 写 edit 记录），队列里该条立即消失，其他消息继续 drain；没有服务端租约防止“编辑期间被自动发走/别的客户端同时改”。
- 对照：Orca `main/native-chat/agent-session-journal/queued-messages/queued-message-edit-leases.ts:1-6,120-171` 120s 租约 + fingerprint/state 校验，租约期间阻塞自动发送，过期/行变化自动失效；`queue/NativeChatQueuedMessageCard.tsx:177-189` 原地编辑复用完整 composer。
- 建议：最小实现是给现有“取回编辑”加服务端编辑租约（或保持队列项但标记 editing 并让 drain 跳过）；进一步再实现行内编辑；这样刷新/多端时不会出现“输入框里正在改，队列已发出”的分叉。

### F8. 排队消息拖拽任意重排（P2，收益中 / 成本中）
- 现状证据：Assay 仅支持上移/下移一位（`RealThread.tsx:5334-5353`，core `conversation-service.ts:3014-3017` → `chat-queue.ts:36-45` 只接受 direction）。
- 对照：Orca `queue/use-structured-agent-session-queued-reorder.ts:12-41,58-137` 以 before/after 锚点移动，乐观预览、stale 检测、其他客户端发布覆盖预览；`NativeChatQueuedMessageCard.tsx:203-226` 拖拽插入线。T3Code 只有 Send now/编辑/取消，无重排，**这一点 Assay 已领先 T3Code**。
- 建议：协议增加 `beforeRef/afterRef`（保留旧 direction 兼容），前端用 pointer 拖拽 + 上下移双通道；提交时带队列 revision，冲突时回滚乐观顺序。

### F9. “发送前压缩”开关（P2，收益中 / 成本中，需能力检查）
- 现状证据：Assay 只有上下文用量圆环和 title（`RealThread.tsx:5973-5988`），无“本次发送前先压缩”的控制；`composer-options.ts` 也未暴露此类选项。
- 对照：T3Code `ComposerPrimaryActions.tsx:388-416,497-543`：有可压缩 token 时在主按钮旁显示 Compact 切换，文案随选择变“Compact and send / Keep full history”，并提示将压缩多少 tokens；Orca 主循环未见等价控制（走 Agent 自身命令）。
- 建议：若 core/Agent 支持 compact（如 Claude 的 `/compact` 或适配器压缩请求），在 composer 上下文圆环旁加“本次先压缩”开关并显示 tokens；发送时先 compact 再发；不支持时隐藏入口（[需运行态验证] 各 Agent 能力）。

### F10. 改写并重发恢复原消息附件与引用（P2，收益中 / 成本低）
- 现状证据：`RealThread.tsx:1675-1695` 的 `rewind` 只发送 `text` 与 `restoreFiles`；编辑 UI 只有 textarea（`:1723-1737`）。协议已支持 `images` 与 `references`（`packages/protocol/src/rpc.ts:908-918`），core `conversation-service.ts:1620` 也接收 `imageIds`，属于**前端能力没接上**。
- 对照：T3Code `chatViewSend.ts:165-260` 回退时把原消息的 prompt、mentions、attachments 一并恢复到 composer，先等待回退完成，附件超限/失败时不动草稿并给明确错误；Orca 的改写/回退流程同样保留上下文（`NativeChatStructuredSession.tsx:398` 的 rewrite 对话框宿主）。
- 建议：编辑消息时把原消息图片与 references 载入草稿（带去重/上限校验），提交 rewind 时带上 imageIds/references；先完成 rewind 再把编辑结果放回输入框或直接发送；失败保留原草稿。

### F11. 发送前多模型并行 fan-out（P2，收益中高 / 成本高）
- 现状证据：Assay 只有“发送到新会话”单目标（`RealThread.tsx:4045-4102`），一次请求只作用于一个会话/模型。
- 对照：T3Code `chatViewSend.ts:55-74` 按路由保存多模型选择与发送状态（跨 ChatView 重挂载保留），`:76-163` `startFanoutThread` 为每个模型创建独立线程，并用 `retryKey` 记录“结果未知”的线程，失败 toast 提供 Open thread / Allow retry 两步确认，避免重复建线程。
- 建议：先做“同一草稿 → 多选模型 → 各建新会话”的 cap 限制（2~4 个）与幂等 key；每个线程独立卡片展示状态/停止；失败时复用现有发送结果未知核对逻辑。成本高，放 P2 后段。

### F12. 提示词暂存抽屉（P2，收益中 / 成本中）
- 现状证据：Assay 草稿与单个会话绑定，没有“先存一段、去做别的、稍后恢复”的入口；`composer-draft.ts` 只有 per-conversation 存储。
- 对照：T3Code `useComposerStash.ts:92-134` 展示 stash 的保存/恢复/删除/移动排队消息到 stash，`:189-275` 恢复含图片、附件、引用校验；`ComposerStashMenu.tsx` 有抽屉键盘操作；`useComposerStash.ts:511-539` 对超限图片和 24 小时过期文件给明确提示。
- 建议：实现轻量 stash（上限如 20 条，存 localStorage 元数据 + 复用现有 IDB 图片存储），入口放 composer 工具栏或快捷键；恢复时走现有草稿校验与去重；暂存排队消息可作为第二阶段。

### F13. 长会话“新消息”分隔与查找截断提示（P2，收益中 / 成本低）
- 现状证据：Assay 离开底部只显示“回到最新”（`RealThread.tsx:5207-5212`）；查找栏固定显示 `i / N`（`:4931-4933`），core 返回的 `truncated` 未转成用户提示；未加载命中的跳转已有（`:3854-3888`）。
- 对照：Orca `viewport/new-rows/NativeChatNewRowsMarker.tsx:9-47` 离开底部期间新消息插入“New”分隔线，用户输入才清除，`:50-62` 给读屏播报；`viewport/find/NativeChatFindBar.tsx:49-53` 显示“Chat search incomplete / No results / N”。T3Code `useThreadFind.ts:76-85` 区分 `complete === false` 的计数中状态。
- 建议：记录离开底部时的最后一条 id，新条目到达在边界插入不可点击的“新消息”分隔；查找栏在 `truncated` 时显示“结果过多，仅显示前 N 条”；把“回到最新”做成带新消息计数的按钮。

---

## 3. 可直接借鉴（照抄级）的 3 条最佳实践

1. **Orca：发送键即状态机 + 修饰键预览 + 双击防护**
   - `Orca:src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx:125-167,191-209`：`stops = isWorking && !hasDraft`，有草稿时主按钮发消息；按住修饰键时按钮/标签切换为 Queue / Steer / Interrupt & send；`event.detail > 1` 忽略双击第二下，避免“发送变成停止”或反过来。
   - 配套：`composer/editor/use-native-chat-composer-keydown.ts:158-180` 让 Cmd/Ctrl+Enter 执行与默认相反的动作，Cmd/Ctrl+Shift+Enter 操作队首。
   - 落地：把 Assay 现有 `send-ways.ts` 与 `RealThread.tsx:5992-6054` 的静态三按钮，升级为同一套“主按钮 + 按住修饰键预览”，并加双击防护。

2. **T3Code：停止按钮相位机（pending → timedOut → landed）**
   - `T3Code:apps/web/src/components/chat/ComposerPrimaryActions.tsx:98-140,142-188,299-307`：点下 Stop 立刻进入 pending 并禁用，10s 未确认转为 timedOut 重新可点，停止落地后 500ms 内对新出现的发送/提交动作加点击保护；pending/timedOut 期间 Stop 按钮与新输入发送并存。
   - 落地：给 Assay 的 `stopOnEscape` 加同样的相位与 `aria-live` 文案；与现有的“第二次点击升级 force stop”合并为明确状态：超时重试与强制终止分开提示，避免用户不知道第二次点击会杀进程。

3. **Orca：队列编辑租约 + 任意锚点移动（配套 T3Code 的三方草稿合并）**
   - `Orca:src/main/native-chat/agent-session-journal/queued-messages/queued-message-edit-leases.ts:1-6,120-171,249-257`：120s 租约、fingerprint/state 复核、过期自动失效；`queue/use-structured-agent-session-queued-reorder.ts:12-41,58-137`：before/after 锚点 + 乐观预览 + 过期预览丢弃。
   - 配套：`T3Code:apps/web/src/composerDraftStore.ts:158-216` 的 baseline 合并可直接搬到 Assay 的多窗口草稿。
   - 落地：先做服务端编辑租约（改动最小，防竞态），再做锚点移动 API 与拖拽 UI。

---

## 4. Assay 已领先、应保持的 2 个点

1. **每会话草稿完整性与“只清理已发内容”**
   - `packages/desktop/src/renderer-next/src/conversation/composer-draft.ts:1-3,403-440,524-565,589-615`：文字/引用/光标进 localStorage，图片字节进 IndexedDB 并有 revision 防“清空后又被贴回”；发送被接受后只移除这条消息自己的正文/引用/图片，发送期间用户新写/新贴的内容留下。
   - 对比：T3Code 把图片作为 dataUrl 放进 localStorage（`composerDraftStore.ts:254-261`），受配额约束；Orca 草稿只保存路径引用并把不可持久化的粘贴降级为不可用名（`native-chat-composer-draft-persistence.ts:72-87`）。Assay 的抗配额、抗源文件消失能力更强。**建议保持 IDB 方案，只补“保存失败可见 + 落盘保护”，不要退回 localStorage 存图片。**

2. **发送幂等/结果未知核对 + 同轮二次升级的强杀流程**
   - 前端：`RealThread.tsx:4229-4235` 同内容复用同一 ref/attempt，`:4407-4444` 结果未知时先按 ref 查回执，不自动重发；`:4452-4476` 明确的“检查状态/作为新消息”操作；core：`chat-host.ts:563-570` 按 ref 去重、`conversation-service.ts:2906-2914,2916-2930` 跨 stage 查回执，`rpc-handlers.ts:1206-1220` 接入；停止侧：`core.ts:16-22,966-985` 先 interrupt 带定向 turnKey，再在预算内升级 force，`conversation-service.ts:3572-3622` SIGTERM 宽限后 force kill。
   - 这是 T3Code/Orca 都没有同时具备的“低重复风险 + 可强杀不卡死”闭环（T3Code 有不确定线程与停止相位，Orca 有停止回执，但 Assay 的 UI 级核对按钮 + 二次强杀组合更完整）。**建议保持，并在 F1/F5 改造时把这些状态迁到宿主，不要减弱现有预算与幂等语义。**

---

## 5. 证据等级与运行态待验证项

### 代码直接证实
- Assay 停止中发送会被 `stopping.has(sessionId)` / `maySendQueued` 拒绝并丢回草稿（`conversation-service.ts:2816-2822`、`chat-host.ts:711`、`RealThread.tsx:4373-4392`）。
- Assay 无 ↑/↓ 历史召回（`RealThread.tsx:5605-5672` 的按键分支穷举）。
- Assay 问题回答无附件入口（`RequestDock.tsx` 全文无 attach/upload/file；回答状态为局部 useState，`:224-240`）。
- Assay 草稿写失败被静默吞掉（`composer-draft.ts:233-235`）；多窗口不做合并（`:250-258`）。
- Assay 改写重发不传 images/references（`RealThread.tsx:1683-1689`），而协议允许（`rpc.ts:908-918`）。
- Orca 队列编辑租约、拖拽锚点、草稿 refused/journal、宿主派生 stopping、停止回执/未确认提示、计划 Markdown + 文件路径、回答附件（对应上文行号）。
- T3Code 停止相位机（10s + 500ms）、队列 Send now / 编辑恢复、草稿三方合并与 dataUrl 图片、改写恢复附件/mentions、计划卡折叠/导出、问题附件草稿与 200ms 自动前进、提示词暂存、多模型 fan-in/fan-out（对应上文行号）。
- T3Code 的回答草稿 `usePendingUserInputAnswers` 为内存 zustand（`questionAttachments.ts:29-33`），未持久化；问题附件走 composerDraftStore 持久化草稿。

### 需要运行态验证
1. **停止中发送是否真的触发 `stopping` 分支**：不同 Agent 的 interrupt 可能由驱动直接完成（不走 stopAfterCancel/force stop），此时 `conversation-service.ts:2819` 不命中，需按 Claude/Codex/OpenCode 等适配器分别验证。
2. **“发送前压缩”能力**：Assay core/各 Agent 是否有可用 compact 请求及权限影响，需要在运行态确认后再加 UI（F9）。
3. **问题回答附件**：各 Agent 的 question/request 回答结构是否接受文件/图片附件，需逐个适配器验证（F3）。
4. **停止相位时序**：Orca/T3Code 的 10s/500ms/200ms 只是源码常量；真实网络/进程延迟下的表现以及和 Assay 15s/30s 预算的匹配需要在运行态测量。
5. **搜索 truncated 与长会话**：`searchChatItems` 返回的 `truncated` 是否在真实数据上出现，以及新消息分隔线在滚动锚点/虚拟化下的定位，需运行态验证（F13）。
6. **多模型 fan-out 与队列拖拽**：线程创建时间、并发上限、拖拽在触屏/窄列下的命中与滚动冲突，需原型验证（F8/F11）。

## Orca 增量核对

2026-12-16 再次获取远端 main，快照为 `64978d6ca`（提交日期 2026-12-15）。原表行号保留 `fb08e2baf` 基线。两次快照之间，`NativeChatComposerPane.tsx` 将发送意图传给 send，`use-native-chat-composer-edit-session.ts` 注册听写目标时增加草稿作用域。由此补充两项验收场景，分别是修饰键发送时意图保持一致，以及切会话后迟到输入不能写到其他草稿。已核对上述文件差异，未对新版 Orca 做全量运行测评。参考仓库仅更新远端跟踪引用，保留本机分支和改动。T3Code 仍按无 Git 元数据的本地 0.1.13 快照对照。
