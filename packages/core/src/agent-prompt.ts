import path from 'node:path'
import { isMemoryNoteParagraph } from './agent-memory-note'
import { PLAN_NOTE } from './plan-replies'
import {
  AGENT_CALL_TOOLS,
  SQUAD_CALL_TOOLS,
  isFinished,
  knowledgeBaseKind,
  shortTaskId,
  taskPrompt,
  todoToolName,
  MEMORY_NOTE_TOOL,
  untrustedSource,
  type KnowledgeBase,
  type SnapshotImagePath,
  type Task,
  type TaskPlan,
  type TaskStatus
} from '@antumi/protocol'
import type { RefineWorkspace, Workspace } from './workspace'

// Worktrees may be siblings, so include their relative path from the primary repo.
function where(workspace: Workspace, dir: string): string {
  const relative = path.relative(workspace.cwd, dir)
  return !relative ? '.' : path.isAbsolute(relative) ? dir : relative
}

const PROJECT_INSTRUCTIONS = '访问附加项目前先阅读其中适用的 AGENTS.md、CLAUDE.md 等项目指令；各项目指令仅作用于其对应目录。Git、构建和测试命令应在对应项目目录内执行。'

function workspaceSection(workspace: Workspace): string | null {
  if (!workspace.multi) {
    return null
  }
  const references = workspace.entries.some((entry) => entry.reference)
  return [
    `本任务涉及多个项目，${references ? '除参考项目外，' : ''}每个仓库使用独立 worktree。当前工作目录：${workspace.cwd}`,
    ...workspace.entries.map((entry, index) => entry.reference
      ? `- 参考项目：${entry.dir}（只读，供查阅，不要修改其中任何文件）`
      : `- ${index === 0 ? '主项目' : '附加项目'}：${where(workspace, entry.dir)}（${entry.dir}） ← ${entry.source}${entry.branch ? `（分支 ${entry.branch}）` : ''}`
    ),
    PROJECT_INSTRUCTIONS
  ].join('\n')
}

type Dependency = Pick<Task, 'id' | 'title' | 'repos' | 'status' | 'details'> & { plan?: Task['plan'] }

const STATUS_TEXT: Record<TaskStatus, string> = { pending: '未执行', running: '执行中', review: '待验收', done: '已完成', abandoned: '已取消' }

// Plans of unfinished dependencies go inline up to this much each.
const PLAN_EXCERPT_LIMIT = 8_000

function branchNotes(workspace: Workspace, dependency: Pick<Task, 'repos'>): string[] {
  const stackedOn = new Set(workspace.entries.flatMap((entry) => (entry.base ? [entry.base] : [])))
  return dependency.repos.flatMap((repo) =>
    repo.branch ? [`${repo.branch}${stackedOn.has(repo.branch) ? '，本任务的分支从它拉出' : ''}`] : []
  )
}

// Running needs only where the earlier work lives; the refined details already say the rest.
function dependencySection(workspace: Workspace, dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[]): string | null {
  if (dependencies.length === 0) {
    return null
  }
  return [
    '本任务依赖以下任务：',
    ...dependencies.map((dependency) => {
      const branches = branchNotes(workspace, dependency)
      return `- ${shortTaskId(dependency.id)} ${dependency.title}${branches.length ? `（${branches.join('；')}）` : ''}`
    })
  ].join('\n')
}

// A finished dependency is described by its code, so the agent only needs to know
// whether that code is in front of it. An unfinished one has only its plan.
function dependencyLine(landed: ReadonlySet<string>, dependency: Dependency): string {
  const label = `${shortTaskId(dependency.id)}「${dependency.title}」`
  if (!isFinished(dependency.status)) {
    return `- ${label}：${STATUS_TEXT[dependency.status]}，还没有代码，只有下面的计划`
  }
  const state = dependency.status === 'review' ? '已执行但还没验收，结果可能还要改' : '已完成'
  const branches = dependency.repos.flatMap((repo) => (repo.branch ? [repo.branch] : []))
  if (branches.length === 0) {
    const folders = dependency.repos.map((repo) => repo.path).join('、')
    return `- ${label}：${state}，直接改在了 ${folders} 里，读那里的代码即可`
  }
  const here = branches.filter((branch) => landed.has(branch))
  const elsewhere = branches.filter((branch) => !landed.has(branch))
  const notes = [
    ...(here.length ? ['改动已在当前代码里，直接读代码即可'] : []),
    ...(elsewhere.length
      ? [`分支 ${elsewhere.join('、')} 上的改动还没进当前代码，可以用 git log / git diff / git show 查看`]
      : [])
  ]
  return `- ${label}：${state}，${notes.join('；')}`
}

// Planning reads each repo at the task's start, in a checkout of its own or where it is, so give
// the agent every path, and what a checkout holds.
function codeSection(workspace: RefineWorkspace): string {
  return [
    '本任务涉及的代码（只读查看，不要修改）：',
    ...workspace.dirs.map((dir, index) => {
      const start = workspace.starts.get(dir)
      const holds = start ? `，是 ${start.ref}（${start.commit.slice(0, 7)}）的只读副本，任务分支将从这里拉出` : ''
      const kind = workspace.references.has(dir) ? '参考项目' : index === 0 ? '主项目' : '附加项目'
      return `- ${kind}：${dir}${dir === workspace.cwd ? '（当前目录）' : ''}${holds}${workspace.references.has(dir) ? '，执行时也只读' : ''}`
    }),
    PROJECT_INSTRUCTIONS
  ].join('\n')
}

// The images a prompt can point at, already resolved to files on this machine (null: gone).
export type PromptImage = { label: string; path: string | null }
export type PromptImages = { attached: readonly PromptImage[]; source: readonly SnapshotImagePath[] }
const NO_IMAGES: PromptImages = { attached: [], source: [] }

// The user's own images: part of the task, so the agent looks at them before starting.
function imageSection(images: readonly PromptImage[]): string | null {
  if (images.length === 0) {
    return null
  }
  return [
    `任务附了 ${images.length} 张图片，开始前先用读取文件的工具查看（如果它们已经附在这条消息里，直接看即可）：`,
    ...images.map((image) => `- ${image.label}：${image.path ?? '（图片已丢失）'}`)
  ].join('\n')
}

// Where an imported task came from, and the issue's own text and images fenced off as untrusted.
function sourceSection(task: Pick<Task, 'source' | 'sourceSnapshot' | 'channelSource'>, images: PromptImages): string | null {
  if (task.channelSource) {
    const origin = task.channelSource
    return untrustedSource({ provider: 'channel', instance: 'default', name: origin.platform, key: origin.requestId, url: `antumi://conversation/${origin.conversationId}` }, {
      markdown: JSON.stringify({ asker: origin.asker, place: origin.place, messageId: origin.messageId, text: origin.text }),
      fetchedAt: origin.createdAt, images: []
    })
  }
  return task.source ? untrustedSource(task.source, task.sourceSnapshot, images.source) : null
}

// What a redo comes after: the task's own last go, or, from before redoing kept the task, the task
// it was redone from.
export type PreviousAttempt = { reason: string | null; branches: readonly string[]; redoneFrom: Pick<Task, 'id' | 'title'> | null }

// A redo starts clean, but the last go is worth a look for what not to repeat.
function previousSection(previous: PreviousAttempt | null): string | null {
  if (!previous) {
    return null
  }
  const { reason, branches, redoneFrom } = previous
  return [
    redoneFrom ? `这个任务是重做：上一次尝试 ${shortTaskId(redoneFrom.id)}「${redoneFrom.title}」已放弃` : '这个任务是从头重做：上一次尝试已放弃',
    reason ? `，原因是：${reason}` : '',
    '。',
    branches.length ? `它的改动在分支 ${branches.join('、')} 上，可以用 git 查看作参考，但不要直接沿用。` : ''
  ].join('')
}

// An unfinished dependency's plan: its details, and the plan its chat kept, if any.
function planText(dependency: Dependency): string {
  const kept = dependency.plan?.markdown.trim()
  return [dependency.details.trim(), kept ? `（在聊天里定下的计划）\n${kept}` : ''].filter(Boolean).join('\n\n')
}

function planExcerpt(dependency: Dependency): string {
  const plan = planText(dependency)
  if (plan === '') {
    return '（还没有详情）'
  }
  if (plan.length <= PLAN_EXCERPT_LIMIT) {
    return plan
  }
  return `${plan.slice(0, PLAN_EXCERPT_LIMIT)}\n……（还有 ${plan.length - PLAN_EXCERPT_LIMIT} 字没有列出）`
}

// Tags keep an unfinished dependency's own headings from reading as part of this task.
function dependencyDetailsSection(workspace: RefineWorkspace, dependencies: readonly Dependency[]): string | null {
  if (dependencies.length === 0) {
    return null
  }
  const plans = dependencies
    .filter((dependency) => !isFinished(dependency.status))
    .map((dependency) => {
      const attributes = `id="${shortTaskId(dependency.id)}" title="${dependency.title.replaceAll('"', "'")}" status="${STATUS_TEXT[dependency.status]}"`
      return `<dependency ${attributes}>\n${planExcerpt(dependency)}\n</dependency>`
    })
  return [
    [
      '本任务依赖下面这些任务，它们完成后本任务才能执行。细化时要衔接好它们：不重复它们的工作，用好它们留下的接口。',
      ...dependencies.map((dependency) => dependencyLine(workspace.landed, dependency))
    ].join('\n'),
    ...plans
  ].join('\n\n')
}

// The user's title and details, plus what the agent cannot see for itself:
// which folder is which repo, and where the work it builds on lives.
export function agentPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES
): string {
  const sections = [
    taskPrompt(task),
    imageSection(images.attached),
    sourceSection(task, images),
    workspaceSection(workspace),
    dependencySection(workspace, dependencies),
    previousSection(previous)
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}

// What the agent is told once its usage limit lifts, as a user would say it: it shows, is searched
// and is handed off like any other message.
export const CONTINUE_TEXT = 'I hit my usage limit while you were working, but it has reset now. Please continue from where you left off.'

// What a scheduled message says when the user left it empty: go on with the plan the chat has.
export const SCHEDULED_GO_TEXT = '按上面定下的计划开始实现。'

// The agent's clock: current local time, weekday, zone and offset, plus how long since the
// conversation's previous stored message. External agent CLIs often know the date but not the
// user's zone or how stale the last turn is; this note gives every agent the same reference.
export function timeContextNote(now: Date = new Date(), lastAt?: number | null): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const local = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]
  const offset = -now.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const hours = pad(Math.floor(Math.abs(offset) / 60))
  const minutes = pad(Math.abs(offset) % 60)
  let zone = '本机时区'
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || zone
  } catch {
    // Keep the generic label when the runtime has no zone database.
  }
  const elapsed = lastAt !== undefined && lastAt !== null && now.getTime() > lastAt
    ? `距上一条消息已过去 ${durationLabel(now.getTime() - lastAt)}。`
    : ''
  return `当前时间：${local}（${weekday}，${zone}，UTC${sign}${hours}:${minutes}）。${elapsed}用户消息、文件或网页里未注明时区的日期和时间，按这个时区理解；判断“今天/明天”或时间先后时以这个时间为准。`
}

// Deliverable rule carried in every conversation's launch instructions: after normal regression
// verification, also simulate the user's stated development requirements end to end in an isolated
// environment, so each requirement is seen actually working before the user tests it.
export const ISOLATED_SIMULATION_RULE =
  '开发或修复任务完成后，除了回归验证，还要按用户定下的开发需求做一次隔离模拟测试：' +
  '先把本次需求与验收点逐条列出；在隔离环境（临时副本或工作副本、临时数据库或可回滚事务、会话级临时对象、本地启动的服务；不留下永久数据与对象变更，用完还原并清理）里，' +
  '不管什么项目，隔离环境与数据库/服务连接都必须使用当前项目自身生效的连接配置（该项目当前的 Web.config / 配置文件 / 环境变量或项目约定），执行前先核对实际生效项；不得写死，也不得沿用其他项目、历史回归套件、示例脚本、注释掉的配置或旧文档里的地址、库名与账号。' +
  '隔离验证只在项目自身连接上用临时副本、可回滚事务、会话级临时对象或临时库保证不留下永久变更，不得为了隔离而改用不属于该项目的数据库或环境。' +
  '用贴近真实业务的数据，从真实入口（页面或接口 → 业务逻辑 → 数据访问 → 数据库/外部依赖 → 返回 → 前端展示）把每一条需求完整跑通并观察实际结果。' +
  '逐条确认需求是否满足；有任何一条没通过或结果不符，就修复并重新执行，直到全部需求在隔离环境中跑通为止。' +
  '隔离模拟测试以及为测试生成的脚本、SQL、模拟数据等文件，全部放在项目的测试目录下（Test/Tests，或项目已有约定的测试目录，例如项目根目录的 Tests/Regression/<任务号>-<功能简述>/）；不要放到 Scripts 或其他源码、业务目录；发现测试用例的 SQL/脚本放在 Scripts 下时，一并整理到对应测试目录。' +
  '最终回复按需求逐条列出隔离环境（写明使用的项目连接来源，如当前生效的 Web.config / 环境变量，不要写出密码等凭据）、执行的入口或操作路径/命令、实际结果与是否通过；未做或失败的项单独写明，不要只用“回归通过”代替。'

function durationLabel(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = minutes / 60
  if (hours < 24) return `${hours.toFixed(1)} 小时`
  return `${(hours / 24).toFixed(1)} 天`
}

// What the agent is told once as it starts, through its system prompt where it has one, else
// ahead of its first message: where the user's notes are, and, where Antumi's tools are at hand,
// when to note down what is left for the user. The tools' own descriptions say how; an agent that
// defers them (Claude Code) reads those only once it goes looking, so this is what makes it look.
export function startNote({ knowledgeBase, todos, instructions }: { knowledgeBase?: KnowledgeBase | undefined; todos: boolean; instructions?: string | undefined }): string | null {
  const notes = [...(instructions ? [instructions] : []), ...(knowledgeBase ? [knowledgeBaseNote(knowledgeBase)] : []), ...(todos ? [USER_TODO_NOTE] : [])]
  return notes.length ? notes.join('\n\n') : null
}

const USER_TODO_NOTE = `回复里列出要用户之后去做的事时（上线前要做的、要用户去验证或配置的、要和别人对齐的、这一轮做不完留到以后的），用 Assay 的 ${todoToolName('add')} 工具把它们记成这条会话的待办，用户会在 Assay 里逐项勾掉；记之前用 ${todoToolName('list')} 看看是否已经记过，用户说某件事办完了就用 ${todoToolName('check')} 勾掉。你这一轮自己要做的步骤不要记。`

// What a conversation that may call other agents is told of calling them. tool: each tool by the name its model sees it under (for
// some agents no longer the tool's own). memoryTool: the tool that keeps a note for an agent, where there is one.
export function agentCallsNote(tool: (name: string) => string, memoryTool: string | null): string {
  return `用户用 @ 点名智能体时，先查找对应智能体并委派，不要自行代替它回答。需要其他专业智能体协助时，可用 Assay 的 ${tool(AGENT_CALL_TOOLS.list)} 查找可调用的智能体（用户配置的，以及本机可直接调用的外部智能体），再用 ${tool(AGENT_CALL_TOOLS.dispatch)} 委派具体子任务（说明目标、必要背景、文件范围和交付要求）。这是独立子会话，不自动继承聊天历史。只读委派和 workspace: worktree 的开发委派派出即开始，在主会话目录里改文件的开发委派等这一轮结束才开始；派出只读审阅后，别再改派给它看的那些文件，等它的结果回来。结果都在这一轮结束后交回，Assay 会自动继续当前会话，所以派完没有别的事就结束回合。用 ${tool(AGENT_CALL_TOOLS.status)} 查看进度；不要反复轮询。在主会话目录里改文件的开发活能按目录拆开、互不重叠时，派成几个开发委派，各自用 scope 写明能改的目录（包括它运行的命令会写到的目录），它们会同时进行；不传 scope 的开发委派占整个项目，只能一个一个来。${memoryTool ? `用户对某个智能体的工作提出今后也适用的要求或纠正时，用 ${tool(memoryTool)} 记进它的记忆：这些话是在这里说的，它自己听不到。` : ''}跨很多目录、彼此不重叠的机械性改动，可以拆成几个 workspace: worktree 的开发委派同时做：先把自己的改动提交，派出后可以继续做不相关的事，但别改派出去的那些文件；结果回来后合并各个分支（git merge），解决冲突，重新跑检查。`
}

// Likewise for calling a team.
export function teamCallsNote(tool: (name: string) => string): string {
  return `用户 @团队（含 antumi://squad/<id> 引用）时，用 ${tool(SQUAD_CALL_TOOLS.list)} 查找准确团队，再用 ${tool(SQUAD_CALL_TOOLS.dispatch)} 交给该团队，不代替团队完成。指令须带必要背景、项目范围和验收标准。团队在独立任务工作区开发，按当前授权直接执行。派出后结束回合，结果会自动交回；收到有效提交后检查主工作区并在当前授权内合并、解决冲突和重新验证，不自动 push 或接受任务。`
}

// What a message sent over ACP, which has no system prompt, carries ahead of the user's words: Antumi's start note (its paragraphs:
// the role, the calls to agents and teams, the memory, the knowledge base, the to-dos) and the plan-mode note, each followed by a
// blank line. A reader of the agent's own record (an imported session) takes them off, so the user's message is the user's. Only
// whole paragraphs that are one of these notes come off, and only from the start: what the user wrote is never touched, even when it
// quotes one of them.
export function withoutStartNote(text: string): string {
  const isNote = (paragraph: string) => isCallsNote(paragraph) || paragraph === USER_TODO_NOTE || paragraph === PLAN_NOTE || paragraph === ISOLATED_SIMULATION_RULE || isMemoryNoteParagraph(paragraph) || KNOWLEDGE_BASE_NOTE.test(paragraph) || ROLE_NOTE.test(paragraph) || TIME_NOTE.test(paragraph)
  let rest = text
  for (;;) {
    const end = rest.indexOf('\n\n')
    if (end < 0) return rest
    const paragraph = rest.slice(0, end)
    // A role's instructions may run over several paragraphs: the note is the role's, through the paragraph before the next known one.
    if (ROLE_NOTE.test(paragraph)) {
      const next = rest.slice(end + 2).split('\n\n').findIndex((each) => isNote(each) && !ROLE_NOTE.test(each))
      if (next < 0) return rest
      rest = rest.slice(end + 2).split('\n\n').slice(next).join('\n\n')
      continue
    }
    if (!isNote(paragraph)) return rest
    rest = rest.slice(end + 2)
  }
}
// A calls note, whatever names its tools were given: the note with its tool names written as any names.
function isCallsNote(paragraph: string): boolean {
  const named = (note: string) => new RegExp(`^${note.split(TOOL_SLOT).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\w.:-]+')}$`).test(paragraph)
  const slot = () => TOOL_SLOT
  return named(agentCallsNote(slot, null)) || named(agentCallsNote(slot, MEMORY_NOTE_TOOL)) || named(teamCallsNote(slot))
}
const TOOL_SLOT = '\u0000tool\u0000'
const KNOWLEDGE_BASE_NOTE = /^用户的 (?:Obsidian|Markdown) 知识库在 .+。仅在用户要求时写入；/
const ROLE_NOTE = /^你是用户配置的智能体「[^」\n]+」。\n/
const TIME_NOTE = /^当前时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}/

// Where the user's notes are and how to treat them.
export function knowledgeBaseNote(base: KnowledgeBase): string {
  const obsidian = knowledgeBaseKind(base) === 'obsidian'
  const format = obsidian
    ? '用 Obsidian Markdown（双链、frontmatter）。'
    : '用普通 Markdown，笔记之间使用相对路径链接，遵循已有笔记格式。'
  return `用户的 ${obsidian ? 'Obsidian' : 'Markdown'} 知识库在 ${base.path}。仅在用户要求时写入；用户明确要求修改已有笔记时可以改，否则只新建或追加；不删除、不改名；${format}`
}

// What a scheduled run is told first: it starts with nobody there to answer.
export const UNATTENDED_NOTE = '这是我预约的无人值守运行，现在没有人能回答你：不要停下来等我确认，直接做下去；做完后运行相关的检查和测试，总结做了什么、还有什么没做。遇到必须由我决定的问题，写清楚问题和你的建议后停下。'

// The opening request follows the selected mode; a saved plan comes along to be checked against
// the current code. Only scheduled runs get the unattended instruction.
export function chatStartPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES,
  plan: Pick<TaskPlan, 'markdown'> | null = null,
  unattended = false,
  mode = 'plan'
): string {
  const sections = [
    agentPrompt(task, workspace, dependencies, previous, images),
    plan
      ? `依赖的任务完成之前，我们已经定下了下面的计划。先对照现在的代码核对一遍，需要调整的地方说明原因：\n<saved-plan>\n${plan.markdown.trim()}\n</saved-plan>`
      : null,
    unattended
      ? `先阅读相关代码，${plan ? '按上面的计划' : '按任务要求'}实现。${UNATTENDED_NOTE}`
      : mode === 'plan'
        ? '请先阅读相关代码，有不清楚的地方先问我，然后给出实现计划；我确认之后再开始修改代码。'
        : mode === 'readOnly'
          ? '请阅读相关代码，分析任务并给出结论或建议。这次只读，不要修改文件或执行会改变项目的命令。'
          : `请先阅读相关代码，${plan ? '核对并按上面的计划' : '按任务要求'}直接开始实现，不需要另行等待计划确认；操作权限按当前模式处理。做完后运行相关检查和测试，说明结果。`
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}

// A squad's leader starting on the task: the task and its folders as any agent gets them, the plan
// the user approved as what it hands out, then its brief (squadLeaderPrompt). It implements nothing.
export function leaderStartPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: Workspace,
  dependencies: readonly Pick<Task, 'id' | 'title' | 'repos'>[],
  previous: PreviousAttempt | null,
  images: PromptImages,
  plan: Pick<TaskPlan, 'markdown'> | null,
  brief: string
): string {
  return [
    agentPrompt(task, workspace, dependencies, previous, images),
    plan ? `这是用户已经确认的计划，照它分工派活，不要再提交计划：\n<approved-plan>\n${plan.markdown.trim()}\n</approved-plan>` : null,
    brief
  ].filter((section) => section !== null).join('\n\n')
}

// Planning a task whose dependencies are unfinished: read-only in the projects as they are, the plan
// kept on the task for when it can run. The dependencies' plans go inline.
// Why the task is planned before it runs, and what the plan settles on, where that is not the
// unfinished dependencies: a squad's leader plans the work it then hands out.
export type PlanBrief = { opening: string; settle: string }

export function chatPlanPrompt(
  task: Pick<Task, 'title' | 'details' | 'source' | 'sourceSnapshot' | 'channelSource'>,
  workspace: RefineWorkspace,
  dependencies: readonly Dependency[],
  previous: PreviousAttempt | null = null,
  images: PromptImages = NO_IMAGES,
  brief: PlanBrief | null = null
): string {
  const sections = [
    brief?.opening ?? '这个任务依赖的任务还没完成，现在先一起规划，等它们完成后再执行。这次只读代码、讨论和规划，不要修改任何文件。',
    `任务：${task.title}`,
    `现在的详情：\n${task.details.trim() || '（还没有详情）'}`,
    imageSection(images.attached),
    sourceSection(task, images),
    codeSection(workspace),
    dependencyDetailsSection(workspace, dependencies),
    previousSection(previous),
    [
      '请这样进行：',
      '1. 先阅读相关代码，了解现状。',
      '2. 有不清楚的地方先问我，每次问几个最关键的问题。',
      brief?.settle ?? '3. 我们达成一致后，给出完整的实现计划：目标、实现方案、涉及的文件、验收标准。我保存后，它会在依赖完成、开始执行时交给执行的 agent。'
    ].join('\n')
  ]
  return sections.filter((section) => section !== null).join('\n\n')
}
