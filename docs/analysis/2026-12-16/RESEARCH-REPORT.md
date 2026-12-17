# Assay 2026 新功能调研报告

> 日期：2026-12-16（Asia/Shanghai）
> 产品：Assay（本地桌面 AI Agent 工作台，代码目录 `E:\代码\Orca\Workbench`，自用 + 同事朋友）
> 主题：2026 年其他桌面 Agent 工作台、Agent/IDE/CLI 平台、模型路由与用量平台中，值得接入 Assay 的新功能
> 本文记录调研阶段的候选建议。后续实现范围及验证状态见 [交付记录](./DELIVERY.md)。

## 1. 调研范围、日期与方法

- **时间窗**：2026-12-16 当天联网检索；优先采用 2026-11 至 2026-12 的官方 changelog、release notes、官方文档。个别平台（Warp、Conductor 早期条目）用 2026 年内仍有效的官方文章/更新日志补足能力背景。
- **对象**：16 个平台/产品，覆盖三类：桌面 Agent 工作台（Orca、T3 Code、Conductor、Vibe Kanban、OpenHands）、Agent/IDE/CLI（Codex App、Cursor、Claude Code、Factory、Devin、Warp、Zed、Cline）、用量/路由平台（Omnara、OpenRouter、LiteLLM）。
- **方法**：
  1. 联网搜索官方 changelog/release/docs，并抓取正文核对能力描述。
  2. 把能力与 Assay 本地文档、核心服务代码做对照，剔除 Assay 已具备或只差包装的点。
  3. 只保留能在 Assay 已有模块上落地、且对“环境闭环 + 人工接管”有直接或间接价值的候选。
- **取证标记**：正文明确写出“未核实”的细节，是抓取页面被导航/正文截断或只拿到官方检索摘要的部分；平台功能方向以官方发布说明标题和摘要为准，不用二手博客推断。完整取证边界见第 6 节。

## 2. 平台一览表

| 平台 | 类型 | 值得注意的功能（2026） | 来源 URL |
|---|---|---|---|
| Orca（stablyAI） | 桌面 Agent 工作台（ADE） | 多 worktree 并行、Chat UI 与原始终端互换、worker 编排；内置浏览器含历史、按项目 profile、站点权限、Agent 浏览实时视图与可操作审批卡；手机同步、Bots、远程主机 | [v1.4.241](https://github.com/stablyai/orca/releases/tag/v1.4.241)、[v1.4.311](https://github.com/stablyai/orca/releases/tag/v1.4.311)、[README](https://github.com/stablyai/orca) |
| T3 Code | 桌面/Web/手机 Agent 控制面 | thread + worktree；内置浏览器支持元素标注、录屏、profile/登录态导入、`preview_*` 工具与 Take control；终端 localhost 链接直接进线程浏览器；portable handoff；PR stacks；`t3.json` actions | [Built-in browser](https://t3.codes/docs/browser)、[Portable handoffs](https://t3.codes/docs/portable-handoffs)、[2026-12-16 nightly](https://github.com/pingdotgg/t3code/releases/tag/v0.1.17-nightly.20261216.6303) |
| Conductor（from Meta） | 桌面/云 Agent 工作台 | 多仓库 workspace、setup/run/archive scripts、端口转发与预览；Artifacts 发布与页面元素评论；Usage 页面；用量限额自动续跑；可分享 loadout；Agent 创建和管理本地 workspace | [0.101 多仓库](https://www.conductor.build/changelog/0.101.0-multi-repo-workspaces)、[0.100 Artifacts](https://www.conductor.build/changelog/0.100.0-artifact-publishing-and-commenting)、[0.99 自动续跑](https://www.conductor.build/changelog/0.99.0-auto-resume-for-claude-code-and-codex)、[0.98 Usage](https://www.conductor.build/changelog/0.98.0-see-where-your-usage-goes)、[0.95 Agent 管 workspace](https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces) |
| Vibe Kanban | 任务看板/工作区 | 多仓库、多 Agent 会话并行；集成预览浏览器，支持配置 dev server script、设备模式、组件 inspect、DevTools | [Workspaces](https://vibekanban.com/docs/workspaces/index)、[Browser Testing](https://vibekanban.com/docs/browser-testing) |
| Codex App | 桌面 Agent App | worktree；早期应用内浏览器可打开本地/公开且无需登录的页面，直接在渲染页面上评论并让 Codex 按页面级反馈修改；Windows 支持；diff batches 保留审阅状态 | [官方 changelog](https://learn.chatgpt.com/docs/changelog?type=codex-app) |
| Cursor | Agent IDE/云 Agent 平台 | 云 Agent 在 Slack/Teams/GitHub/Linear/Jira 支持多人 steering 与线程内权限；按 steering 用户计费与归属；实时语音对话；云环境/Canvases；Agent SDK（agents as code、eval、channel） | [Changelog](https://cursor.com/changelog) |
| Claude Code | CLI/Agent 平台 | 2.1.348：`UserPromptSubmit` hook 可带附件；Code Mode、Remote Control、MCP tasks、Artifacts 发布与搜索；插件/技能与 marketplace；用量与 OTel 数据；账户切换前提示 | [官方 changelog](https://code.claude.com/docs/en/changelog) |
| Factory Droid | CLI + Desktop Agent | 权限请求携带写入风险等级；Finish setup 检查清单；审计事件记录源 IP/API Key；Office/PDF 文件编辑；Copy Session Link；sandbox 环境；session 分享 | [Full Changelog](https://docs.factory.com/changelog/release-notes) |
| Devin | 云端软件工程 Agent | 浏览器预览与 visual editing；堆叠 PR；浏览器工具处理原生对话框、文件选择、导航保护和焦点恢复，更接近真人操作 | [2026 Release Notes](https://docs.devinenterprise.com/zh/release-notes/2026)、[浏览器预览](https://docs.devinenterprise.com/zh/work-with-devin/browser-previews) |
| Warp | Agent 终端 | Universal Agent Support：垂直标签、统一通知中心、把 inline code review 评论发送给正在运行的第三方 Agent、把选中代码作为上下文、远程控制 CLI 会话 | [官方博客](https://www.warp.dev/blog/universal-agent-support-level-up-coding-agent-warp) |
| Zed | 编辑器/Agent 客户端 | ACP 多 Agent、线程导入、线程导出 Markdown、Agent 终端输出字节上限、Git 分块审阅；终端输出可在编辑器打开 | [1.33.0](https://zed.dev/releases/preview/1.33.0)、[1.11.0](https://zed.dev/releases/preview/1.11.0) |
| Cline | VS Code / CLI / Desktop | Cline Desktop 面向 open-weight 模型；可导入 Claude Code/Codex 会话继续；定时任务；Marketplace 聚合 skills、MCP、plugins；Web Search；SSH 远程；本地模型 | [Cline Desktop 文档](https://docs.cline.bot/usage/cline-desktop.md)、[CLI v3.0.62](https://github.com/cline/cline/releases/tag/cli-v3.0.62) |
| OpenHands | Agent Canvas 工作台 | 统一管理会话、文件、终端、模型、后端和自动化；本机/Docker/VM/Modal/Cloud 后端；Agent Profiles、Plugins、Critic、ACP Agents、Apps（Beta） | [Agent Canvas Overview](https://docs.openhands.dev/openhands/usage/agent-canvas/overview) |
| Omnara | Agent 平台/编排 | Code mode（命令直接调用工具）、按组织/项目/Profile/Agent 的花费预算、每轮 OpenTelemetry trace、subagents、deferred tools、大于 50 KiB 的工具结果落文件、memory stores、后台进程通知、agent 间消息 | [Changelog](https://docs.omnara.com/changelog) |
| OpenRouter | 多模型路由/网关 | Auto 与 Auto Code 路由；路由池受 guardrails、ZDR、provider 限制、模型白名单、BYOK 约束；路由元数据与决策解释；缓存感知地切换模型/推理强度 | [Auto / Auto Code 公告](https://openrouter.ai/blog/announcements/auto-and-auto-code-routers) |
| LiteLLM | 模型网关/用量平台 | LTS 1.108：预算与花费追踪、fallback 访问控制、token 计数校验、Usage Errors、OpenTelemetry、MCP Gateway、共享 Azure PTU 配额 | [v1.108.0 Release Notes](https://docs.litellm.ai/release_notes/v1.108.0/v1-108-0) |

### 2.1 Assay 现有基线（只列与候选直接相关的已核对现状）

- **环境**：`app-environment-service.ts` 已按会话启动/恢复 dev server，探测端口并把 URL 交给 Agent；`project-config.ts` 已支持 `copy`、`setup`、`check`、`dev`、`url`、`ready`、`env`，首次运行需信任命令哈希。`setup` 失败不会阻止启动，失败输出末尾会附在第一条消息里；**缺一个可见、可重复的修复与复验状态机**。
- **浏览器**：已具备 Agent 浏览器工具、站点确认、站点白名单、端口面板、按会话归属标签页、人工接管后 Agent 等待、页面标注后插入输入框、截图和证据卡。**缺项目级 profile/登录态导入、录屏证据、结构化复验门禁**。
- **证据**：`turn-evidence.ts` 已记录本轮文件、检查、浏览器截图和陈旧状态；`TurnEvidenceCard.tsx` 只读汇总，没有“未解决项/销项/豁免”模型。
- **交接**：`conversation-handoff.ts` 的 `buildHandoff` 已有“给下一个 Agent”的文本模板，但会把移交以来的可见消息全量拼入，未做 token 预算，也没有原文回查句柄。
- **用量/审批**：已有 7/30/90 天用量账本、额度预测、多账号换号与用量限额自动续跑；`RequestDock.tsx` 已支持 allow / allowForSession / deny 与问题回答。**未检索到按任务的硬性花费预算，也未看到审批请求的风险标签**。
- **工程化**：Agent profiles、技能库、MCP 导入、项目配置、team/delegation、MCP history/environment/browser tools 都已存在，但分别存储；没有统一的“可分享配方”导出/导入。

## 3. 候选功能池（16 项）

> 成本口径：**S** = 少量既有模块的小改；**M** = 跨 core/desktop/protocol，有新增状态、迁移或测试；**L** = 新子系统或长期运维。
> 优先级：**P0** = 本轮推荐 Top 3；**P1** = 值得排入下一批；**P2** = 观察/暂缓。

| 编号 | 功能 | 代表产品 | 成本 | 建议 |
|---|---|---|---|---|
| F01 | 复验门禁：页面批注变成可销项清单 | Codex App、Conductor、Warp、T3 Code | M | P0 |
| F02 | 环境医生：setup/dev 失败一键修复并复验 | Conductor、Factory、Vibe Kanban | M | P0 |
| F03 | 多服务运行编排（services[]） | Conductor、T3 Code、Vibe Kanban | L | P1 |
| F04 | 预算化交接包（可回查原文） | T3 Code | M | P0 |
| F05 | 浏览器操作录屏证据 | T3 Code | M | P1 |
| F06 | 项目级浏览器 Profile 与登录态导入 | T3 Code、Orca | M | P1 |
| F07 | 审批风险标签与范围化放行 | Factory、Orca | M | P1 |
| F08 | 任务级花费预算护栏 | Omnara、Conductor、LiteLLM | M | P1 |
| F09 | 线程内开发服务列表与终端链接接管 | T3 Code、Conductor | S | P1 |
| F10 | 可分享的 Assay 配方包 | Conductor、Cline、Claude Code | M | P2 |
| F11 | 离线证据包导出 | Conductor、Claude Code | S | P2 |
| F12 | 后台任务条（统一可见、可停） | Conductor | S | P1 |
| F13 | 大工具结果落文件并可分页读取 | Omnara | S | P2 |
| F14 | 延迟加载工具与工具搜索 | Omnara | M | P2 |
| F15 | 工作台控制面：外部 Agent 创建 workspace/环境/浏览器 | Conductor | M | P2 |
| F16 | 本地 Turn Trace / 诊断导出 | Omnara、Claude Code | M | P2 |

### F01 复验门禁（页面批注 → 清单 → 逐项证据销项）

- **代表产品**：Codex App 在渲染页面上评论并让 Agent 修改；Conductor Artifact 点击元素写评论后进入聊天框；Warp 将 inline code review 评论发给运行中的 Agent；T3 支持元素标注、区域标注与录制。
- **解决痛点**：批注目前常是一次性输入，修没修、哪条没销、由哪张截图/哪个检查证明，全凭记忆；长回合或多 Agent 回传后尤其容易漏。
- **对 Assay 自用的价值**：直接复用已有页面标注、截图、turn evidence 和人工接管，把“提意见”升级成“可验收的清单”，减少反复描述。
- **与 Orca/T3Code 的差异**：T3 的标注进入 composer，并有 Take control；Orca 有 Agent 浏览实时视图和可操作审批卡；两者的公开文档都未展示“按条目状态 + 本轮证据销项 + 验收门禁”。Assay 可把证据卡做成差异点，而不只是再做一遍标注。
- **实现成本**：M。
- **建议接入点**：`packages/desktop/src/main/browser/browser-annotation.ts`（把截图、选择器、文本锚点作为条目输入）；`packages/desktop/src/renderer-next/src/dock/BrowserPanel.tsx`（提交按钮改为“加入复验清单”并保留“仅插入输入框”）；新增 core 侧复验服务并扩 `packages/core/src/turn-evidence.ts`；`packages/desktop/src/renderer-next/src/conversation/TurnEvidenceCard.tsx`、`RealThread.tsx` 显示未解决数与“让 Agent 复验”；验收门放在任务验收/质量汇总（参考 `packages/core/src/check-summary.ts`）；MCP 增加 `review_list` / `review_update`。新 RPC 先在 `packages/protocol` 定义 schema。
- **来源**：[Codex changelog](https://learn.chatgpt.com/docs/changelog?type=codex-app)、[Conductor 0.100](https://www.conductor.build/changelog/0.100.0-artifact-publishing-and-commenting)、[Warp](https://www.warp.dev/blog/universal-agent-support-level-up-coding-agent-warp)、[T3 browser](https://t3.codes/docs/browser)。
- **现状核对**：Assay 已有标注→输入框（`BrowserPanel.tsx` 调 `insertComposer`）和只读证据卡；缺条目生命周期与验收门。

### F02 环境医生（setup/dev 失败一键修复并复验）

- **代表产品**：Conductor 的 “Fix setup” 会把失败 setup 日志回灌给 Agent，并有 setup log 空白的修复记录；Factory 的 Finish setup 把剩余步骤列成清单；Vibe Kanban 在 dev server script 缺失时给出配置入口。
- **解决痛点**：环境失败时日志散在终端、首条消息和历史输出里；用户要自己判断是缺依赖、端口冲突、命令错误还是 trust 未通过，再把上下文贴给 Agent。
- **对 Assay 自用的价值**：首次装给朋友用的最大摩擦就在环境；把已有 `env_start`、`setup`、`dev`、trust、端口探测串成“诊断 → 修复 → 复验”的闭环，比继续加新功能更划算。
- **与 Orca/T3Code 的差异**：Assay 已有 setup 失败附在首条消息的兜底，但入口不可见、不可重试；Conductor 有 Fix setup，Factory 有 setup checklist；T3 以 `t3.json` actions/Servers 为中心，未查到同等的一键修复状态机。Assay 的差异化是本地信任模型 + 多 Agent + 浏览器复验。
- **实现成本**：M。
- **建议接入点**：`packages/core/src/app-environment-service.ts`（增加诊断与修复状态）、`packages/core/src/project-config.ts`、`packages/core/src/environment-check.ts`、`packages/core/src/mcp-environment-tools.ts`；`packages/desktop/src/renderer-next/src/conversation/RunConfigEditor.tsx`、`TerminalPanel.tsx` 的环境栏；修复回合走 `conversation-service.ts`，审批复用 `RequestDock.tsx` 和 `approval-choices.ts`。修复日志先脱敏，重新运行 setup 前仍校验命令哈希与 trust。
- **来源**：[Conductor 0.99](https://www.conductor.build/changelog/0.99.0-auto-resume-for-claude-code-and-codex)、[Factory 1.33](https://docs.factory.com/changelog/release-notes)、[Vibe Kanban Browser Testing](https://vibekanban.com/docs/browser-testing)。
- **现状核对**：Assay 的 `app-environment-service.ts` 已实现启动、恢复、端口探测与失败状态；`project-config` 已有 setup/dev，setup 失败只附在首条消息。缺口是“一键诊断/修复/重新验证”的交互与状态，而非环境启动本身。

### F03 多服务运行编排（services[]）

- **代表产品**：Conductor 多个 run scripts、run mode 与默认 action；T3 Code 的 thread 内 Servers 列表与项目 actions；Vibe Kanban 的 dev server script。
- **解决痛点**：真实项目常同时需要 web、API、worker、数据库迁移等多个进程；当前项目配置只有一个 `dev`，用户和 Agent 只能在多个终端之间手工拼装，健康检查与清理也各自为政。
- **对 Assay 自用的价值**：覆盖 monorepo 和前后端分离项目；让 Agent 一次拿到多个服务的健康状态、日志和 URL；端口面板能按服务分组而不是按进程猜。
- **与 Orca/T3Code 的差异**：T3 的 Servers 列表偏“发现并打开已运行服务”；Orca 擅长多终端/worktree，但公开材料未显示声明式多服务依赖图；Conductor 有多 run script，但本地与云的环境抽象不同。Assay 可把项目级 `services[]`、依赖 readiness、端口归属和浏览器复验做成一套。
- **实现成本**：L（涉及配置 schema、启动顺序、停止清理、健康检查和 UI）。
- **建议接入点**：`packages/core/src/project-config.ts`（从单 `dev` 扩为可选 `services[]`，保持旧字段兼容）、`packages/core/src/app-environment-service.ts`、`packages/core/src/port-service.ts`、`terminal-service.ts`、`mcp-environment-tools.ts`；`RunConfigEditor.tsx` 和端口/环境面板展示服务名与 readiness。
- **来源**：[Conductor Changelog（0.70 multiple run scripts、0.95 run mode/default）](https://www.conductor.build/changelog.md)、[T3 browser（Servers 列表）](https://t3.codes/docs/browser)、[Vibe Kanban Workspaces](https://vibekanban.com/docs/workspaces/index)。
- **现状核对**：Assay 文档明确只有一个 `dev`，无依赖顺序/多服务 health；作为下一批环境能力候补。

### F04 预算化交接包（可回查原文）

- **代表产品**：T3 Code 的 portable handoff：长会话按预算选取历史，优先原始请求、近期用户/助手轮次和命令结果；新提示不截断；被省略的历史留有引用，新 Agent 可用 thread-reading 工具按需读取；推理轨迹、原始工具调用状态和附件不复制；默认历史预算 16000 tokens，可配置 1024–64000。
- **解决痛点**：长会话跨 Agent、跨模型或额度换号时，全量文本既超上下文又嘈杂；只给摘要又可能丢掉关键约束和未完成工作。
- **对 Assay 自用的价值**：Assay 同时驱动 14+ Agent，已有交接、多账号、额度恢复和团队协作；把交接做成“预算化 + 可回查 + 固定关键约束”，会直接提高换号/换 Agent 的成功率。
- **与 Orca/T3Code 的差异**：T3 已把 portable handoff 做成文档化产品能力；Orca 的 Chat UI ↔ 终端切换依赖具体 Agent 的原生上下文；Assay 现有 `buildHandoff` 是“可见消息全量拼文本”，没有 token 预算、关键约束固定、访问原文的引用协议。补上后可与 T3 对齐并叠加环境/证据状态。
- **实现成本**：M。
- **建议接入点**：`packages/core/src/conversation-handoff.ts`（拆成 `HandoffPlanner`，输入预算、目标模型上下文、消息与回合状态）、`conversation-store.ts` / `conversation-search.ts`（稳定消息引用和检索）、`packages/core/src/mcp-history-tools.ts`（让新 Agent 用工具读被省略的原文）、`conversation-service.ts`（切换/换号时传 manifest）；`RealThread.tsx` 的移交弹窗展示“包含/省略/固定约束”。先扩 `packages/protocol`，再加可选字段保持旧客户端兼容。
- **来源**：[T3 Portable handoffs](https://t3.codes/docs/portable-handoffs)。
- **现状核对**：`buildHandoff` 已存在且包含环境/消息模板；未发现 token 预算、消息级 pin 或检索句柄。`conversation-handoff.ts` 还提示隐藏推理与 provider 私有上下文不会移交。

### F05 浏览器操作录屏证据

- **代表产品**：T3 Code 可在浏览器面板录制交互，并可配置帧率、显示按键和鼠标按下；录屏可用于复现 UI 流程。
- **解决痛点**：截图只能证明终点画面，看不出哪个步骤触发错误、是否跳过页面、是否出现闪屏/请求失败；人工接管时也很难复盘 Agent 刚才做了什么。
- **对 Assay 自用的价值**：给复验门禁提供可回放过程；故障报告、交接和证据卡都更有说服力；朋友之间远程描述 bug 更省事。
- **与 Orca/T3Code 的差异**：T3 已有录屏和按键/鼠标叠加；Orca 提供 Agent 浏览实时视图，公开材料未强调可保存录屏；Assay 当前只有截图证据，没有录制入口。可做成“短录屏 + 关键工具调用时间戳 + 截图锚点”的证据卡扩展。
- **实现成本**：M。
- **建议接入点**：`packages/desktop/src/main/browser/tabs.ts`、`browser-capture.ts`（WebM 分段、输入叠加、限时长）；`packages/core/src/attachment-store.ts`（大文件存储与清理）；`turn-evidence.ts`（证据引用、时长与窗口）；`TurnEvidenceCard.tsx` 加入播放器/下载；浏览器 MCP 工具返回录屏附件 id。默认只跟随当前会话录制，按回合/手动启停，设置保留天数。
- **来源**：[T3 Built-in browser](https://t3.codes/docs/browser)。
- **现状核对**：Assay 浏览器工具/桌面主进程未检出 recording/video 相关实现；当前证据仅截图。

### F06 项目级浏览器 Profile 与登录态导入

- **代表产品**：T3 支持多浏览器 profile，可从 Chrome、Safari、Firefox、Zen、Helium 导入已登录 cookie；Orca 1.4.241 支持按项目 profile 与站点权限；T3 还能把浏览器标签从桌面/远程环境以 headless Chromium 流式呈现。
- **解决痛点**：需要登录的后台/测试环境每次都要在新会话里重新登录；不同项目的 cookie 混在一起，测试身份互相污染；用户日常浏览器里的登录态尚未一步带过来。
- **对 Assay 自用的价值**：让“浏览器复验”覆盖需要登录的页面，减少手工登录成本；按项目隔离，避免 A 项目的测试账号影响 B 项目。
- **与 Orca/T3Code 的差异**：T3 已把 profile 和导入做成设置项；Orca 有按项目 profile 与站点权限；Assay 当前有站点允许列表和全局浏览器 session，文档明确收藏导入不碰 cookie/密码。可先做应用内 per-project partition 与手动登录态保存，跨浏览器 cookie 导入后置。
- **实现成本**：M（只做应用内分区/导入自己的加密快照）；若要支持 Chrome/Firefox 加密 cookie 库，升为 L。
- **建议接入点**：`packages/desktop/src/main/browser/browser-profiles.ts`、`packages/desktop/src/main/browser/tabs.ts`、`packages/core/src/browser-service.ts` / `browser-sites.ts`、设置页；profile 与 `conversationId`/项目目录映射；MCP 浏览器工具在启动时按 profile 选 session。
- **来源**：[T3 Built-in browser](https://t3.codes/docs/browser)、[Orca 1.4.241](https://github.com/stablyai/orca/releases/tag/v1.4.241)。
- **风险提示**：cookie/登录态属于高敏数据，需要本地加密、显式选择导入来源、默认不云同步；这部分是产品设计里最需要克制的一项。

### F07 审批风险标签与范围化放行

- **代表产品**：Factory 1.33 让 permission handler 获得直接文件写入的风险判定；Orca 1.4.241 有可操作 Codex 审批卡；Cursor 支持把本地工具调用路由到 Auto-review。
- **解决痛点**：审批卡只显示命令/参数时，用户难以快速判断影响面；频繁的“本会话允许”放得过宽，逐次允许又打断心流。
- **对 Assay 自用的价值**：自用与朋友使用时，最怕 Agent 在无感状态下运行破坏性命令；在不牺牲人工接管的前提下，把审批做得更快、更准。
- **与 Orca/T3Code 的差异**：T3 以权限模式为主，Orca 强调可操作审批卡；Assay 的 `RequestDock` 已有 allow / allowForSession / deny、计划执行和问题回答，但没有风险字段、影响路径、命令作用域记忆与到期时间。可在现有卡片上增强，而非另起审批中心。
- **实现成本**：M。
- **建议接入点**：`packages/desktop/src/renderer-next/src/conversation/RequestDock.tsx`、`packages/core/src/approval-choices.ts`、Agent adapter 的请求解析、`mcp-*` 工具审批、`packages/core/src/agent-profile-service.ts`（规则）；新增 `risk: 'low' | 'medium' | 'high'`、理由、影响路径和可选到期范围；策略默认只做建议，不自动放行。
- **来源**：[Factory Full Changelog](https://docs.factory.com/changelog/release-notes)、[Orca 1.4.241](https://github.com/stablyai/orca/releases/tag/v1.4.241)、[Cursor Changelog](https://cursor.com/changelog)。

### F08 任务级花费预算护栏

- **代表产品**：Omnara 可按组织/项目/Profile/Agent 设置日/周/月/生命周期预算，达到上限后停止新的模型调用；Conductor 提供用量页面；LiteLLM 有 spend/budget 与网关级限制。
- **解决痛点**：用量页是事后账本；一个失控任务可能在用户发现前消耗大量额度；现有自动换号只解决“有号可换”，不解决“这次不该继续花”。
- **对 Assay 自用的价值**：与多账号、额度预测、额度恢复续跑天然契合，做到“接近上限先提醒、到线暂停、可手动放行或换号”，避免无感消耗。
- **与 Orca/T3Code 的差异**：Orca/T3 也有用量/额度视图；Assay 的接入优势在已有 `usage-service`、额度预测、多账号换号和自动续跑链路，可直接把预算挂到这条链路，而不是再建一个统计页。
- **实现成本**：M。
- **建议接入点**：`packages/core/src/usage-service.ts`、`usage-events.ts`、`usage-analytics.ts`、`usage-limit-resume.ts`、`agent-launch`/`conversation-service.ts`；`UsageDashboard.tsx` 增加阈值与暂停状态；协议增加 `BudgetPolicy`。先做软提醒和任务暂停，默认不自动换号。
- **来源**：[Omnara 2026-12-05](https://docs.omnara.com/changelog)、[Conductor 0.98](https://www.conductor.build/changelog/0.98.0-see-where-your-usage-goes)、[LiteLLM v1.108](https://docs.litellm.ai/release_notes/v1.108.0/v1-108-0)。
- **现状核对**：Assay 文档已覆盖 7/30/90 天账本、账号用量预测和按账号自动化；未检索到按任务硬预算。该点未经运行验证。

### F09 线程内开发服务列表与终端链接接管

- **代表产品**：T3 Code 线程右侧有 Servers 列表，点击运行中的 dev server 直接在浏览器打开；终端打开的 localhost/link 会进入线程浏览器，远程主机同样适用；Conductor 有端口转发与预览 URL。
- **解决痛点**：Agent 或终端起了服务后，用户要翻输出找 URL、复制到地址栏、确认归属；端口面板虽能看端口，但与当前会话的“可打开服务”脱节。
- **对 Assay 自用的价值**：把已有端口面板、`app-environment-service` 的 URL 与线程浏览器连成“看到服务 → 点开 → 归属当前会话 → Agent/人共用”，是高频小改动。
- **与 Orca/T3Code 的差异**：T3 已完成“Servers 列表 + terminal localhost links + Take control”；Orca 有内置浏览器与远程端口转发。Assay 已有端口归属、环境 URL 与浏览器，但缺线程内统一服务卡和终端链接拦截；这是低成本对齐项。
- **实现成本**：S。
- **建议接入点**：`packages/core/src/port-service.ts`、`terminal-service.ts`、`browser-service.ts`；`packages/desktop/src/renderer-next/src/conversation/RealThread.tsx` 或状态栏加入 Servers 入口；`terminal`/聊天链接渲染器识别 localhost 并转成“在线程浏览器打开”；保留现有站点确认与“你在操作”接管规则。
- **来源**：[T3 Built-in browser](https://t3.codes/docs/browser)、[T3 2026-12-16 nightly](https://github.com/pingdotgg/t3code/releases/tag/v0.1.17-nightly.20261216.6303)、[Conductor 0.86](https://www.conductor.build/changelog/0.86.0-share-your-loadouts)。

### F10 可分享的 Assay 配方包

- **代表产品**：Conductor 的 loadout 一键分享/导入；Cline Marketplace 统一管理 skills、MCP、plugins；Claude Code 的 plugins/marketplaces。
- **解决痛点**：Agent 配置、模型偏好、技能、MCP、项目运行命令、检查命令分散在多个页面；给同事朋友复现一套工作流需要多步手动配置，还容易带出密钥。
- **对 Assay 自用的价值**：把“我的 Agent + 技能 + MCP + 项目 setup/check/dev”打成一个可导出/导入的本地配方，适合小圈子共享；比做在线商店轻得多。
- **与 Orca/T3Code 的差异**：Conductor 偏向 loadout 的模型/Agent 设置分享；T3 的 `t3.json` 更偏项目配置与 actions；Assay 已有多套配置存储但没有统一 bundle、版本、信任和密钥剥离流程。可差异化在“项目环境配方一起带走”。
- **实现成本**：M。
- **建议接入点**：`agent-profile-store.ts`、技能库存储、`mcp-servers.ts`、`project-config.ts`；新增导出/导入 UI 与 manifest；导入时标出来源、排除密钥、重新走项目 trust 确认；版本字段放在 manifest 顶层。
- **来源**：[Conductor 0.86](https://www.conductor.build/changelog/0.86.0-share-your-loadouts)、[Cline Desktop 文档](https://docs.cline.bot/usage/cline-desktop.md)、[Claude Code changelog](https://code.claude.com/docs/en/changelog)。

### F11 离线证据包导出

- **代表产品**：Conductor 可发布 artifact 到链接，并对页面元素评论；Claude Code 的 Artifact 工具可发布页面和文件；Factory 支持 Copy Session Link。
- **解决痛点**：证据卡、截图、diff 和检查结论都在 Assay 内；发给同事或朋友时只能零散发截图，上下文不完整。
- **对 Assay 自用的价值**：一键导出单个回合或任务的离线 HTML/ZIP（含截图、diff 摘要、检查命令/状态、未解决项），便于协作和留档；本地导出比公网发布更适合自用场景。
- **与 Orca/T3Code 的差异**：Conductor/Claude Code 走在线链接；Assay 可先做离线、可删除、无账号依赖的包，避免长期托管服务。Orca/T3 的会话分享也更偏其自身账号体系。
- **实现成本**：S。
- **建议接入点**：`packages/core/src/turn-evidence.ts`、`attachment-store.ts`、`conversation-handoff.ts`；桌面端“导出证据”动作；HTML 模板静态生成、资源相对路径、默认脱敏。后续再评估是否加只读链接。
- **来源**：[Conductor 0.100](https://www.conductor.build/changelog/0.100.0-artifact-publishing-and-commenting)、[Claude Code changelog](https://code.claude.com/docs/en/changelog)。

### F12 后台任务条（统一可见、可停）

- **代表产品**：Conductor 0.99 在 composer 上方显示正在运行的后台任务，含耗时和停止按钮，并把 Codex subagents 纳入后台任务列表；Artifacts 页按聊天列出已结束后台任务。
- **解决痛点**：dev server、长命令、子 Agent、网络等待分散在终端、端口面板、委派卡片里；用户难以一眼判断“什么还在跑、会不会阻止结束”。
- **对 Assay 自用的价值**：与现有终端、端口归属、委派和服务环境结合，给主循环一个统一的“后台还有谁”入口；减少“任务停了但服务还在跑”或“以为跑完了其实还在等”的误判。
- **与 Orca/T3Code 的差异**：T3 有 activity log，Orca 有多终端与 worker；Assay 具备 terminal/delegation 的归属数据，但统一条位于 composer 上方可减少切换成本。它更适合作为体验收口，不是新领域。
- **实现成本**：S。
- **建议接入点**：`agent-terminals.ts`、`terminal-service.ts`、`app-environment-service.ts`、`conversation-service.ts` 的事件流；`RealThread.tsx` 的 composer 上方区域；停止动作继续走已有归属校验。
- **来源**：[Conductor 0.99](https://www.conductor.build/changelog/0.99.0-auto-resume-for-claude-code-and-codex)。
- **现状核对**：Assay 已有终端面板、端口面板、委派卡片；统一摘要条未检出。

### F13 大工具结果落文件并可分页读取

- **代表产品**：Omnara 将超过 50 KiB 的工具结果保存为文件，模型只拿预览，可按需用 `read_file` / `search_files` 读取，并支持大结果不占对话上下文。
- **解决痛点**：浏览器 accessibility snapshot、控制台、构建日志容易很大；直接塞进工具栏/上下文会增加 token，长会话里也会拖慢渲染。
- **对 Assay 自用的价值**：降低浏览器验证和长日志的上下文成本，同时保留完整证据供人工查看；与附件存储和复验门禁结合自然。
- **与 Orca/T3Code 的差异**：Orca/T3 也有工具输出展示，但未见对大结果做统一“文件化 + 预览 + 检索”的机制；Assay 的 `clip` 与附件存储可承载。
- **实现成本**：S。
- **建议接入点**：`packages/core/src/chat-items.ts`（统一阈值与预览摘要）、`attachment-store.ts`、`mcp-*` 工具输出、`RealThread.tsx` 的大结果卡片；后续补 read/search MCP 工具。
- **来源**：[Omnara 2026-09-18](https://docs.omnara.com/changelog)。

### F14 延迟加载工具与工具搜索

- **代表产品**：Omnara 的 deferred tools：工具定义默认不进上下文，模型用 `tool_search` 按需加载。
- **解决痛点**：Assay 对每个会话暴露浏览器、环境、终端、委派、团队、记忆等多组 MCP 工具，工具定义会占用上下文并影响提示缓存；用户并不需要每轮看到全部工具。
- **对 Assay 自用的价值**：减少系统提示体积与工具选择噪声，尤其在只读/讨论/单任务场景；可按会话类型启用工具包。
- **与 Orca/T3Code 的差异**：T3/Orca 有 MCP/工具管理，但公开材料未展示 deferred loading；Assay 自己就是 MCP 服务端，最容易先做“工具包分组开关 + 元工具”，完整 deferred loading 需客户端配合。
- **实现成本**：M。
- **建议接入点**：`packages/core/src/mcp-main.ts`、`mcp-server.ts`、工具注册表；按会话类型/Agent 能力下发工具组；若目标 CLI 客户端支持延迟工具，再评估 `tool_search` 元工具。
- **来源**：[Omnara 2026-09-18](https://docs.omnara.com/changelog)。
- **风险**：14+ CLI 客户端能力不一；在没有客户端支持时，只做分组/开关，不宜宣称完整的 deferred tool loading。

### F15 工作台控制面：外部 Agent 创建 workspace/环境/浏览器

- **代表产品**：Conductor 0.95 允许本地 Agent 创建 workspace、启动其他 Agent、等待回复、更新 setup/run/archive scripts；0.101 可在确认后添加文件夹、克隆仓库、创建项目。
- **解决痛点**：用户在外部终端里运行的 Claude/Codex 之外，还需要手工切到 Assay 建工作区、起环境、开浏览器、取证据；工作台能力对 Agent 不可编程。
- **对 Assay 自用的价值**：把 Assay 已有 MCP 工具从“委派/状态/取消”扩展到“工作区 + 环境 + 浏览器 + 证据”的受控控制面，方便自动化和手机/外部 Agent 触发整条链路。
- **与 Orca/T3Code 的差异**：Orca 有 CLI/worker 编排，T3 有 outside agents、MCP 和 CLI；Assay 已有较深的本地会话/环境/浏览器权限模型，可把这些能力统一在审批之下，而不是让 Agent 自由操作。与 Conductor 的差异是 Assay 必须保留人工确认和本地数据边界。
- **实现成本**：M。
- **建议接入点**：`packages/core/src/antumi-mcp-server.ts`、`mcp-agent-tools.ts`、`mcp-environment-tools.ts`、`mcp-browser-tools.ts`、`mcp-main.ts`；新增工具先只做 create/start/read，不开放删除/归档/改项目配置；所有写操作走现有 `RequestDock` 审批。
- **来源**：[Conductor 0.95](https://www.conductor.build/changelog/0.95.0-agents-that-manage-your-local-workspaces)、[Conductor 0.101](https://www.conductor.build/changelog/0.101.0-multi-repo-workspaces)。

### F16 本地 Turn Trace / 诊断导出

- **代表产品**：Omnara 每一轮是 OpenTelemetry trace，含模型调用、工具调用 span，并可导出到 OTLP/HTTP；Claude Code 也持续扩展 OTel 成本、token 与请求数据。
- **解决痛点**：Agent 卡住、反复重试或证据对不上时，只有聊天记录和日志，缺少按轮/步骤的时间线、耗时、失败点和成本归因。
- **对 Assay 自用的价值**：给自用排障和 Agent 行为复盘提供结构化数据；可作为证据包的一部分，也能支撑后续“回放评测”。
- **与 Orca/T3Code 的差异**：T3 有 activity log，Orca 有会话/终端记录；可观测标准（span、事件、导出）不是它们的主打。Assay 的本地证据、用量账本与过程事件已存在，补本地 trace 比接云端更顺。
- **实现成本**：M。
- **建议接入点**：`packages/core/src/usage-events.ts`、`turn-evidence.ts`、会话事件总线与诊断导出；先做本地 JSONL/可读时间线，再评估 OTel 适配。导出前默认去掉凭据、cookie 和页面敏感字段。
- **来源**：[Omnara 2026-12-05](https://docs.omnara.com/changelog)、[Claude Code changelog](https://code.claude.com/docs/en/changelog)。

## 4. 推荐 Top 3

### Top 1：F01 复验门禁

**一句话**：把已有的页面标注、截图和 turn evidence 串成“可销项的复验清单”，让“人工接管后怎么验收”有唯一答案。

- **理由**：
  - Assay 已有标注→输入框、截图入证据、站点确认、Take control 的前置能力，距离完整闭环最近。
  - 网页/桌面应用的视觉验收是自用最高频场景之一；这份清单还能作为交给朋友使用时的“还差什么”说明。
  - 对 Orca/T3 的现有能力是叠加而非重复：T3 强在元素标注与 Take control，Orca 强在 Agent 浏览实时视图；Assay 可把“条目状态 + 本轮证据 + 验收门”做成差异点。
- **接入方案**：
  1. 在 `packages/protocol` 定义 `ReviewItem`（id、conversationId、turnId、url、title、selector、note、screenshotAttachmentId、status、resolutionEvidenceId、waiverReason），并加 RPC；旧客户端可忽略。
  2. `browser-annotation.ts` 采集截图、选择器、文本锚点和视口；`BrowserPanel.tsx` 提供“加入复验清单”与“仅插入输入框”两个动作。
  3. 新增 core 侧 `review-items` 服务（可暂放 `turn-evidence.ts` 旁），在发送消息时把未解决项作为结构化上下文交给 Agent；在 `TurnEvidenceRecorder` 结算时按选择器/URL/截图/检查结果匹配证据。
  4. `TurnEvidenceCard.tsx` 展示 `未解决 N / 已解决 M`；点击条目可回放截图、定位到浏览器页、让 Agent 复验；验收动作要求未解决项全部有证据或经用户显式豁免（填写原因）。
  5. MCP 暴露只读/受控更新工具，让 Agent 能查看并提交“这条已修复”的证据，但最终销项仍需用户或自动化规则确认。
- **风险/维护成本**：
  - DOM 选择器会随页面变化漂移；保存文本锚点 + 截图作为兜底，匹配失败时提示人工确认，而不是误判已解决。
  - 证据会增长；沿用附件清理/上限策略，按条目去重，避免同一截图多份。
  - 不要把清单做成第二个 bug 跟踪器；只服务“本轮/本任务验收”，范围外需求转到现有任务/待办。
  - 维护成本：M；新增一个状态机和测试面，无第三方服务依赖。
- **是否直接服务主线**：**是**。它补齐“人工接管→提出意见→Agent 修复→证据销项→验收”的最后一环。

### Top 2：F02 环境医生

**一句话**：把已经有日志和状态的 `setup`/`dev` 失败，变成在环境栏一键发起的“诊断→修复→重新探测→复验”回合。

- **理由**：
  - “环境闭环”是 Assay 相对普通聊天客户端的护城河；当前启动、端口、trust 都已实现，缺的是失败后的恢复体验。
  - 朋友首次使用最容易卡在依赖、命令和端口，补这个比再加一个展示功能回报高。
  - Conductor 的 Fix setup、Factory 的 setup checklist 已验证这条交互有价值；Assay 可加上本地信任和多 Agent 选择，形成自己的版本。
- **接入方案**：
  1. 给 `AppEnvironment` 增加可持久化的 `diagnosis`（失败阶段、命令、cwd、退出码、脱敏日志尾部、缺失工具/依赖、trust 状态）和 `repairAttempt`。
  2. `app-environment-service.ts` 在 setup/dev/ready 失败时写入诊断；环境栏和 `TurnEvidenceCard` 出现“修复环境”按钮；点击后用 `conversation-service` 启动一个限定范围的修复回合，或打开一个专用于此的临时会话。
  3. 修复回合只拿到脱敏日志、项目配置和允许的操作，项目配置保持原样；运行新命令仍需 `RequestDock` 批准；重新运行 setup 前校验项目 trust；按原配置启动 dev 并重新探测端口/URL。
  4. UI 展示四步 checklist：配置可信、依赖就绪、服务已启动、URL 可达；每步可展开原始日志，失败可重试或交给 Agent。修复成功后附一条环境复验记录到本轮证据。
  5. 修复次数设上限（例如单次会话 2 次），失败保留原环境记录和旧输出，供人工接管；不要自动接受新配置或自动信任新命令。
- **风险/维护成本**：
  - 日志可能含 token、cookie、内网地址；先脱敏再给 Agent，并限制日志行数。
  - 不同包管理器的错误形态多；不要把修复逻辑硬编码成规则库，让 Agent 读日志提出方案、由用户批准执行。
  - 重试循环会消耗额度；复用 `usage-limit-resume` 和运行上限，单次只允许一个修复回合。
  - 维护成本：M；主要是状态与 UI，不需要长期维护外部依赖。
- **是否直接服务主线**：**是**。“环境闭环”的另一半就是失败后能恢复并证明恢复成功。

### Top 3：F04 预算化交接包

**一句话**：把 `buildHandoff` 的“全量可见消息”升级为“按目标模型预算选材、固定关键约束、被省略内容可回查”的交接包。

- **理由**：
  - Assay 支持 14+ Agent，且主打额度用完换号继续；交接质量直接决定换号/换 Agent 是否成功，属于已有卖点的可靠性工程。
  - 当前 `buildHandoff` 在长会话里会把所有可见消息拼进新上下文，容易超窗、丢重点或挤掉系统指令；T3 的 portable handoff 已证明“预算 + 优先级 + 引用回查”是可行解。
  - 实现主要在现有交接链路内，范围清晰，能和团队/委派/手机切换共享。
- **接入方案**：
  1. 把 `conversation-handoff.ts` 改为纯函数 planner：输入目标模型上下文窗口、保留 token 预算、消息/工具事件、项目/环境状态；输出带 manifest 的交接文本和省略引用。必需项永远保留：原始任务、用户最新约束（可 pin）、未完成轮次、最近的命令结果/错误、当前分支/worktree、环境 URL/端口、未解决复验项。
  2. 对旧消息生成稳定引用（conversationId + messageId/seq + 摘要）；在 `packages/protocol` 定义交接 manifest。新 Agent 通过 `mcp-history-tools.ts` 的读取/搜索工具按引用分段取原文，避免一次塞满上下文。
  3. 在 `conversation-service.ts` 的切换/换号/移交路径调用 planner；`RealThread.tsx` 的移交弹窗展示“固定/包含/省略”数量，并允许用户 pin 一条约束；超预算时明确提示被省略的范围。
  4. 默认采用保守 token 估算（字节/字符 + 图片固定成本），只使用可见消息与已记录事件；隐藏推理、provider 私有状态和附件内容不复制，仅保留附件引用。预算默认值可参考 T3 的 16000 tokens，但按目标模型上下文自动调整，并允许设置覆盖。
- **风险/维护成本**：
  - 不同 Agent 的上下文窗口与 token 计数口径不一；用模型目录 + 最保守估算，并在失败时明确提示“交接上下文超预算”。
  - 新 Agent 可能不主动回查被省略内容；交接文本首段要明确写出可用的历史检索工具和关键引用。
  - 原交接提示“隐藏推理和 provider 私有上下文不可移交”保持不变，避免假装完整迁移。
  - 维护成本：M；主要是 planner 测试、预算和检索工具，不引入外部依赖。
- **是否直接服务主线**：**部分直接**。它服务“接管/换手”的可靠性，环境启动本身保持不变；建议与 F01 的未解决清单和 F02 的环境状态一起放入交接 manifest。

### Top 3 之外的第一候补

若下一批只挑一个继续扩大“环境闭环”，选 **F03 多服务运行编排**。它能补齐当前单一 `dev` 的真实项目缺口，但成本为 L，适合在 Top 3 稳定后启动，不建议与它们并行。

## 5. 明确不做清单

| 不做项 | 原因与边界 |
|---|---|
| 自建云沙盒/云电脑与按量计费运行时（Conductor Cloud、Devin、Cursor Cloud、OpenHands、Omnara 的托管机器） | Assay 的主场是本机 CLI + 已有 WSL/SSH 后端；再建云运行时需要账号、隔离、计费和运维，偏离自用小圈子定位。 |
| 公网 Artifact/证据托管与评论区（Conductor 0.100、Claude Code Artifacts 的在线发布） | 页面和截图可能含内部信息；先做 F11 的离线导出，公网托管留待确有协作需求再评估。 |
| 重造多模型路由/统一 API 网关（OpenRouter Auto Code、LiteLLM） | 路由与计费是独立基础设施；Assay 继续通过服务商配置、账号和额度自动化接入。F08 只做本地的任务预算护栏，不做网关。 |
| 企业级 RBAC、SSO、合规审计中心（Cursor/Factory/Conductor 企业能力） | 使用范围是自己和同事朋友；以本机 token、文件权限和显式审批为主，避免把产品做成企业后台。 |
| 全新移动端/语音通话（Cursor voice、Orca 手机端） | Assay 已有手机与远程后端；语音不是当前主循环的瓶颈，优先把桌面接管与证据做好。 |
| 技能/Agent 在线商店与运营（Cline Marketplace、Claude Code marketplace、Conductor loadout 平台） | 维护审核、分发与信任系统成本高；只做 F10 的本地配方导入导出，默认带密钥剥离与信任提示。 |
| Office/PDF 重编辑器（Factory 1.32/1.33） | 由现有 Agent CLI 与 Office 工具完成即可；Assay 负责会话、环境、证据，不做文档编辑器。 |
| 自动合并 PR 与无人值守“无限自治”（T3 PR stacks、Devin stacked PRs） | 保留人工验收是 Assay 与云端自主 Agent 的边界；F01 的门禁正是为了让人更省心地确认，而不是取消确认。 |
| Agent 无审批删除/归档 workspace、自动改写项目运行配置（Conductor 0.95/0.101 的边界） | 工作区可能有唯一未提交改动；F15 只开放受审批的创建/启动/读取，删除与重配置仍由人操作。 |
| 跨浏览器 cookie/密码云同步与密码管理器（T3/Orca 的 profile 能力仅取本地部分） | F06 只评估本地项目级隔离与应用内登录态；不做云端同步、不做凭据托管，避免高敏数据面扩大。 |
| 托管 Agent SDK / 在线 eval 平台（Cursor Agent SDK） | 与 Assay 轻量本地工作台方向不符；F16 的本地 trace 与证据导出可为将来本地回放打基础。 |

## 6. 取证边界与未核实项

- **用户指定版本**。2026-12-16 直接读取 [Orca v1.4.309 发布页](https://github.com/stablyai/orca/releases/tag/v1.4.309) 和 GitHub Release API，发布日期为 2026-12-13。页面贡献者栏列出两个账号和另外 68 名贡献者，共 70 个账号。此数据不代表全职团队人数，也无法说明每项改动有多少人审查。
- **小团队可执行的改进**。先把停止、撤回、重连、草稿恢复及图片发送作为固定回归场景。每次修复附复现步骤和失败时的证据，区分实际缺陷、过时测试和不稳定用例。当前可执行 `node packages/desktop/scripts/smoke-turn-control.mjs` 和交付记录中的单文件回归命令，涉及进程退出和跨客户端的改动仍需独立实测。

- **完整抓取并核对正文的来源**：Conductor 多篇 changelog、T3 Code 的 browser/portable-handoffs 文档、Vibe Kanban 文档、Cursor changelog、Claude Code changelog、Factory changelog、Warp 官方博客、Zed 1.33.0/1.11.0、Cline Desktop 文档、OpenHands Agent Canvas、Omnara changelog、OpenRouter 公告、LiteLLM v1.108、Orca/T3 GitHub Release API 与 release 页面。
- **只拿到官方检索摘要或抓取正文被截断的部分**：
  - Codex App 的应用内浏览器与页面评论：来自 [ChatGPT & Codex changelog](https://learn.chatgpt.com/docs/changelog?type=codex-app) 的官方检索摘要；页面抓取只返回导航结构，具体版本号/分批范围与地区限制细节**未核实**。方向性结论（可评论渲染页面并让 Codex 处理页面反馈）在摘要中反复出现。
  - Devin 浏览器工具对原生对话框、文件选择、导航保护、焦点恢复的改进：来自 [2026 release notes](https://docs.devinenterprise.com/zh/release-notes/2026) 的检索摘要；抓取正文被导航截断，行为细节**未核实**；浏览器预览、visual editing、堆叠 PR 入口可见于文档导航。
  - Orca 1.4.241/1.4.311 的具体条目：release 页面抓取正文被 GitHub 页面截断，功能以官方 release 的检索摘要和 v1.4.241 标题为准；更细的交互细节**未核实**。本地 Orca 参考克隆为 1.4.214，不代表 latest 行为。
  - T3 Code 的“终端 localhost 链接直接进线程浏览器”“PR stacks”来自 2026-12-16 nightly release 摘要，属于 nightly 能力；稳定版是否已包含**未核实**。
- **Assay 侧证据**：本文引用的现有模块结论来自本地源码/文档检索，例如 `app-environment-service.ts`、`environment-check.ts`、`browser-service.ts`、`browser-tools.ts`、`turn-evidence.ts`、`conversation-handoff.ts`、`RequestDock.tsx`、`TurnEvidenceCard.tsx`、`README.md`、`docs/USAGE-ANALYTICS.md` 等；属于静态核对，未做运行验证。未检索到不等于证明绝无实现，尤其是 F06、F08、F13、F14 的缺口判断需在开工前再做一次源码确认。
- **数据时效**：平台功能与版本以抓取当日页面为准；今天是 2026-12-16，平台更新频繁，进入实现前应复查 source 的最新版本。

## 7. 结论

1. Assay 并不缺“另一个 Agent 外壳”；它缺的是把已有环境、浏览器、证据、交接串起来的**验收可靠性**。F01、F02、F04 都直接放大现有资产，不引入新的运行时依赖。
2. 与 Orca、T3 Code 的竞争点不在再做一个元素标注或终端面板，而在**结构化复验、失败可恢复、交接可预算可回查**；这三项正好落在“环境闭环 + 人工接管”的主线上。
3. 其余候选保留在池中：F03 是环境闭环的下一个 L 级候补；F05/F06/F07/F08/F09/F12 按日常痛点逐步排期；F10/F11/F13/F14/F15/F16 先作为储备，不与 Top 3 并行开工。
