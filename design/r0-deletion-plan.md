# R0 删除计划

日期：2026-12-07
基线：`fafeb50`（tag `baseline-antumi-0.22.4`）
状态：**D1（手机端与网关）已完成（`691d971`）；其余模块暂停删除。** 一次全删的耦合过高（协议字段嵌在 `Conversation` / `Task`，牵动会话、任务、RPC、MCP 与 60 多个测试，峰值约 680 个编译错误），改为随新壳替换逐页删除；本文件保留为后续依据。
目标：删掉不属于 Workbench 主张的 Antumi 能力，让导航、设置、协议与 RPC 里不再出现「团队 / 讨论 / 频道 / 来源 / 宠物 / 插件 / 手机」这些词。
原则：**按服务依赖删，不按文件名前缀删**；每批一个 commit，可独立回退；每批结束都能编译、能启动、能聊天。

## 0. 通用做法

1. **先审计，再删。** 每批开始先跑引用计数，确认没有计划外引用：
   ```bash
   rg -l "channel-service|channel-gateway|wechat-remote" packages/*/src
   ```
2. **删除顺序固定**：core 服务 → 服务装配（`core/src/main.ts`）→ RPC（`rpc-handlers.ts`）→ 协议（`packages/protocol`）→ 桌面入口与设置页 → i18n 文案 → 脚本、模板、文档、工作流。
3. **每批验证**：
   ```bash
   pnpm typecheck
   pnpm exec vitest run packages/core/src/conversation-service.test.ts packages/core/src/task-service.test.ts packages/daemon/src/session-host.test.ts --maxWorkers=2
   ANTUMI_HOME=<临时目录> pnpm dev   # 启动、新建会话、发一轮、退出
   ```
4. **协议版本**：所有删除完成后统一把 `PROTOCOL_VERSION` 升到 `2.0.0`，不在每批里重复升。
5. **数据库**：不改 schema，旧表保留但不再读写；测试数据目录可直接删除，不写迁移脚本。
6. **提交粒度**：`refactor(core): remove the phone gateway` 这类，一批一个。

## 1. 不能误删的共享件

| 文件 / 模块 | 原因 |
| --- | --- |
| `protocol/src/untrusted-source.ts` | PR 评论与失败检查回传给 Agent 时的不可信内容围栏，验收要用 |
| `core/src/github-client.ts`、`gitlab-client.ts`、`pull-request-*`、`github-*` | PR 状态、失败检查、评论回传；当前只被 `source-service` 的类型引用，删来源时改成不引用类型即可 |
| `core/src/usage-service.ts`、`usage-source.ts`、`usage-limit-resume.ts`、`quota-*` | 额度与「额度恢复后继续」；用量分析才删 |
| `core/src/routine-*`、`schedule-*`、`RoutinesView` | 计划保留入口（P2），只保留空状态与入口，不删服务 |
| `packages/dsh-runtime`、`core/src/agents/dsh/*` | DSH 是 17 个 Agent 之一 |
| `core/src/bridge-*`、`codearts-bridge-*` | CodeArts Agent 的本地桥 |
| `core/src/agents/workbuddy/*`、`workbuddy-*` | WorkBuddy Agent |
| `core/src/skill*`、`skills*`、`agent-memory*`、`attachment*`、`terminal*`、`browser-*` | P0 能力 |

`source-config.ts` 只被来源与插件使用，可以随来源删除；`project-star.ts`、`github-client.ts`、`gitlab-client.ts` 里的 `SourceService` 只是类型引用，删掉类型导入即可。

## 2. 分批清单

### D1 手机端与网关

| 项 | 内容 |
| --- | --- |
| core 删除 | `mobile-*`（8 个文件）、`gateway-main.ts`、`mobile-chat-page.ts`、`bridge` 之外与手机相关的装配 |
| core 修改 | `main.ts`、`rpc-handlers.ts`；`package.json` 的 dev/start 不含 gateway |
| protocol 删除 | `mobile.ts`、`mobile-access.ts` 及其测试 |
| 桌面删除 | `MobileSettings.tsx`、设置页 `mobile` 分组、App 中手机配对入口 |
| RPC | `mobile.*` 22 个方法 |
| 其他 | `bundle-backend.mjs` 里 phone gateway 的分发；`CORE_FEATURES` 中 `mobile*`、`mobile-handoff`、`mobile-push*`、`mobile-todos`、`mobile-agent-calls`、`mobile-background`；`pnpm-workspace.yaml` 的 `@noble/*` 目录项（只被 `protocol/src/mobile` 使用，可一并移除） |
| 量 | core + protocol 约 2.6k 行，桌面约 0.6k 行 |

### D2 频道与微信

| 项 | 内容 |
| --- | --- |
| core 删除 | `channel-*`（30 个文件）、`channel-tools/`、`wechat-*`（7 个）、`channel-gateway-main.ts` |
| core 修改 | `main.ts`、`rpc-handlers.ts`、`conversation-service.ts` 中频道会话分支、`mcp-*` 中频道工具投放 |
| protocol 删除 | `channel.ts`、`channel-platforms.ts`、`wechat` 相关字段与测试 |
| 桌面删除 | `AgentChannels.tsx`、`ChannelRequestDetail.tsx`、`TaskChannelSourceCard.tsx`、`agent-channels.css`、频道设置 |
| RPC | `channels.*` 9 个、`wechatRemote.*` 10 个 |
| 其他 | `CORE_FEATURES`：`channels`、`channel-*`、`wechat-remote`、`mobile-push-harmony` |
| 量 | core + protocol 约 9.5k 行，桌面约 2k 行 |

### D3 团队与讨论

| 项 | 内容 |
| --- | --- |
| core 删除 | `squad-*`（8 个）、`squad-call-service.ts`、`squad-call-store.ts`、`discussion-*`（9 个） |
| core 修改 | `main.ts`、`rpc-handlers.ts`；`conversation-service` 的 `squadId` / `discussionId` 分支 |
| protocol 删除 | `squad.ts`、`squad-call.ts`、`discussion.ts` |
| 桌面删除 | `Squads.tsx`、`Squad*`、`TeamCalls.tsx`、`Discussion*`、`App.tsx` 的 `squads` / `discussions` 分区与 `SquadsEntry` |
| RPC | `squads.*` 13 个、`squadCalls.*` 4 个、`discussions.*` 16 个 |
| 其他 | `Section` 联合类型去掉 `squads` / `discussions`；`CORE_FEATURES` 中 `squads`、`squad-*`、`discussions`、`discussion-*` |
| 量 | core + protocol 约 5.9k 行，桌面约 3k 行 |

### D4 宠物与弹幕

| 项 | 内容 |
| --- | --- |
| core 删除 | `pet-*`、`danmaku-*`（12 个文件） |
| core 修改 | `main.ts`、`rpc-handlers.ts`；`main.tsx` 的桌宠窗口、`panel-windows` 中宠物面板 |
| protocol 删除 | `pet.ts`、`pet-catalog.json` |
| 桌面删除 | `AppPet.tsx`、`AppDanmaku.tsx`、`Pet*`、`Danmaku*`、`ActiveDanmaku.tsx`、`CodexPetSprite.tsx`、相关 CSS；设置页 `pet`、`danmaku` 分组 |
| RPC | `pets.*` 10 个、`danmaku.*` 4 个 |
| 其他 | `CORE_FEATURES` 中 `pets*`、`danmaku`；桌宠/弹幕的偏好项与 i18n |
| 量 | core + protocol 约 2.8k 行，桌面约 4k 行 |

### D5 来源收件箱与回写

| 项 | 内容 |
| --- | --- |
| core 删除 | `source-*` 38 个文件（保留 `source-config` 以外的共享件见 §1） |
| core 修改 | `main.ts`、`rpc-handlers.ts`、`conversation-service.ts` 的 `sourceDeliveryReceipt` 与 `SourceDelivery` 类型、`project-star.ts` / `github-client.ts` / `gitlab-client.ts` 的类型导入 |
| protocol 删除 | `source.ts`、`source-writeback*.ts`、`source-comments.ts`，保留 `untrusted-source.ts` |
| 桌面删除 | `SourceInboxView.tsx`、`Source*` 共 15 个组件、`SourceLoginDialog.tsx`、来源设置；`App.tsx` 的 `inboxOpen` 与 `OverviewView` 里来源卡片 |
| RPC | `sources.*` 43 个 |
| 其他 | `CORE_FEATURES` 中 `source-*`；`templates/source-plugin`；`scripts/verify-source-plugin.ts`；来源相关文档 |
| 保留 | PR 状态、失败检查与评论回传（`pull-request-*`）、`untrusted-source` |
| 量 | core + protocol 约 13k 行，桌面约 3k 行 |

### D6 插件

| 项 | 内容 |
| --- | --- |
| core 删除 | `plugin-*`（10 个文件）、`sdk-plugin.test.ts` |
| protocol 删除 | `plugin.ts`、`plugin-browser.ts`、`plugin-page.ts` |
| 桌面删除 | `PluginPageStack.tsx`、`PluginPageView.tsx`、`PluginSettings.tsx`、`PluginPageEntries.tsx`、插件设置分组、`section === 'plugin'` |
| 包与脚本 | `packages/plugin-sdk`、`scripts/build-plugins.mjs`、`scripts/verify-plugin-sdk.mjs`；根 `package.json` 的 `typecheck` / `test` 去掉 `--filter @antumi/plugin-sdk build`，并删 `verify:plugin-sdk` / `test:plugin-sessions` |
| RPC | `plugins.*` 12 个 |
| 其他 | `CORE_FEATURES` 中 `plugins*`、`plugin-*` |
| 量 | core + protocol 约 2.4k 行，桌面约 1.5k 行 |

### D7 知识库

| 项 | 内容 |
| --- | --- |
| core 删除 | `obsidian-vaults.ts` 及测试（`main.ts` 中 `./knowledge` 的实际实现） |
| protocol 删除 | `knowledge.ts` |
| 桌面删除 | `KnowledgeBaseSettings.tsx`、设置页 `knowledge` 分组、MCP 中知识库工具 |
| RPC | `knowledge.*` |
| 量 | core 51 行、protocol 45 行、桌面 117 行 |

### D8 用量分析

| 项 | 内容 |
| --- | --- |
| core 删除 | `usage-analytics.ts`、`usage-scan*.ts`、`cursor-usage-history.ts`、`usage-automation.ts` |
| core 保留 | `usage-service.ts`、`usage-source.ts`、`usage-limit-resume.ts`、`usage-events.ts` |
| 桌面删除 | `UsageDays.tsx`、`UsageRings.tsx`、`UsageTables.tsx`、`UsageAutomationSettings.tsx`、`UsageSettings.tsx`；`UsageBar` 收敛为当前会话用量 |
| RPC | `usage.*` 中分析类方法，保留额度类 |
| 其他 | `CORE_FEATURES` 中 `usage-analytics`、`agent-stats`、`conversation-stats` |
| 量 | 约 1.4k 行 + 桌面约 1.5k 行 |

### D9 主题与社区

| 项 | 内容 |
| --- | --- |
| 删除 | `community/markdown-themes`、`markdown-community-themes.ts`、`MarkdownThemeLibrary.tsx`、`MarkdownThemePicker.tsx`、`MarkdownThemePreview.tsx`、对应测试 |
| 工作流 | `markdown-themes.yml` |
| 品牌资产 | `docs/branding`、`docs/assets` 中 Antumi 截图与 logo，R4 换新品牌时统一处理 |

### D10 文案、文档与脚本

| 项 | 内容 |
| --- | --- |
| 文案 | `packages/desktop/src/shared/messages.ts` 中已删功能的消息键；`CORE_FEATURES` 收尾 |
| 文档 | `docs/` 中频道、团队、宠物、插件、来源、移动端页面；README / CHANGELOG 改写（公开前） |
| 脚本 | `scripts/smoke-*` 中已删功能；根 `package.json` 的对应脚本 |
| 环境变量 | `ANTUMI_HOME` 改为 `WORKBENCH_HOME`（`plugin-process.ts`、`ssh-backend.ts`、文档、CI） |
| 工作流 | `android-release.yml`、`release.yml` 已在本轮移除；R4 写新的 release 工作流 |

## 3. 依赖审计命令

每批开始前跑一次，确认删除范围之外没有引用：

```bash
# 以 D3 为例
rg -l "squad-call-service|squad-service|discussion-service" packages/*/src
rg -n "squadId|discussionId|squads\." packages/*/src --glob '!**/*.test.ts'

# 每批结束
pnpm typecheck
pnpm exec vitest run packages/core/src/conversation-service.test.ts packages/core/src/task-service.test.ts packages/daemon/src/session-host.test.ts --maxWorkers=2
```

## 4. 风险与回退

| 风险 | 说明 | 处理 |
| --- | --- | --- |
| 服务被共享件引用 | 典型是 `source-service` 被 github / gitlab / project-star 以类型引用 | 先看 import 行，只删类型、不删用到的函数 |
| `CORE_FEATURES` 漏删 | 客户端仍显示已删能力的入口 | 每批结束 `rg` 一次功能名；公开前跑一次 UI 词汇检查 |
| 旧库残留表 | 不写迁移，表保留不用 | 预发布期无兼容要求；测试数据目录直接删 |
| 删除期间旧壳不可用 | 无法回退验证 | 每批结束必须能启动、能聊天；做不到就回退该批 |
| 误删 DSH / CodeArts / WorkBuddy | 与手机、插件同名字段多 | 以 §1 白名单为准，删除前 `rg` 三个 Agent 的导入 |

## 5. 完成标准

- `pnpm typecheck` 通过；核心测试通过；桌面端能在隔离数据目录启动并完成一轮对话。
- UI 词汇检查不再出现：团队、讨论、频道、来源、宠物、弹幕、插件、知识库、手机。
- `CORE_FEATURES` 与 `PROTOCOL_VERSION`（2.0.0）已更新。
- 每个批次有独立 commit，基线 tag 可回退。
