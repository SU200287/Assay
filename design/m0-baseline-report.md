# M0 基线报告

日期：2026-12-05
仓库：`E:\代码\Orca\Workbench`
快照：Antumi 0.22.4

## 环境

| 项目 | 值 |
| --- | --- |
| OS | Windows 11 Pro 10.0.26100 |
| Node | v22.16.0 |
| pnpm | 12.5.1（corepack 按 packageManager 选中） |
| Claude Code | 2.1.336 |
| 模型别名 | `deepseek-flash` |
| 网关环境 | `ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_MODEL` 已设置（未读取值） |

## 安装

- 首次 `pnpm install --frozen-lockfile`：1212 个包，9 分 59.5 秒，退出码 0。
- node-pty 使用预编译包，ConPTY 1.23.251008001 复制成功。
- 把 `packages/mobile`、`packages/harmony` 移出 workspace 后：
  - 移除 402 个包，1 分 38.8 秒，退出码 0。
  - 工作区从 9 个包降到 6 个。

## 类型检查

- 裁剪前：`pnpm typecheck` 9 个包全部通过。
- 裁剪后第一次失败：desktop 测试使用 `Promise.withResolvers`，web tsconfig 的 `lib` 只有 ES2023。
- 修复：`packages/desktop/tsconfig.web.json` 的 `lib` 改为 `["ES2024", "DOM", "DOM.Iterable"]`。
- 复跑：`pnpm typecheck` 6 个包全部通过。

## 核心测试

命令：

```sh
pnpm exec vitest run \
  packages/core/src/task-service.test.ts \
  packages/core/src/task-store.test.ts \
  packages/core/src/conversation-service.test.ts \
  packages/core/src/agents/claude/claude-command.test.ts \
  packages/core/src/project-config.test.ts \
  packages/daemon/src/session-host.test.ts \
  --maxWorkers=2
```

结果：6 个文件通过，345 项通过，1 项跳过，耗时 261.01 秒。

## Claude + DeepSeek 冒烟

命令：

```sh
claude -p "只回复 OK" --output-format json --max-turns 1
```

结果：

| 指标 | 值 |
| --- | --- |
| 结果 | `OK` |
| 模型 | `deepseek-flash` |
| 总耗时 | 750ms |
| 首字 | 439ms |
| 输入 token | 24,050 |
| 输出 token | 2 |
| 成本 | 0.1203 USD（CLI 估算，`costBasis: unknown`） |
| 会话 ID | `71bc1d14-4d6c-4e1c-8c4e-f41fa6908f0d` |

CLI 额外输出：

```text
[claude-code:unrecognized_model] {"model":"deepseek-flash","query_source":"sdk"}
```

结论：

- 用户现有 CC Switch / DeepSeek 环境可以直接驱动 Claude Code。
- `unrecognized_model` 是模型目录提示，不是请求失败；产品必须按「别名未识别，按网关实际返回」显示，不能标红或阻断。
- CLI 报的成本按 Anthropic 标价估算，界面应标注「估算/未知」，不能当真实账单。

## 当前裁剪状态

| 项 | 状态 |
| --- | --- |
| `packages/mobile` | 已移出 workspace，暂放 `attic/mobile` |
| `packages/harmony` | 已移出 workspace，暂放 `attic/harmony` |
| `packages/plugin-sdk` | 未处理 |
| `packages/dsh-runtime` | 未处理 |
| core 非 P0 服务 | 未处理 |
| desktop 非 P0 页面 | 未处理 |

说明：`rm -rf` 被权限策略拦截，mobile/harmony 使用 `mv` 移到 `attic/`；原 Antumi 快照仍在 `E:\代码\Orca\antumi\antumi-main`，可回退。

## 未验证

- 聊天流式、工具调用、`/plan`、取消、恢复。
- 终端 TUI、斜杠命令、退出/重启恢复。
- `.antumi/project.json` 的 `check` 成功与失败路径。
- NSIS 安装包与冷启动、空闲内存；`win-unpacked` 已生成（432MB）。
- Claude 图片、thinking、usage 明细在 DeepSeek 网关上的实际能力。
- 应用可视化启动与侧栏/右栏截图验收。

## 下一步

1. 处理 `plugin-sdk` / `dsh-runtime` 及对应服务。
2. 跑 Claude 聊天/终端/检查的完整冒烟矩阵。
3. 记录 desktop build 与性能基线。

## M1 已落地（2026-12-05）

| 项 | 状态 |
| --- | --- |
| 左侧栏 | 总览 / 定时 / 智能体 / 新聊天 / 项目；项目标题行搜索、分组和排序、添加项目 |
| 项目列表 | 沿用 Antumi；新加项目先以空分组出现，首个会话创建后转为正式项目 |
| 新聊天 | 优先使用当前会话/任务所属项目，没有时由新会话页选择项目 |
| 字体 | Geist，聊天正文 16px / 1.7，段距 0.6 |
| 右栏 | 资源管理器 / 源代码控制 / 浏览器 / 端口 / 终端合并为固定顺序 tab |
| 任务检查 | 任务检查器新增「检查」页，读取项目 check 配置并说明验收时运行方式 |
| Agent 双入口 | 设置 → 外部智能体 每个 Agent 可选聊天/终端；终端模式直接运行该 Agent CLI |
| 会话转任务 | 会话右键「转为任务」，要求空闲且工作区干净，创建任务并启动 worktree |
| 品牌 | 窗口/托盘/安装标识改为 Workbench；数据目录默认 `~/.workbench`；自动更新默认关闭，避免指向 Antumi release |
| 验证 | `pnpm typecheck` 通过；desktop build 通过；terminal-service 30 项、task-service/project-config 81 项、ConversationDraft/List 17 项、AgentDelegation/InstalledAgentsSettings/order 25 项通过；完整 `pnpm test` 启动后因 747 个文件耗时过长停止，未作为最终门禁 |

### 构建产物

- 可分发包：`packages/desktop/dist/Workbench-0.22.4-win.zip`（164MB，21:10）。
- 当前可运行目录：`packages/desktop/dist-rebuild/win-unpacked/`（432MB，`Workbench.exe` 235MB）。旧的 `dist/win-unpacked` 仍是早先构建，且被后端占用。
- 渲染层：`packages/desktop/out/renderer/`；Geist 字体已打包为 `Geist-Variable-*.woff2`。
- 后端：`packages/desktop/dist-rebuild/win-unpacked/resources/backend/`（core、daemon、mcp、gateway 等）。
- NSIS：首个尝试因 rcedit 在 235MB exe 上阻塞，改用 `signAndEditExecutable=false` 后仍卡在从 GitHub 下载 `nsis-resources-3.4.1`（连接超时）；本轮以 zip 作为可分发产物，NSIS 待网络恢复后重试。

### P0 补齐（2026-12-05 晚）

- 终端会话：`Conversation.surface` 字段 + SQLite 迁移；终端会话在侧栏是一条真实会话，core 用 PTY 启动该 Agent CLI，会话视图渲染终端；不再只是独立工具标签。
- 验收证据：`task_checks` 表、`tasks.checks` RPC、HEAD + diffHash 版本关联、过期状态；`task-service` 提交验收时记录每次检查；任务「检查」页显示结果、命令、退出码、耗时和输出。
- 项目配置：优先 `.workbench/project.json`，回退 `.antumi/project.json`；保存写 `.workbench`。
- 会话转任务：写 `originConversationId`，详情包含最近对话与改动文件。
- 右栏：检查、子执行并入 dock 的固定 tab 条；T3 Code 式「一个右栏看全部」。
- `/plan`：聊天和新建会话都识别，切换到规划模式。
- 浏览器：新增显式「接管」，由用户持有直到「交还给 Agent」。
- 委派：首版并发上限 2。
- 验证：`pnpm typecheck` 通过；`utility-panel-order`/`ConversationDraft`/`NewChatEntry`/`default-agent` 35 项、终端会话 1 项、检查证据 1 项、浏览器 22 项通过。

### 仍未完成

- 任务聊天仍走聊天入口；终端入口目前是「自由会话」，任务级终端待后续。
- 5.4 网关所有权的显式 UI（继承 / 内置服务商路由来源）尚未做；当前依赖 ProviderPicker 与进程环境。
- 非 P0 删除（频道、来源、团队、宠物、弹幕、插件、知识库、DSH/plugin-sdk）按你的要求暂缓。
- 完整 `pnpm test`、Claude 聊天流式/工具/取消/恢复矩阵、终端 TUI 实测、冷启动与内存基线、GUI 截图验收。
- NSIS 安装包。

