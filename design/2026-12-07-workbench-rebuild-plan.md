# Workbench 重构方案（决策已定）

日期：2026-12-07
状态：方向已定，待评审后进入 R0
前置：`design/2026-12-07-workbench-rebuild-assessment.md`（评估与差距）
定位：**免费开源（GitHub）的可验收 AI 工作台**，路线 **「新壳 + 旧件」**

## 0. 已定决策

| # | 决策 | 对方案的影响 |
| --- | --- | --- |
| 1 | 对外产品 | 新增品牌、法务、签名、更新、i18n、首启、支持等产品化工作；工期从 13 周上调到约 17–19 周 |
| 2 | 主张 = 可验收工作台 | 核心循环固定为「线程 → 轮次 → 证据 → 检查 → 接受/退回」；Turn 数据模型是 P0；编排与多模型并行降到 P1 |
| 3 | 接受「新壳 + 旧件」 | renderer 主干新写，引擎与工具面板按依赖迁移；不换引擎 |
| 4 | 支持其他 Agent | 保留全部 17 个适配器；AgentPicker 与兼容矩阵进 P0；P1 增加通用 ACP 接入，让新 Agent 不必改 core |
| 5 | 允许删除 | R0 执行删除，且删除服务与协议层，不只删桌面入口 |
| 6 | 采用目前最好的框架 | 见第 1 节：**React 19 + Electron 44 + Vite 7 + TypeScript + Base UI + CSS 令牌**；「最好」按生态、迁移成本、单人可维护判定，不按新旧 |
| 7 | 不收费，免费在 GitHub 开源 | 删除计费 / 授权 / 试用 / 激活；许可证沿用 Apache-2.0；用 GitHub Releases 分发并作为更新源；不做遥测；公开时机放在新壳与证据链跑通之后 |

### 0.1 我替你定的默认值

| 事项 | 决定 | 理由 |
| --- | --- | --- |
| 许可证 | 全仓 Apache-2.0 | 派生自 Antumi，必须保留原许可与声明；MIT 的 Orca / T3 若移植代码，逐文件保留 MIT 声明 |
| 公开时机 | R2 止损点通过后公开仓库并发布 `v0.1.0-preview`；R4 发 `v0.1.0` | 先公开一个「Antumi 换皮」会毁掉第一印象；私有期不影响开源 |
| 版本号 | 从 `0.1.0` 重新开始，与 Antumi 的 0.22.x 脱钩 | 这是新产品，不是 Antumi 的下一版 |
| 平台 | Windows x64 首发；macOS / Linux 保留构建但不承诺 | 你的用户与验证环境都在 Windows |
| 更新通道 | GitHub Releases + `SHA256SUMS` + 预发布通道；现有 `AppUpdater` 改指向自有仓库 | 已有实现最接近开源分发；不引入服务端 |
| 遥测 | 不做。日志只在本地，用户手动导出后附到 issue | 开源产品的信任成本高于数据收益 |
| 崩溃上报 | 不做自动上报；本地保留脱敏日志 | 同上 |
| 代码签名 | R4 申请免费开源签名服务（如 SignPath Foundation，需审核）；被拒则先发未签名包，README 写明校验方法与 winget 安装 | 自购 EV 证书与「免费开源」不匹配 |
| 分发渠道 | GitHub Releases → winget / scoop 清单（R5） | 降低安装门槛 |
| 公开名称 | **Assay Workbench**，短名 Assay；GitHub 仓库 `assay-workbench`；npm `assay-workbench`（已查：可用） | 「Assay」是检验成色；加 Workbench 与已有的 `awss1i/assay`（Agent 网页 QA CLI）区分 |
| 中文表述 | 宣传语用「试金石：每一次 AI 改动都可验收」，不作产品名 | 便于传播，避免中英文双品牌 |
| 贡献流程 | DCO，无 CLA；`CONTRIBUTING.md` + issue / PR 模板 + `SECURITY.md` | 开源惯例，避免法务门槛 |
| 分支策略 | `main` 保护 + `release/*`；发布由 GitHub Actions 生成 | 单人维护需要自动化 |
| 计费 / 账号 / 云 | 一律不做 | 与开源定位冲突 |

## 1. 技术栈选型

### 1.1 选型原则

1. **只在用户看得见的地方换框架。** 引擎、协议、构建链已验证可用，换掉只增加风险。
2. **生态决定可维护性。** 要迁移 11.5 万行工具面板，框架必须与现有代码同范式，否则每个面板都要重写。
3. **单一事实源。** 颜色与间距只来自 `styles.css` 的令牌；协议只来自 `packages/protocol`；测试只跑 vitest + Playwright。
4. **不引入第二套体系。** 不同时用两套样式方案、两个状态库、两个构建器。

### 1.2 桌面壳：保留 Electron 44（不换 Tauri / Wails）

| 理由 | 说明 |
| --- | --- |
| 浏览器宿主 | 内置浏览器用 `WebContentsView` 承载每个标签页，页面生命周期、会话隔离、注入与截图都依赖它；Tauri 的 webview 无法等价替代 |
| 进程模型 | daemon 持 PTY、core 持状态、desktop 只做客户端，已跑通；壳层替换不会让 Agent 更稳 |
| 分发链路 | electron-builder + NSIS + 现有自研更新器（`main/app-update.ts`）已能用，改品牌即可 |
| 风险 | 换壳要重做浏览器、PTY 视图、签名、更新与崩溃处理，收益只是安装包更小 |

结论：Electron 保留；把「包体 ≤150MB、冷启动 ≤3s、空闲 ≤300MB」作为性能门禁，而不是靠换壳解决。

### 1.3 UI 框架：保留 React 19（不换 Svelte / Solid / Vue）

| 理由 | 说明 |
| --- | --- |
| 迁移成本 | 文件树、编辑器、Diff、终端、Markdown、审批卡都是 React；换框架等于全部重写 |
| 生态 | CodeMirror 6、xterm 6、react-markdown、虚拟列表、无头原语在 React 上最完整 |
| 参照实现 | Orca 与 T3 Code 都是 React，交互可以直接对照源码，而不是隔着框架翻译 |
| 可替代性 | 对外产品需要能招人、能外包；React 是最大公约数 |

### 1.4 具体清单

| 层 | 选型 | 状态 | 理由 |
| --- | --- | --- | --- |
| 构建 | electron-vite 5 + Vite 7 | 保留 | 现有配置已支持主进程 / preload / renderer 三段构建与按需 chunk |
| 语言 | TypeScript 5 + zod | 保留 | 协议单一事实源，跨 core / daemon / MCP 复用 |
| 路由 | TanStack Router（hash history） | 新增 | 线程、右栏标签、设置页都可深链；类型安全；Electron 下用 hash 路由 |
| 无样式原语 | Base UI（T3 Code 同款） | 新增 | Dialog / Menu / Tabs / Tooltip / Popover 的可访问性与焦点行为不自己造；不带主题 |
| 视觉 | CSS 变量令牌 + CSS Modules | 保留令牌，新增模块化 | 令牌继续以 `styles.css` 的 `:root` 为唯一来源；新组件用 CSS Modules 隔离，不用内联样式 |
| 状态 | zustand 5，按域拆分 | 保留 | 流式事件驱动，不需要查询缓存；分域后可单独测试 |
| 服务端数据 | 轻量 `useRpc` hook | 新增 | 请求 / 订阅都走现有 JSON-RPC；不引入 TanStack Query（缓存失效模型与流式事件不匹配） |
| 列表 | @tanstack/react-virtual | 新增 | 会话时间线、文件树、Diff 都需要虚拟化；Orca 同款 |
| 拖拽 | dnd-kit | 按需 | 右栏标签排序、文件拖入输入区 |
| 编辑器 | CodeMirror 6 | 保留 | 体积远小于 Monaco，现有 Diff / Markdown 已接好 |
| 终端 | xterm 6 + addon-fit | 保留 | 已跑通 ConPTY |
| Markdown | react-markdown + rehype + lowlight | 保留 | 现有降级与安全策略（sanitize）不动 |
| 富文本输入 | tiptap | P1 可选 | T3 的输入框实时渲染 Markdown；首版先保留纯文本 + 行内提示，避免为了输入框引入重依赖 |
| 图标 | lucide | 保留 | 已统一 |
| 测试 | vitest + Testing Library | 新增 Testing Library | 组件级测试；vitest 已存在 |
| 端到端 | Playwright（Electron） | 新增 | 对外产品必须有可重复的安装 / 启动 / 对话 / 验收链路 |
| 可观测性 | electron crashReporter + 结构化日志 | 新增 | 本地日志脱敏；崩溃上报默认关闭，首启告知后可选开启 |
| 更新 | 现有 `AppUpdater` + 自有 feed | 改造 | 必须替换写死的 `RELEASES_REPO = 'flyhero/antumi'`，改为自有仓库与签名校验 |
| 打包 | electron-builder 26 + NSIS | 保留 | 已能出包；补签名与 per-user 安装 |

### 1.5 明确不引入

| 技术 | 不引入的原因 |
| --- | --- |
| Next.js / Remix | 没有 SSR / SEO 需求，Electron 内运行；引入服务端渲染只会增加复杂度 |
| tRPC | 协议已经用 zod 跨进程复用，再包一层没有收益 |
| Redux / Jotai | zustand 已够用，换状态库不产生用户价值 |
| Tailwind | 新壳与旧面板会形成两套样式体系；令牌制 + CSS Modules 已能满足设计纪律。若后续确需工具类，用 Tailwind 4 的 `@theme` 消费同一份令牌，且一次性替换，不混用 |
| Monaco | 体积与 worker 成本高；CodeMirror 6 已覆盖编辑与 Diff |
| Tauri | 见 1.2 |
| Effect / effect-atom | T3 的取舍依赖其整体运行时；在本项目引入会与 zustand + RPC 形成两套并发模型 |
| 组件主题库（shadcn 默认外观） | 会得到「另一个通用后台」的外观。需要的是原语，不是主题；若追求组件数量，用 Radix + shadcn 只拷代码并全部换成本项目令牌 |

### 1.6 新壳目录

```
packages/desktop/src/renderer-next/     新壳，独立入口（单独 vite root 或独立 html 入口），与旧 renderer 并存
  app/          AppShell、路由、命令面板、快捷键
  ui/           令牌封装、原语（Button/Menu/Dialog/Field）、布局
  thread/       线程列表、线程视图、输入区、轮次时间线
  evidence/     Turn 证据、Diff、批注、检查、验收
  dock/         右栏容器与标签（文件/Git/浏览器/终端/子执行/检查）
  agents/       AgentPicker、兼容矩阵、安装检测
  settings/     设置信息架构
  state/        分域 store、RPC 客户端
  migrate/      从旧 renderer 迁移过来的工具面板（换容器，保逻辑）
```

旧 `renderer/` 只保留会话、任务与工具面板，作为 R1–R2 的回退；对应新壳能力验收通过后逐页删除，R4 清空。

## 2. 核心循环（可验收工作台）

```
新建线程 → 发消息 → 轮次结束
   → 本轮改了什么（Turn 证据）
   → 跑检查（命令、退出码、指纹）
   → 接受 / 退回（退回带证据回到线程）
```

- **证据**：起始 HEAD + 工作区指纹、结束指纹、改动文件、diff 快照、跨轮次仍有效的检查。
- **检查**：结果绑定指纹；HEAD 或工作区变化后自动标为「过期」，不可用于接受。
- **接受**：任务与普通线程都支持；普通线程的「接受本轮」只记录证据，任务才迁移状态。
- **退回**：一键把检查输出 + 本轮 diff + 失败文件发回线程，继续修复。
- **不承诺**：不自动提交、不自动推送、不把「未配置检查」伪装成通过。

术语统一：线程（Thread）、轮次（Turn）、证据（Evidence）、检查（Check）、验收（Acceptance）。

> 差异化不在补齐 Orca/T3 Code 的执行层功能，而在让 Agent 在真实运行的项目里闭环工作：共享 Environment、语义化浏览器/终端工具、人可接管、Turn Trace。验收是这条闭环的结果层，不是架构中心。完整设计见 `design/2026-12-07-agent-native-environment.md`。

## 3. 模块迁移表

| 模块 | 方式 | 阶段 |
| --- | --- | --- |
| App 壳、侧栏、导航、状态栏 | 新写 | R1 |
| 线程列表、项目分组、草稿线程 | 新写 | R1 |
| 线程视图、时间线、工具卡、审批卡 | 新写容器 + 迁移渲染逻辑 | R1 |
| 输入区、斜杠命令、@ 提及、附件 | 新写 | R1 |
| 右栏 Dock 容器与标签 | 新写 | R1 |
| 命令面板、快捷键地图 | 新写 | R1 |
| AgentPicker、兼容矩阵、安装检测 | 新写 | R1 |
| Turn 证据、本轮 Diff、批注、验收面板 | 新写 | R2 |
| 文件树、编辑器、文件搜索 | 迁移 | R2 |
| Git / Diff / 暂存 / 提交 | 迁移 | R2 |
| 浏览器面板（保留宿主与接管） | 迁移 | R2 |
| 终端面板 | 迁移 | R2 |
| 子执行视图 | 迁移并改造 | R2 |
| 设置页信息架构 | 新导航 + 迁移各页 | R2–R3 |
| Worker 编排、CLI、ACP | 扩展 core | R3 |
| 首启、更新、崩溃、i18n | 新写 | R4 |
| 团队、讨论、频道、来源、宠物、弹幕、插件、知识库、例程 UI | 删除 | R0 |

**删除与旧壳并存的约束（R0 必须遵守）：**

- 删一个 core 服务，必须在同一次变更里删掉旧 renderer 对它的全部引用、对应 RPC、协议字段与设置页，否则 typecheck 和构建都会失败。
- 涉及协议字段删除或 RPC 移除时，按 `PROTOCOL_VERSION` 规则升版本；这是本产品自有协议，不需要兼容 Antumi 客户端。
- 先做依赖审计（`rg` 引用计数 + 各服务测试），再按「服务 → RPC → 协议 → 旧 renderer 页面 → 脚本」的顺序删，每块跑一次 `pnpm typecheck` 与对应测试。
- 删除期间旧壳仍要能启动、能聊天，作为新壳未完成时的回退；做不到就说明删除顺序错了。

## 4. 开源产品化补齐

### 4.1 法务与品牌（R0，必须先做）

| 事项 | 要求 |
| --- | --- |
| Antumi（Apache-2.0） | 保留 `LICENSE`；新增 `NOTICE` 说明基于 Antumi 修改；修改过的文件加声明；分发附第三方许可清单 |
| 本项目（Apache-2.0） | 全仓沿用 Apache-2.0；不改为 MIT，避免与派生作品的声明义务打架 |
| Orca / T3 Code（MIT） | 只借鉴交互；若移植代码，逐文件记录来源与 MIT 声明；不得使用其名称、图标、字标 |
| 字体 | Inter / Geist Mono 为 OFL，随包保留许可证 |
| 品牌 | 自有 productName、appId、图标、域名、安装目录、协议、单实例标识；与 Antumi / Orca 可并装；README 明确「非 Antumi / Orca / T3 官方项目」 |
| 数据 | 自有目录；不读取或改写他人配置；提供导出与删除 |

补充：`RELEASES_REPO` 目前写死为 Antumi 的仓库，必须在 R0 改掉，否则更新器会把用户带到别的产品。

### 4.2 分发与更新（免费开源）

- NSIS per-user 安装，无需管理员权限；卸载保留用户项目与 Agent 登录态。
- GitHub Releases 作为唯一分发与更新源；每个 release 附 `SHA256SUMS`，更新器校验后再安装；保留预发布通道。
- 代码签名：R4 申请免费开源签名服务（如 SignPath Foundation，需审核）；未获批准前发未签名包，README 写明 SHA256 校验与 winget 安装方式。
- 日志只在本地，脱敏 token、URL 参数、绝对路径中的用户名；用户手动导出后贴到 issue。
- 不做遥测、不做自动崩溃上报、不做账号体系与计费。

### 4.3 首启与支持

- 检测已安装的 Agent（版本、登录状态、路由来源），给出一键冒烟。
- 选择工作目录；可导入已有项目，不导入 Antumi 的会话数据。
- 帮助、反馈走 GitHub Issues / Discussions；提供日志导出与版本、更新状态。
- i18n：zh-CN + en 第一天可用，文案走 `shared/messages.ts`，不写死在组件里。

### 4.4 开源工程

| 事项 | 决定 |
| --- | --- |
| 仓库 | R0–R1 私有；R2 止损点通过后公开；公开前做一次仓库卫生检查（个人绝对路径、构建产物、`attic/`、日志与截图） |
| CI | GitHub Actions：`typecheck` / `vitest` / Windows 构建；发布工作流自动产出 NSIS 包与校验文件 |
| 贡献 | `CONTRIBUTING.md`、issue / PR 模板、`CODE_OF_CONDUCT.md`、`SECURITY.md`、DCO |
| 文档 | 双语 README + `docs/`；每版 `CHANGELOG.md`；已知限制与 Agent 兼容矩阵单独成页 |
| 发布 | 语义化版本；`v0.1.0-preview` 在 R2 后，`v0.1.0` 在 R4 后；发布说明由 CHANGELOG 汇总 |
| 维护 | 单人维护，issue 不承诺响应时间；用「实验」标记未验证的 Agent 与功能 |

### 4.5 Agent 支持策略

- 保留全部 17 个适配器；AgentPicker 是一等界面，显示能力而不是只显示名字。
- 能力矩阵：模型、权限模式、图片、thinking、usage、可否终端、是否支持委派；不支持的项收起，不假报。
- P1 增加通用 ACP 接入：新 Agent 只要能说 ACP，就不需要改 core；适配器目录继续保留自定义实现（Claude / Codex 等有原生协议）。
- 每个 Agent 一条冒烟用例：安装检测 → 发起一轮 → 工具调用 → 取消 → 恢复。

## 5. 里程碑（单人全职，估算）

| 阶段 | 内容 | 验收 | 周 |
| --- | --- | --- | --- |
| R0 清理与法务 | 删非目标服务；改更新源；LICENSE / NOTICE / 品牌 / 数据目录；冻结引擎与版本号 | typecheck 通过；导航无 Antumi 词汇；更新器不再指向 Antumi | 2 |
| R1 新壳 | 壳、线程、输入区、Dock、命令面板、AgentPicker、聊天⇄终端 | 新建线程、流式、审批、切换入口、重启恢复 | 3.5 |
| R2 证据链 | Turn 模型、本轮 Diff、批注、检查绑定、验收面板、工具面板迁移 | 改文件 → 本轮 diff → 批注 → 修复 → 检查 → 接受 | 3 |
| **止损点** | 自用一周，跑评估文档 §9 的相似度自检 | 三项自检达标 | — |
| R3 编排与扩展 | Worker、CLI、ACP、多模型并行、handoff | 派 2 个 worker 并汇总；新 ACP Agent 可接入 | 3 |
| R4 产品化与开源发布 | 签名申请、GitHub Releases 更新、i18n、首启、E2E、性能、CI、贡献流程 | 安装 / 升级 / 回退通过；E2E 全绿；仓库可公开 | 3 |
| R5 内测 | 10–20 名真实用户，修阻断问题；winget / scoop 清单 | 崩溃与更新失败可定位；issue 有响应模板 | 2 |

合计约 16.5 周，加缓冲按 **17–19 周**。其中约 8.5 周（R0–R2）就能判断产品方向是否成立。

## 6. 质量与性能门禁

| 指标 | 目标 |
| --- | --- |
| 冷启动到可交互 | ≤3s（SSD / 16GB / 1366×768） |
| 空闲内存 | 主进程 + renderer ≤300MB；后端 ≤150MB |
| 安装包 | ≤150MB |
| 流式渲染 | 60fps，整条时间线不重渲染 |
| 会话切换 | ≤100ms |
| E2E | 安装 → 首启 → 对话 → 验收 → 升级，全部可重复执行 |
| 兼容 | Windows 10/11、100%/125%/150% 缩放、中英、浅色/深色 |

## 7. 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 删除面过大 | core 编译或运行异常，Antumi 词汇回流 | R0 单独阶段；按服务边界删；每块跑测试；`attic/` 回退；见 §3 删除约束 |
| 新壳丢细节 | 审批卡、工具卡、Markdown 功能倒退 | 工具面板迁移优先于「好看」；维护功能对照表；R2 就做 E2E |
| 单人 17–19 周 | 注意力断档，开源项目烂尾 | 8.5 周止损点；P0 冻结；R3 不插队；每个阶段都能独立发布 |
| 未签名安装包 | SmartScreen 拦截，下载转化低 | 先申请免费开源签名服务（如 SignPath）；退路是 SHA256 + winget + README 说明 |
| 公开后与 Antumi 对比 | 被认为只是换皮，开源口碑受损 | 公开放在 R2 之后，并用评估文档 §9 的三项自检作为公开门槛 |
| 法务 | 分发被下架 | R0 完成许可与商标审计；不使用他人名称与图标 |
| 上游漂移 | Antumi 修了安全漏洞或 Agent 协议 | 引擎冻结但保留 cherry-pick 通道，每季度一次 |
| 多 Agent 质量参差 | 用户认为「支持」但实际不可用 | 能力矩阵 + 冒烟用例 + 明确标注「实验」 |
| 开源维护负担 | issue / PR 挤占开发时间 | 单人维护不承诺响应时限；模板分流；「实验」功能不接 bug 承诺 |

## 8. 下一步（本周）

1. 名称四项检查（GitHub 组织、npm 包名、域名、商标），锁定公开名与 `appId`、数据目录。
2. 出三个页面原型：线程页（含轮次证据）、右栏 Dock、验收面板——先定布局再写组件。
3. 写 R0 删除清单（按 core 服务 → protocol → desktop → 脚本的顺序），并列出每个删除的验证命令。
4. 审计 Antumi 的许可与品牌资产，产出 `NOTICE` 与 `THIRD-PARTY-NOTICES` 初稿。
5. 建立可回退基线：当前仓库没有任何提交，先做首个提交并打 `baseline-antumi-0.22.4` 标签，再开始删除；同时搭 CI 骨架（typecheck / test / Windows build）与仓库卫生检查脚本（个人路径、构建产物、日志）。

## 9. 本次交付说明

只新增与更新本方案文档，无代码、SQL、配置或依赖变更；属文档任务，不触发回归验证。技术栈结论基于对 Workbench 现有依赖、Orca 与 T3 Code 的 `package.json` 和用户文档的只读核对；未安装运行 Orca / T3 Code 做手感对照。

静态自查发现并已修正的点：

- 上一版评估把「轮次 diff」当作 T3 Code 没有的能力，核对 `docs/user/diffs.md` 后已在评估文档改正。
- 现有更新器写死 Antumi 仓库（`main/app-update.ts` 的 `RELEASES_REPO`），对外产品必须先改，否则升级会把用户带错产品；已写入 R0。
- 原方案按收费产品写了签名、遥测、授权与灰度；改为免费开源后，已删除计费 / 授权 / 遥测，签名改为免费开源签名与未签名退路，更新源改为 GitHub Releases。
- 公开名称定为 **Assay Workbench**：npm `assay-workbench` 可用；GitHub 仓库用 `assay-workbench`，因为用户 `assay` 已被占用；`assay`、`touchstone`、`signoff`、`docket`、`verdict` 等单词在 npm 均已被占用；`getassay.dev` 已被占用，`assayworkbench.dev` 待注册验证，商标检索仍未做。
- 基线提交与标签已建立：`fafeb50` / `baseline-antumi-0.22.4`。
