// Claude Code reports its slash commands and bundled skills in English. The composer menu shows
// the description under each command, so known ones are shown in Chinese; anything else (the
// user's own commands, plugin commands) keeps the CLI's wording. Each entry also matches the
// English prefix so a user's own command or skill sharing a built-in name is left untouched.
const CJK = /[㐀-鿿]/

const KNOWN: Readonly<Record<string, readonly [string, string]>> = {
  advisor: ['let claude consult a stronger model at key moments', '让 Claude 在关键节点咨询更强的模型'],
  agents: ['(removed) ask claude to create/manage subagents', '（已移除）让 Claude 创建/管理子 Agent，或编辑 .claude/agents/'],
  'artifact-diagramming': ['diagramming know-how for artifacts', 'Artifact 绘图指南：什么时候值得插图、如何画出真实机制，以及让图形清晰易读的内联 SVG 技巧'],
  'auto-mode-setup': ['teach auto mode about your environment', '让自动模式了解你的环境，并可调整规则'],
  autocompact: ['set how full the context gets before auto-summarizing', '设置上下文占用到多少时自动摘要压缩'],
  batch: ['research and plan a large-scale change', '研究并规划大规模改动，然后并行派给 5–30 个隔离 worktree 中的 Agent，各自提交 PR'],
  brainstorming: ['you must use this before any creative work', '在任何创作型工作（做功能、写组件、加功能或改行为）之前必须先使用：探索意图、需求和设计'],
  clear: ['start a new session with empty context', '开启空白上下文的新会话；循环任务会保留，旧会话仍可在 /resume 中找到'],
  'claude-api': ['reference for the claude api', 'Claude API / Anthropic SDK 参考：模型 ID、价格、参数、流式输出、工具使用、MCP、Agent、缓存和迁移'],
  'code-review': ['review the current diff', '审查当前 diff 或指定的 PR、分支、路径中的正确性 bug，也可指出违反 CLAUDE.md 规则和可清理之处'],
  'codebase-memory': ['use the codebase knowledge graph for structural code queries', '用代码知识图谱做结构化查询：探索代码库、理解架构、查找函数、追踪调用链和影响面'],
  color: ['set the prompt bar color for this session', '设置本次会话的提示条颜色'],
  compact: ['free up context', '通过总结当前对话腾出上下文，可附带自定义总结要求'],
  config: ['set a setting by key', '按键值设置配置项'],
  context: ['show current context usage', '查看当前上下文占用'],
  dataviz: ['use this skill whenever you are about to create any chart', '制作任何图表、图形、看板或数据可视化前先使用，适用于 HTML、React 或图片等任何媒介'],
  debug: ['enable debug logging for this session', '为本次会话开启调试日志并协助诊断问题'],
  'deep-research': ['deep research harness', '深度研究流程：并行发起网页搜索、抓取来源、对抗性核实结论，并输出带引用的报告'],
  design: ['grant or revoke claude agent access to your design projects', '授予或撤销 Claude Agent 访问你的 Design 项目的权限'],
  'design-consent': ['grant claude agent access to your design projects', '授予 Claude Agent 访问你的 Design 项目的权限'],
  'design-revoke': ['revoke claude agent access to your design projects', '撤销 Claude Agent 访问你的 Design 项目的权限'],
  'design-sync': ['sync a react design system to claude design', '把 React 设计系统同步到 Claude Design：打包真实组件代码（来自 Storybook 或包）并上传'],
  'diagnosing-bugs': ['diagnose hard bugs', '诊断疑难 bug、异常、间歇性失败和性能回退，覆盖复现闭环和只读线上排查'],
  doctor: ["health-check the user's claude code setup", '检查并修复 Claude Code 的安装和配置问题，覆盖终端诊断里的本地检查项'],
  'domain-modeling': ["build and sharpen a project's domain model", '构建和打磨项目的领域模型：讨论代码术语、编写或修订 CONTEXT.md 和 ADR'],
  effort: ["set the model's effort level", '设置模型的推理强度'],
  fast: ['toggle fast mode (opus)', '切换快速模式（Opus）'],
  'fewer-permission-prompts': ['scan your transcripts for common read-only bash and mcp tool calls', '扫描会话记录中常见的只读 Bash 和 MCP 调用，为项目 .claude/settings.json 生成优先允许列表'],
  focus: ['toggle focus view', '切换专注视图：只显示你的提示、摘要和回复'],
  'frontend-design': ['create distinctive, production-grade frontend interfaces', '创建有辨识度、达到生产水准的高品质前端界面；用户要求做网页组件、页面或产物时使用'],
  goal: ['set a goal', '设定一个目标：持续工作直到满足条件'],
  'grill-with-docs': ['a relentless interview to sharpen a plan or design', '通过连续追问打磨方案或设计，同时产出 ADR 和术语表等文档'],
  grilling: ['grill the user relentlessly about a plan', '就方案、决定或想法对你进行连续追问，适合用来压力测试思路，或用户提到 grill 时使用'],
  heapdump: ['dump the js heap to the desktop', '把 JS 堆转储到桌面；Linux 没有桌面目录时保存到主目录'],
  import: ['import config from another ai coding agent', '从其他 AI 编程 Agent 导入配置'],
  init: ['initialize a new claude.md file', '初始化 CLAUDE.md，为代码库生成说明文档'],
  insights: ['generate a report analyzing your claude code sessions', '生成分析你的 Claude Code 会话的报告'],
  'list-agents': ['list subagents, teammates, and other claude sessions', '列出可以发消息的子 Agent、队友和其他 Claude 会话'],
  loop: ['run a prompt or slash command on a recurring interval', '按周期重复运行提示词或斜杠命令（如 /loop 5m /foo）；省略间隔则让模型自行控制节奏'],
  mcp: ['manage mcp servers', '管理 MCP 服务器'],
  model: ['set the ai model for claude code', '设置 Claude Code 使用的模型'],
  orchestration: ['run work in separate orca worker agents', '在独立的 Orca 工作 Agent 中执行任务并回收结果；用于派发任务、并行拆分或监督多个 Agent'],
  'orca-cli': ['operate orca-managed worktrees', '通过 orca 命令行操作 Orca 管理的 worktree、文件夹上下文、终端、仓库、自动化和内置浏览器'],
  'output-style': ['list output styles or switch to one', '列出输出风格或切换到指定风格'],
  'plugin-authoring': ["make a mod: a change to claude's own interface or behaviour", '修改 Claude 自身的界面或行为，如主题、面板、状态栏、提示或命令'],
  ponytail: ['forces the laziest solution that actually works', '强制采用能跑通的最省事方案：最简单、最短、最小改动，只做必要的东西'],
  'ponytail-review': ['code review focused exclusively on over-engineering', '只针对过度设计的代码审查：找出可以删除的重造轮子、多余依赖、空想抽象和死代码'],
  recap: ['generate a one-line session recap now', '立即生成一句本次会话的要点回顾'],
  regression: ['execute acceptance-driven regression verification', '功能开发或 bug 修复完成后，按验收驱动做回归验证；适用于任何项目'],
  'reload-plugins': ['activate pending plugin changes in the current session', '在当前会话中激活待生效的插件改动'],
  'reload-skills': ['pick up skills added or changed on disk during this session', '重新读取会话期间在磁盘上新增或修改的技能'],
  rename: ['rename the current conversation', '重命名当前会话'],
  run: ["launch and drive this project's app", '启动并驱动本项目的应用以确认改动生效；需要运行、启动或截图应用时使用'],
  'run-skill-generator': ['author or improve the run-<unit> skill', '编写或改进 run-<unit> 技能：告诉 Agent 如何构建、启动和驱动本项目的应用'],
  'security-review': ['complete a security review of the pending changes', '对当前分支的待提交改动做一次完整的安全审查'],
  simplify: ['review the changed code for reuse, simplification, efficiency', '审查改动的代码，在复用、简化、效率和层级清理上应用修复；只关注质量，不找 bug'],
  'skill-doctor': ['show which loaded skills are unused and costing context', '列出已加载但未使用、仍在占用上下文的技能'],
  'team-onboarding': ['help teammates ramp on claude code', '根据你的使用情况，帮队友快速上手 Claude Code'],
  'update-config': ['use this skill to configure the claude code harness', '通过 settings.json 配置 Claude Code：自动行为（如每次/每当/之后触发）、权限和环境变量'],
  usage: ['show session cost, plan usage', '查看本次会话费用、套餐用量以及额度消耗来源'],
  'using-superpowers': ['use when starting any conversation', '开始任何对话时使用：规定如何查找和使用技能，回答任何问题前先调用 Skill 工具'],
  verify: ["verify that a code change actually does what it's supposed to", '端到端验证代码改动确实实现了预期效果：驱动受影响的流程并观察实际行为，而不只是跑测试'],
  'workflow-authoring': ['reference for writing a workflow tool script', '编写 Workflow 工具脚本的参考：脚本 API、常见陷阱、恢复机制和质量模式'],
  'workflow-launch-exec': ['execute a server-launched workflow handoff', '执行服务端发起的工作流交接（仅限 workflow_launch 事件会话）']
}

// A description already written in Chinese is the user's own; leave it as it is.
export function claudeCommandDescription(name: string, description: string | null | undefined): string | null | undefined {
  const known = KNOWN[name]
  const line = description?.trim()
  if (!known || !line || CJK.test(line)) return description
  return line.toLowerCase().startsWith(known[0]) ? known[1] : description
}
