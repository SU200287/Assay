# Assay：让 Agent 在真实环境里闭环工作

> 日期：2026-12-07 · 状态：架构方向
> 取代「验收优先」。验收是结果层的产物，不是架构中心。

## 一句话

**Orca 管理 Agent，T3Code 和一个 Agent 聊天，Assay 让 Agent 在真实运行的项目里自己看见结果。**

不是给 Agent 更多工具，而是让浏览器、终端、开发服务器、日志和页面状态成为 Agent 与用户**共用的同一个环境**；Agent 能操作、能观察、能反复验证，人能在旁边看、随时接管。

## 用户真正要的场景

- 「这个 bug 在页面上复现一下，跟踪到根因再修。」
- 「你刚做的功能，去浏览器里点一遍，确认真的能用。」
- 「边做边看效果，不要写完一大段再让我测。」
- 「我不知道怎么启动这个项目，你启动好、打开页面、告诉我地址。」

这些不是「验收界面」能解决的；需要底层环境架构支持。

## 已有能力：不要再造一遍

Antumi 引擎里已经存在大量 Agent 侧能力，Assay 应该复用并补齐环境层：

| 已有 | 位置 | 能做什么 |
| --- | --- | --- |
| Agent 浏览器工具 | `core/src/mcp-browser-tools.ts` | navigate / snapshot / click / type / press / scroll / screenshot / console / tabs |
| 浏览器 RPC 与宿主 | `protocol/src/browser.ts`、`desktop/src/main/browser/*` | 会话级标签页、原生 `WebContentsView`、站点策略、用户接管 |
| Agent 终端工具 | `core/src/mcp-terminal-tools.ts` | 在用户可见的终端里运行、读取、停止命令 |
| 端口 | `ports.list` | 知道本机在监听哪些端口 |
| 预览 | `antumi_show_preview` | 把 HTML/图片预览给用户 |
| 项目配置 | `project.json` 的 setup/check | 安装与检查命令 |
| 技能 | 本地/推荐 skills | 给 Agent 的操作手册 |

**缺口不是工具本身，而是：**

1. 项目没有「怎么启动、启动后地址是什么」的配置。
2. 没有 Environment 生命周期：谁启动、何时就绪、端口冲突、崩溃重启、结束清理。
3. Agent 不知道「这个项目应该在浏览器里怎么验」；没有 Playbook。
4. 浏览器、终端、日志在 UI 与 Agent 之间不是同一个共享状态。
5. 一次回合里的浏览、点击、截图、console、测试没有形成可回看的轨迹。

## 架构中心：Environment

一个会话/任务拥有一个 Environment；它是可复用、可观测、可恢复的。

```ts
type Environment = {
  id: string
  conversationId: string
  projectPath: string
  status: 'stopped' | 'starting' | 'running' | 'failed'
  // 项目怎么跑：来自 project.json，或 Agent 提议后由用户确认
  command: string
  cwd: string
  // 启动后解析出来
  port: number | null
  url: string | null
  terminalId: string | null
  browserTabId: string | null
  startedAt: number | null
  lastError: string | null
}
```

Environment 不是新造一个进程系统，而是组合已有部件：

```
project.json (dev/url/ready)
        ↓
EnvironmentService (core)
  ├─ terminals.open(command, cwd)      ← 已有
  ├─ ports.list / health check          ← 已有
  ├─ browser.watch / browser.newTab     ← 已有
  └─ 状态 / 日志 / 轨迹通知              ← 新增薄层
```

### 项目运行配置（协议扩展）

`ProjectConfig` 增加可选字段，不影响旧核心：

```ts
type ProjectConfig = {
  setup?: string          // 已有
  check?: string          // 已有
  dev?: string            // 新增：开发服务器命令
  url?: string            // 新增：页面地址，可含 {port}
  ready?: string          // 新增：就绪判断，如 HTTP 200 或输出匹配
  env?: Record<string, string> // 新增：启动环境变量
}
```

没有配置时，Agent 可以读取 `package.json` 提议一个配置，用户在 UI 确认后写入 `project.json`；写入需要信任确认（沿用 projects.writeConfig）。

## Agent 侧的五个环境工具

复用现有 browser/terminal 工具，只补环境生命周期：

| 工具 | 作用 |
| --- | --- |
| `antumi_env_start` | 按项目配置启动开发服务器，等到就绪，返回 URL 和端口 |
| `antumi_env_status` | 当前是否运行、URL、端口、最近错误、日志尾部 |
| `antumi_env_open` | 在会话浏览器里打开当前环境 URL（内部仍调用 browser_navigate） |
| `antumi_env_logs` | 读取开发服务器日志尾部；失败时帮助定位启动错误 |
| `antumi_env_stop` | 停止开发服务器，清理端口 |

浏览器操作仍走已有工具：`browser_snapshot`、`browser_click`、`browser_type`、`browser_screenshot`、`browser_console`。不新增一套。

### Playbook：把「怎么验」写进 Agent 上下文

Environment 就绪时，Agent 的系统上下文自动带上：

```text
当前项目已在 http://localhost:5173 运行。
做 UI 改动后：
1. 用 browser_navigate 打开该地址；
2. 用 browser_snapshot 找到相关元素，点击/输入复现路径；
3. 用 browser_console 检查报错，用 browser_screenshot 记录结果；
4. 修改代码后刷新页面重新验证，直到预期成立。
```

再提供两个可复用 Playbook（skill/项目指令）：

- **bug-repro**：复现 → 记录 console/network/截图 → 定位 → 修复 → 重新复现验证。
- **feature-verify**：按需求列出操作路径 → 在浏览器走一遍 → 截图/console 证据 → 标记通过/失败。

Playbook 不是提示词堆砌：它可以要求 Environment 提供 URL、要求 Agent 产出结构化证据，验收层读取这些证据。

## 人机共享同一个环境

- Agent 打开的标签页，用户在右栏看到的是同一个页面，不是另一份截图。
- 状态显示「Agent 正在操作 / 你已接管」；用户可以点击「接管」，Agent 收到暂停/交还提示。
- 终端也是共享的：Agent 跑的 dev server 在终端里可见，用户可以看日志、按 Ctrl+C。
- Agent 的截图、console 错误、网络失败自动进入本轮时间线；用户不需要另开 DevTools。

## 人的接管：任何需要人填写的步骤

登录只是例子。单据号、业务主键、手机验证码、图形验证码、支付确认、隐私同意、提交前的最终确认——凡是**只能由人提供或决定**的步骤，Agent 都不能猜、不能索要敏感值，也不能干等。接管必须是环境协议的一部分。

### 规则

- Agent **永远不读取、不填写、不转述**密码、验证码、支付信息；这类字段在 snapshot、日志、轨迹里一律遮蔽。
- Agent 先从对话、任务、文件和页面上下文里找值：能确定的普通业务字段（单据号、业务主键）自己用 `browser_type` 填入，不打扰用户。
- 只有值缺失、无法确定、属于敏感信息（密码/OTP/支付），或必须由人确认时，才调用 `browser_request_user` 交还控制权，说明「缺什么、在哪里填、填完怎么继续」；当前回合暂停。
- 用户在同一标签页里直接输入。值默认不进入 Agent 上下文、聊天记录或 Trace；用户显式选择共享时才可传回。
- 用户完成后，核心按恢复条件**自动交还控制权并继续 Agent 回合**；没有可检测条件时，用户点「完成，继续」。
- 恢复时给 Agent 一份新的页面快照和一句「用户已完成填写」，默认不包含输入值。Agent 通常不需要知道值，只需要继续操作页面；确实需要时由用户显式共享。

### Handoff 对象

```ts
type BrowserHandoff = {
  id: string
  tabId: string
  state: 'requested' | 'user-driving' | 'detected' | 'resuming' | 'done' | 'cancelled'
  reason:
    | 'credentials'   // 用户名、密码
    | 'otp'           // 短信/邮箱验证码、2FA
    | 'captcha'
    | 'input'         // 单据号、业务主键等：Agent 不知道、需要人补的普通输入
    | 'confirmation'  // 提交前需要人确认
    | 'payment'
    | 'consent'
    | 'other'
  message: string | null
  // 可选：告诉用户要填哪个字段，便于高亮
  target: { description: string; selector?: string } | null
  requestedAt: number
  // 恢复条件；为空时只等用户点「完成，继续」
  resumeWhen: {
    fieldFilled?: string      // 这个字段非空，如 #doc-number
    urlIncludes?: string
    selector?: string         // 完成后才会出现的元素
    selectorGone?: string     // 填写前才有的元素
    text?: string             // 页面上出现的确认文字
    cookie?: string
  } | null
  resumedAt: number | null
}
```

`BrowserTab` 增加可选 `handoff`；旧核心不返回，客户端按没有处理；新增能力用 feature flag `browser-handoff` 标记。

### 流程（以单据号为例）

```text
Agent: browser_snapshot → 发现「单据号」输入框，自己无法得知
Agent: browser_request_user({
          reason: 'input',
          message: '请填写单据号并提交，完成后我会继续查询',
          target: { description: '单据号', selector: '#doc-number' },
          resumeWhen: { fieldFilled: '#doc-number', urlIncludes: '/detail' }
        })
        ↓ 回合暂停，标签页标记「等你填写」
用户: 在同一个标签页输入单据号并提交
        ↓ 核心观察字段、URL、DOM
核心: 条件满足 → state=detected → 自动 handBack
        ↓ 新回合：新快照 + 「用户已完成填写」
Agent: 继续查询、核对、下载、验证
```

### 恢复检测

优先级从高到低：

1. Agent 指定的 `resumeWhen`：字段非空、URL 命中、完成后元素出现、填写前元素消失、确认文字出现、cookie 出现。
2. 用户点击「完成，继续」——最可靠，必须有。
3. 兜底启发式：页面发生导航且目标字段非空；只用于提前提示，不单独自动通过。

自动恢复前留 2–3 秒可取消；恢复后如果 Agent 发现条件并未真正满足，可以再次请求接管。

### 安全

- 密码/OTP 字段在 snapshot 中替换为 `[masked]`；用户操作期间 Agent 的截图请求被拒绝，避免截到输入中的凭据。
- Trace 默认只记录「用户完成了 input handoff」及字段名，不记录输入值；用户显式共享才记录值。
- 站点仍需用户确认；第三方登录跳转同样按站点策略处理。
- 用户接管期间 Agent 的其他浏览器调用返回 `browser-user-driving`，不排队、不偷偷重试。

## 轨迹（Trace）是验收的地基

每一轮记录：

```ts
type TurnTrace = {
  turnId: string
  environmentId: string
  events: Array<
    | { kind: 'command'; command: string; exitCode: number | null }
    | { kind: 'navigate'; url: string }
    | { kind: 'action'; action: 'click' | 'type' | 'scroll'; ref: string }
    | { kind: 'screenshot'; attachmentId: string }
    | { kind: 'console'; level: string; text: string }
    | { kind: 'network'; url: string; status: number | null }
    | { kind: 'check'; command: string; status: 'passed' | 'failed' }
  >
}
```

验收单以后从 Trace 生成：某项标准有没有证据，直接看轨迹，不再靠 Agent 自述。但 Trace 的第一价值是让 Agent 自己回看，不是给人打分。

## 三个必须先支持的闭环

### 1. Bug 复现与修复

用户给出 URL/描述 → Agent 启动环境、打开页面、按步骤操作、抓 console/网络 → 定位代码 → 修复 → 重新操作验证 → 截图对比。

### 2. 功能完成后的自测

Agent 实现功能 → 读取项目运行配置 → 打开页面 → 按验收标准操作 → 记录成功/失败 → 失败则继续改；用户看到的是过程和证据，不只是「已完成」。

### 3. 边做边看

Agent 每完成一小步就刷新/截图/读 console，而不是写完整套代码才让用户发现页面是空的。Environment 和浏览器会话跨回合保持，刷新成本低。

## 底层改造清单（P0）

1. **协议**：`ProjectConfig` 增加 `dev/url/ready/env`；新增 `Environment` 类型与 `environments.start/status/logs/stop/open` RPC；`BrowserTab` 增加 `handoff`，新增 `browser.requestHandoff` / `browser.finishHandoff`。
2. **core**：`EnvironmentService`，组合 terminals/ports/browser，不新造进程管理；启动等待、端口冲突、崩溃、清理。
3. **MCP**：新增五个 `antumi_env_*` 工具；新增 `browser_request_user`；Environment 注入 Agent 上下文；内置 bug-repro / feature-verify Playbook。
4. **新壳**：会话头部/右栏显示 Environment 状态（运行中、URL、日志、停止）；浏览器面板显示 Agent 驱动/用户接管/「等你登录」；用户完成后自动恢复；截图和 console 进入消息流。
5. **Trace**：环境事件与浏览器操作按回合记录，先供 Agent/用户回看，再供验收层；不记录任何凭据。
6. **无头**：EnvironmentService 不依赖 Electron；桌面用 `WebContentsView`，服务器用 headless Chromium 宿主。

### P0 完成标准

- 一个真实前端项目，不改任何命令，Agent 能自己启动、打开 localhost、复现一个 UI bug、修好并重新验证。
- 整个过程中用户能在新壳里看到同一个浏览器页面、终端日志和截图，并能接管。
- 已知的普通值 Agent 自己填；不知道的单据号/OTP/登录才请求接管 → 用户输入并提交 → 恢复条件满足 → Agent **自动恢复**并继续操作；凭据默认不进入聊天、快照或 Trace。
- 不再需要用户手动启动 dev server 或把 URL 贴给 Agent。
- 验收单/trace 是该过程的副产物，不是额外工作。

## 明确不做

- 不再重写浏览器/终端/Playwright 能力；复用 `mcp-browser-tools`、`mcp-terminal-tools` 和 browser host。
- 不把「验收队列」做成产品首页；验收是环境闭环之后自然产生的结果。
- 不追求功能数量对齐 Orca；环境闭环是差异化，其他面板够用即可。

## 与 Orca / T3Code 的差别

- Orca 的浏览器和终端主要是人的面板，Agent 的浏览器能力与人的视图、环境生命周期没有合成一个对象。
- T3Code 是单会话客户端，没有项目环境编排。
- Assay 的护城河是：**同一个 Environment + 同一份 Trace + Agent 可用的语义工具 + 人可接管**。Agent 越强，这个闭环越值钱；这不是多一个按钮能追上的。
