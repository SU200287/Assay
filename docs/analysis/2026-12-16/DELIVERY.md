# Assay 体验审查与实施交付记录

> 日期：2026-12-16。范围为当前工作区首轮会话输入主循环、优先修复项和部分差异化能力。此前工作区已有大量未提交内容，本记录对应这轮新增与核验的范围，不代表对整个产品完成全面审计。

## 执行顺序

| 顺序 | 阶段 | 做法与状态 |
|---|---|---|
| 1 | 主循环止血 | 先处理停止反馈、停止中发送、队列中断、委派取消和消息内容保留。已实现并完成类型检查、定向测试和隔离浏览器冒烟。真实 Agent 退出时延仍待验证。 |
| 2 | 输入与恢复 | 处理历史召回、问题草稿、权限轮询上限、结果未知提示和环境诊断。代码已实现，局部测试/类型检查通过；重启恢复、localStorage 被禁用等场景未完成端到端验证。 |
| 3 | 状态可见性 | 加入回合进度、队列原因、离底未读、查找截断提示。属于部分实现，尚未完成读屏、长会话分页和多客户端竞态的人工验收。 |
| 4 | 差异化闭环 | 实施本机复验清单、脱敏摘要、交接历史裁剪、本机服务链接跳转和后台工具控制。属于可用的首版子集，不能等同原 backlog 的完整目标。 |
| 5 | 回归与交付 | 执行 typecheck、build、定向测试及浏览器冒烟。全仓测试有失败，明细见下方。 |

## Backlog 逐项状态

状态含义：**已实现（待目标环境验收）**表示对应代码与局部验证已完成，但尚不能证明所有原始验收条件通过；**部分实现**表示原 Backlog 的关键目标仍缺失；**未实施**表示当前工作区未发现这轮落地证据。

| 项目 | 当前状态 | 已做内容 | 对原验收目标的差距 |
|---|---|---|---|
| T1 停止回合 | 已实现（待目标环境验收） | 按会话/进程/回合隔离停止状态；等待终态；超时提供重试和显式强停；避免连按强停。 | 没有真实 Agent 下的 100ms 多机型统计；强停为用户主动选择，未自动升级；状态不跨应用重启持久化。 |
| T2 有草稿时停止 | 已实现 | 运行中有草稿仍可停止，输入保留。 | 实机及辅助技术验证待做。 |
| T3 停止中发送 | 部分实现 | 单条本地草稿等待同一进程空闲，可撤回，30 秒超时保留草稿；防止切会话、换轮或断线后的迟到发送。 | 未使用 core 持久队列；只允许一条；图片/已有队列/审批不自动等待。浏览器已覆盖撤回、编辑、替换进程和单次发送。 |
| T4 中断并发送 | 已实现（待 Agent 验收） | RPC 有 6.5 秒上限，确认结算并校验会话和目标回合后才提交。 | 真实 Provider 的中断/启动行为仍待覆盖。 |
| T5 委派取消 | 部分实现 | 带回合标识的中断先通知父回合，再并行停止进入该操作快照的子任务；新增慢子任务隔离测试。 | 同轮已封住回传的委派允许强停跳过重复取消。无目标、团队取消和多项失败恢复仍需集成验证。 |
| T6 草稿可靠性 | 部分实现 | 草稿存储失败有提示、重试、复制；保留图片现有 IDB 路径。 | Chrome 已覆盖模拟配额写满、重试和刷新恢复。未实现独立的卸载日志，仍需验证禁用存储和桌面重启。 |
| T7 历史召回 | 部分实现 | 空输入框方向键召回已加载的文字用户消息和 references，跳过未送达、带图消息。 | quotes 未完整恢复；历史分页之外的更早消息不可召回；输入法和读屏人工验证待做。 |
| T8 改写并重发 | 部分实现 | 编辑原消息时保留有效图片 ID 和 references。 | 不支持图片时的分叉/新消息替代路径与上传过期场景还需验收。 |
| T9 `/plan` 恢复 | 已实现（待运行验收） | 权限恢复轮询增加 10 分钟上限，并按回合状态恢复。 | 暂无长期卡住回合的运行验收。 |
| T10 问题/计划草稿 | 部分实现 | 选择、自填、题号及计划意见按会话、阶段和请求保存。计划支持 Markdown、复制和导出。 | 附件协议和跨重启全流程尚未验收。 |
| T11 回合状态 | 部分实现 | 显示运行状态、阶段和已用时间。 | 尚无重试倒计时和统一的 core 状态事件；状态来源混合会话通知及条目推断。 |
| T12 队列行状态 | 部分实现 | 展示队列等待原因和基础编辑/操作保护。 | 编辑租约与跨客户端防重复机制未实现。 |
| T13 未读/查找 | 部分实现 | 离底计数、分隔线、首条定位、状态播报、查找截断提示。 | 真实读屏和窗口分页尚未综合验收，未读只看已载入条目。 |
| T14 未知发送结果 | 已实现（待界面验收） | 文案引导核对已发送状态，并提醒重发可能重复。 | 需本机断连/恢复手动确认文案和恢复路径。 |
| T15 环境医生 | 部分实现 | 将启动错误映射为固定脱敏建议，用户确认后可请求复验，并在本机记录最近十次复验的时间和服务状态。 | 不保存原始日志，尚未关联具体修复回合。服务就绪不等于页面验收通过。 |
| T16 复验门禁 | 部分实现 | 本机标注清单按会话存储；重读当前 turn evidence，检查完成/过期/检查退出码及未核标注；人工通过前不宣称自动成功。 | 未接入 core 任务状态门禁，清单不进入 Agent 上下文；会话隔离、损坏存储及核对测试通过。 |
| T17 预算化交接 | 部分实现 | 按字符预算优先保留首条用户要求、未完成项和近期消息，按原序标注省略与序号。 | 字符数不是目标模型 token 预算；无 manifest、固定约束、历史查询句柄。 |
| T18 服务列表/本机链接 | 部分实现 | 本机回环 URL 可交给会话浏览器，外站等仍走原路径。 | 端口面板默认按会话归属过滤并可切换全部列表，浏览器权限、登录回调和 IPv6 行为需实机验证。 |
| T19 离线证据导出 | 部分实现 | 支持脱敏 Markdown 与离线 HTML 摘要。 | 没有 ZIP/完整任务包；不会包含截图、日志或逐文件证据，且刻意限制敏感数据。 |
| T20 后台任务条 | 部分实现 | 将运行中的后台工具聚合展示，可用既有 RPC 停止支持停止的项。 | 终端、环境、委派尚未统一进同一控制面。 |

## 本轮产品结论

优先把差异化集中到“本机环境执行后可复验、可交接、出错可恢复”，避免和 Orca/T3Code 比较面板或功能数量。当前已落地的局部基础包括复验清单、脱敏摘要和历史裁剪；它们尚不足以形成完整验收门禁。下一步产品顺序建议为：

1. 完成 B1 停止、停止中发送及草稿持久化的真实 Agent 和断连验收。
2. 继续 B2 会话呈现与恢复实机验收，重点检查长会话分页、流式状态、重连、错误重试和证据卡。
3. 复验清单存储测试和服务复验历史已补，用真实项目走通“失败—修复—复验”。
4. 按产品报告第 7 节的风险顺序逐块完成实机验收。

产品体验问题、缺陷基线、竞品功能评分分别见 [PM 报告](./PM-REPORT.md)、[QA 报告](./QA-REPORT.md)、[竞品调研](./RESEARCH-REPORT.md)。竞品报告记录了来源与时效边界，未经重新核实的版本信息不作为当前最新事实。

## 验证结果与限制

- 停止按钮 DOM 状态隔离浏览器冒烟：点击到属性变化的独立样本为 **3.8、4.9、5.6、6.2、6.5 ms**。真实聊天组件配合模拟 core 验证有草稿停止、连续 Esc 去重、显式强停、撤回、编辑、进程替换和空闲后只发送一次。图片上传冒烟也已通过。这些为桌面浏览器样本，不等于渲染帧 P95 或真实 Agent 退出时延。
- `pnpm typecheck`：已通过，6 个 workspace 类型检查完成。
- `pnpm build`：已通过。Vite 对多个超过 500 kB 的压缩 chunk 发出既有/当前体积警告；本轮未做拆包优化。
- 新界面 renderer-next 全部 103 个文件、705 项通过。停止、中断、取消及交接定向回归为 3 个文件、55 项通过、184 项按表达式过滤。另有交接、原始附件上传、复验等交叉批次，结果不累加。
- 全仓测试由人工中止，未取得 Vitest 最终汇总。中止前至少 28 个文件报告 109 项失败，运行跨越多批改动，不能代表最终代码完整回归。另以单线程定向复跑 `conversation-service.test.ts` 的 4 个失败用例，Git 提交/推送范围、打开会话 setup、跨项目 worktree、选择分支 4 项均通过。
- 委派专项全文件历史结果为 74 项中 70 通过、4 失败，并伴随 28 个异步错误。核对失败后确认两项用例在同一父会话同时保留 2 个开放委派时又请求第 3 项，属于现存限制的测试前置冲突，而非并行限额回归。已将这两项改为遵守每会话上限，并使用另一会话覆盖同一项目的目录隔离与排队；另显式断言第 3 项返回 `agent-call-limit`。更新后两轮委派文件单线程回归均为 **74/74 通过**，均未再次报告未处理错误。工作目录相关的两项在调整测试前已单独复跑通过，异步错误和间歇失败的根因仍待确认。
- 全仓报告还包括 Windows 临时目录 EBUSY、等待超时、团队权限模式和 Git 失败。它们不应统一归因为环境问题，其余根因仍需逐项确认。没有放宽产品限制或删除断言。
- 看板批量停止的入口和确认按钮已明确写出「停止并放弃」。最后一次聚焦回归覆盖看板、环境复验和停止控制，4 个文件 15 项通过。
- 隔离 Chrome 实测模拟 localStorage 写满、修复存储、重试、刷新，以及防抖周期内立即刷新；失败时输入仍可见，重试后和重载后草稿均恢复。此测试只模拟存储异常，不验证真实 Electron 关窗事件时操作系统的页面销毁时序。
- 真实 Agent 进程退出时延、真实 Electron 重启、多个 Agent Provider、手机/辅助技术、跨客户端队列和真实项目环境医生均未完整验收。
- 工作区仍有大量其他未提交改动。本轮没有提交、发布、同步远端代码或改变既有并行委派上限。

## 全仓测试中止前的失败分布

以下为命令 `pnpm test --maxWorkers=3 --testTimeout=45000 --hookTimeout=45000` 输出的分文件统计。失败用例数不能直接当作独立产品缺陷数。优先在隔离目录逐个复跑任务、团队和 Git 文件，记录首次失败时的断言与清理错误，再检查平台适配。用 `pnpm exec vitest run 文件路径 --maxWorkers=1 --testTimeout=45000 --hookTimeout=45000` 单独复跑表中任一文件。

| 测试文件 | 报告失败数 |
|---|---:|
| `packages/core/src/task-service.test.ts` | 26 |
| `packages/core/src/git-service.test.ts` | 23 |
| `packages/core/src/squad-service.test.ts` | 7 |
| `packages/core/src/pull-request-service.test.ts` | 7 |
| `packages/core/src/squad-call-service.test.ts` | 5 |
| `packages/core/src/agents/workbuddy/workbuddy-account-home.test.ts` | 5 |
| `packages/core/src/conversation-service.test.ts` | 4 |
| `packages/core/src/agents/zcode/zcode-conversation.test.ts` | 3 |
| `packages/core/src/conversation-command.test.ts` | 3 |
| `packages/core/src/pull-request-review-guide-service.test.ts` | 3 |
| `packages/core/src/chat-settings.test.ts` | 2 |
| `packages/core/src/conversation-previews.test.ts` | 2 |
| `packages/core/src/agents/codex/codex-visualizations.test.ts` | 2 |
| `packages/core/src/delegation-scope.test.ts` | 2 |
| `packages/core/src/agents/opencode/opencode-rewind.test.ts` | 2 |
| `packages/core/src/worktree-service.test.ts` | 1 |
| `packages/core/src/source-investigation-service.test.ts` | 1 |
| `packages/core/src/skills-library.test.ts` | 1 |
| `packages/core/src/agents/workbuddy/workbuddy-plugins.test.ts` | 1 |
| `packages/core/src/agents/omp/omp-extension.test.ts` | 1 |
| `packages/core/src/agents/trae/trae-account.test.ts` | 1 |
| `packages/desktop/src/renderer/src/components/InstalledAgentsSettings.test.ts` | 1 |
| `packages/core/src/agents/zcode/zcode-cli.test.ts` | 1 |
| `packages/core/src/mcp-server.test.ts` | 1 |
| `packages/core/src/agents/trae/trae-cli.test.ts` | 1 |
| `packages/desktop/src/renderer/src/port-state.test.ts` | 1 |
| `packages/core/src/conversation-changes.test.ts` | 1 |
| `packages/core/src/agents/antigravity/antigravity-login-lifecycle.test.ts` | 1 |

## 静态复核

- 仅当适配器提供完整目标时，中断才同时绑定会话、session 和 `interruptTurnKey`，重连期间重新确认目标，避免迟到操作转向新回合。
- 停止中发送在空闲通知前不会提交；草稿变更、断线、session 变化和超时均阻止自动发送并保留草稿。
- 复验记录仅写当前本机存储，核对时重新请求 evidence，并拒绝过期、未完成或检查失败的回合。它仍是 UI 人工确认，不能据此改变任务完成状态。
- 交接预算按字符计算，不能等同 token；离线 HTML/Markdown 摘要明确排除命令、路径、日志和截图。
- 本记录的状态以代码静态检查及列明的测试为准。未列为通过的边界保持待验证，不据 UI 提示推断后台动作成功。

> 独立复核（2026-12-16）：见 [REVIEW-AFTER-FIX.md](./REVIEW-AFTER-FIX.md)。复核确认了上述大部分落地项，并指出两处关键残留：T1 的强制停止只对有 `interruptTurnKey` 的 Codex 可用（Claude/DSH 无强停入口），T5 的并行委派取消只覆盖带 target 的中断路径（无 target 仍先串行取消委派再中断主回合）。
