import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AGENT_KINDS, agentDescriptor, canReuseConversation, CHAT_COMMAND_ARGUMENTS, CHAT_PERMISSION_MODES, isBrowserTool, isPreviewImage, isPreviewPage, isPreviewTool, MAX_CHAT_IMAGES, previewRequest, type AgentAccounts, type AgentKind, type AppEnvironment, type ChatDiff, type ChatItem, type ChatModel, type ChatCommand, type ChatImage, type ChatQueued, type ChatReference, type ChatReferenceTarget, type ModelProvider, type ProjectFileMatch, type SavedChatCommand, type TurnEvidence } from '@antumi/protocol'
import { hasEarlierChatPage, useCore } from '../core/core'
import { Icon, type IconName } from '../ui/Icon'
import { AgentMark } from '../ui/AgentMark'
import { AttachmentImage } from '../ui/AttachmentImage'
import { SelectChip } from '../ui/SelectChip'
import { modeLabel, RequestDock, RequestReceipt, RequestWaitingLine, type RequestItem } from './RequestDock'
import { WorkspaceRecovery } from './WorkspaceRecovery'
import { isMissingWorkspaceError } from './workspace-recovery'
import { confirmAction } from '../ui/confirm'
import { toolIcon, toolLabel, toolStatusLabel } from '../ui/tool-label'
import { useShell } from '../app/store'
import { RunConfigEditor } from './RunConfigEditor'
import { ComposerImages, imageFilesOf, useComposerImages } from './ComposerImages'
import { ComposerFiles, filesFromDrop, useComposerFileUploads } from './composer-file-uploads'
import { RealDelegation } from './RealDelegation'
import { ConversationChanges } from './ConversationChanges'
import { MessageRail } from './MessageRail'
import { TurnEvidenceCard, useTurnEvidence } from './TurnEvidenceCard'
import {
  clearDraft,
  flushDraft,
  readDraft,
  settleAcceptedDraft,
  subscribeDraft,
  writeDraftCaret,
  writeDraftContent,
  writeDraftQuotes
} from './composer-draft'
import { fileTarget, matchConversations, matchProjects, mentionLabel, pathTarget, placeMention, placeTargets, shiftMentions, shortenMentionedText, writeMentionedText, type MentionTarget } from './composer-content'
import { PASTE_AS_FILE_CHARS, attachmentFiles, keepPastedText, lostPastes } from './composer-files'
import { forgetQueuedEditRecovery, readQueuedEditRecovery, rememberQueuedEditRecovery, type RecoveredQueuedEdit } from './queue-edit-recovery'
import { takeQueuedForEdit } from './queue-edit'
import { focusTerminal } from '../dock/terminal-focus'
import { accountSelection, providerSelection } from './composer-options'
import { createQueueActionGuard, queueBatchSnapshot, queueControlsState } from './queue-controls'
import { installChatFindRequestListener, subscribeChatFindRequest } from './chat-find-request'
import {
  classifySendFailure,
  forgetSendAttempt,
  newSendAttempt,
  querySendDelivery,
  readSendAttempt,
  readSendAttempts,
  rememberSendAttempt,
  attemptQuotes,
  sameQuote,
  sameQuotes,
  type SendAttempt
} from './send-attempts'
import { SEND_BUDGET_MS, withinSendBudget } from './send-budget'
import { chatFindRanges, findChatHits, nextFindIndex, type ChatFindHit } from './chat-find'
import { needsFreshSession } from './chat-recovery'
import { readFollowUpBehavior, writeFollowUpBehavior, type FollowUpBehavior } from './follow-up-preference'
import { alternateSendMode, canInterruptSend } from './send-ways'
import { promptSuggestionFor } from './prompt-suggestion'
import { scheduleLabel } from './send-schedule'
import { ScheduleSendPopover } from './ScheduleSend'
import { sendToNewConversation } from './send-to-new'
import { SubagentFanout } from './SubagentFanout'
import { DeferredMarkdown } from './DeferredMarkdown'
import { disclosureKey, readDisclosure, writeDisclosure } from './chat-disclosure'
import {
  TRANSCRIPT_WINDOW_OVERSCAN,
  TRANSCRIPT_WINDOW_OVERSCAN_PX,
  buildTranscriptChunks,
  clampTranscriptStart,
  liveTurnStart,
  olderTranscriptStart,
  readSavedTranscriptScroll,
  sameChunkItems,
  transcriptTailStart,
  transcriptWindowRange,
  writeSavedTranscriptScroll,
  type SavedTranscriptScroll,
  type TranscriptChunk
} from './transcript-window'
import { rememberChatDefaults } from '../app/chat-defaults'
import { matchesKeybindingAction, useKeybindingLabel } from '../app/keybindings-store'
import { quoteBlockOf, withQuotes, type ReplyQuote } from './message-quote'
import '../app/provider-picker.css'
import './composer.css'
import './message-actions.css'
import './thread-loading.css'

// 命令面板可能在会话挂载前就发出查找请求；监听放在模块级，线程挂载后再消费缓存。
installChatFindRequestListener()

/** 恢复上次位置时最多向前补的页数；超过就停在已加载的最早处，而不是跳到底部。 */
const MAX_RESTORE_PAGES = 30

type ChatStateItem = Extract<ChatItem, { kind: 'state' }>

/**
 * 最新一条 state：按 at 选，不按数组位置。
 *
 * 首屏为了保住当前 stage 的权限/模型，会把被截在上一页的 state 补到最前面；
 * 这时倒序找会拿到更早 stage 的 state。
 */
function latestChatState(
  items: readonly ChatItem[],
  usable: (item: ChatStateItem) => boolean = () => true
): ChatStateItem | null {
  let latest: ChatStateItem | null = null
  for (const item of items) {
    if (item.kind !== 'state' || !usable(item)) continue
    if (!latest || item.at >= latest.at) latest = item
  }
  return latest
}

/** 输入框里由 / 或 @ 打开的菜单：触发符位置和到光标为止的过滤词。 */
type ComposerTrigger = {
  kind: 'file' | 'command'
  /** 触发符在草稿中的下标；插入选项时从这里替换整个 token。 */
  start: number
  /** 触发符之后、光标之前的过滤词，不含空白。 */
  query: string
}

// @ 菜单的候选项：文件、项目、会话、Agent、小队都走同一个列表，插入时各自带结构化引用。
type ComposerMentionOption = {
  key: string
  label: string
  detail: string
  group: string
  target: MentionTarget
}

// 只在行首或空白后识别触发符，避免把 URL、路径里的 / 和邮箱里的 @ 误当成菜单。
function detectTrigger(value: string, caret: number): ComposerTrigger | null {
  const before = value.slice(0, Math.max(0, caret))
  const match = /(?:^|\s)([/@])([^\s]*)$/.exec(before)
  const marker = match?.[1]
  if (marker !== '/' && marker !== '@') return null
  const query = match?.[2] ?? ''
  return { kind: marker === '/' ? 'command' : 'file', start: before.length - query.length - 1, query }
}

// 用户可能在 token 中间按 Tab 选中，替换到下一个空白为止，避免留下半截词。
function tokenEnd(value: string, caret: number): number {
  let end = Math.max(0, caret)
  while (end < value.length && !/\s/.test(value[end] ?? '')) end += 1
  return end
}

// “最近使用”只是便利信息：存储不可用时静默跳过，不影响命令本身。
const RECENT_COMMANDS_KEY = 'assay.recentCommands'
const RECENT_COMMAND_LIMIT = 6

// Antumi's own composer command, listed beside the agent's slash commands. It switches the
// conversation into planning; the plan approval then picks the mode it runs in.
const PLAN_COMMAND: ChatCommand = {
  name: 'plan',
  description: '这一条消息使用规划模式：先给出计划，批准后再执行',
  argumentHint: null
}
// A query matched against the name beats one that only appears in the description; an exact and
// then a prefix match beat a match inside the name. -1 means the command does not match at all.
function commandMatchRank(command: ChatCommand, query: string): number {
  if (!query) return 0
  const name = command.name.toLowerCase()
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  if (name.includes(query)) return 2
  if (command.description.toLowerCase().includes(query)) return 3
  return -1
}

/**
 * 空态里的“复现并验证 Bug”起步指令。
 * 只把结构化步骤填进输入框，由用户确认后再发送；不在这里直接启动 Agent。
 * 步骤覆盖：找到当前 worktree 的服务与端口、浏览器复现并截图、最小修改、
 * 回到同一页复测、运行检查、汇总 Diff。
 */
const BUG_LOOP_PROMPT = `复现并验证这个 Bug：
1. 先找到当前 worktree 对应的服务和端口：查看项目配置和启动命令，必要时启动服务。
2. 在浏览器里打开对应页面，按步骤复现问题，并截图记录复现时的页面和关键信息。
3. 阅读相关代码，做最小修改，并说明根因和改动范围。
4. 回到同一个页面、同一个地址复测，确认问题消失，再补一张修复后的截图。
5. 运行项目已有的检查：测试、类型检查、lint，或项目配置的 check 命令。
6. 最后汇总：复现步骤、根因、改动文件、复测结果、检查结果和 Diff 摘要。`

function readRecentCommands(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_COMMANDS_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((each): each is string => typeof each === 'string').slice(0, RECENT_COMMAND_LIMIT)
  } catch {
    return []
  }
}

/** 队列卡片的本地入队时间；不是今天就带上日期，长队列也能看出等了多久。 */
function queueTime(at: number): string {
  const date = new Date(at)
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return date.toDateString() === new Date().toDateString()
    ? clock
    : `${date.getMonth() + 1}/${date.getDate()} ${clock}`
}

function writeRecentCommands(names: string[]): void {
  try {
    localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(names))
  } catch {
    // 私密窗口或存储被禁用时只丢失“最近使用”。
  }
}

// 过滤词命中的片段单独标色，长名称和描述里也能一眼看到匹配位置。
function HighlightMatch({ text, query }: { text: string; query: string }) {
  const needle = query.trim()
  if (!needle) return <>{text}</>
  const at = text.toLowerCase().indexOf(needle.toLowerCase())
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <mark className="match">{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  )
}

// core 是 Provider 列表的唯一来源；切换 Provider 后由会话状态推送负责刷新。
function useModelProviders(): { providers: ModelProvider[]; loaded: boolean } {
  const rpc = useCore((state) => state.rpc)
  const [state, setState] = useState<{ providers: ModelProvider[]; loaded: boolean }>({ providers: [], loaded: false })
  useEffect(() => {
    if (!rpc || !rpc.features.includes('model-providers')) {
      setState({ providers: [], loaded: true })
      return
    }
    let disposed = false
    void rpc
      .call('modelProviders.list', {})
      .then((providers) => {
        if (!disposed) setState({ providers, loaded: true })
      })
      .catch(() => {
        if (!disposed) setState({ providers: [], loaded: true })
      })
    const off = rpc.on('modelProviders.changed', ({ providers }) => {
      if (!disposed) setState({ providers, loaded: true })
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc])
  return state
}

// 会话账号列表由 core 维护；没有 conversation-accounts 功能的旧 core 不显示账号选择。
function useAgentAccounts(): AgentAccounts | null {
  const rpc = useCore((state) => state.rpc)
  const [accounts, setAccounts] = useState<AgentAccounts | null>(null)
  useEffect(() => {
    if (!rpc || !rpc.features.includes('conversation-accounts')) {
      setAccounts(null)
      return
    }
    let disposed = false
    void rpc
      .call('accounts.list', {})
      .then((next) => {
        if (!disposed) setAccounts(next)
      })
      .catch(() => {
        if (!disposed) setAccounts(null)
      })
    const off = rpc.on('accounts.changed', ({ accounts: next }) => {
      if (!disposed) setAccounts(next)
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc])
  return accounts
}

/** 复制结果在按钮上停留多久：够看清结果，又不会长期占住按钮文字。 */
const COPY_FEEDBACK_MS = 1600
type CopyFeedback = 'idle' | 'copied' | 'failed'

/**
 * 把 Markdown 近似转成可读纯文本，只用于“复制文本”，不参与消息渲染。
 * 保留代码块正文与链接文字，去掉标题、列表、引用和强调记号；宁可少转换，
 * 也不要把代码或正文里的正常字符误删。
 */
function markdownToPlain(markdown: string): string {
  // 先把代码块和行内代码换成占位符，避免后面的 Markdown 清理误删代码里的 *、_ 或引号。
  const code: string[] = []
  const stash = (body: string) => {
    code.push(body)
    return `\u0000${code.length - 1}\u0000`
  }
  const stashed = markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_match, body: string) => stash(body))
    .replace(/`([^`\n]+)`/g, (_match, body: string) => stash(body))
  return stashed
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1（$2）')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^(\s*)(?:[-*+]|\d+\.)\s+/gm, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\u0000(\d+)\u0000/g, (_match, index: string) => code[Number(index)] ?? '')
    .trim()
}

/**
 * 就地反馈的复制按钮。
 *
 * 成功/失败都只改按钮文字，不弹 toast，避免盖住用户正在对照的输出；
 * 剪贴板被拒绝时正文仍然可以手动选中复制，所以失败只作提示，不阻断操作。
 */
function CopyButton({
  text,
  label,
  className = 'message-action',
  title,
  copiedLabel = '已复制',
  failedLabel = '复制失败',
  icon
}: {
  /** 要写入剪贴板的内容。 */
  text: string
  /** 默认按钮文字；图标按钮传空字符串，只留图标和提示。 */
  label: string
  className?: string
  title?: string
  copiedLabel?: string
  failedLabel?: string
  /** 可选前缀图标，用于工具栏里一眼认出复制动作。 */
  icon?: IconName
}) {
  const [state, setState] = useState<CopyFeedback>('idle')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    window.clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      // 剪贴板可能被权限拒绝；保留失败提示，正文仍可手动复制。
      setState('failed')
    }
    timer.current = window.setTimeout(() => setState('idle'), COPY_FEEDBACK_MS)
  }

  return (
    <button
      type="button"
      className={className}
      title={title ?? label}
      aria-live="polite"
      data-copied={state === 'copied' ? 'true' : undefined}
      data-failed={state === 'failed' ? 'true' : undefined}
      onClick={() => void copy()}
    >
      {icon ? <Icon name={icon} size={11} /> : null}
      {state === 'copied' ? copiedLabel : state === 'failed' ? failedLabel : label}
    </button>
  )
}

/**
 * 一条消息的操作条：复制 Markdown、复制纯文本、重试失败轮、分叉、改写、回复。
 * 只渲染当前消息适用的按钮；隐藏与显示由 message-actions.css 的 hover/focus-within 控制，
 * 触屏设备（没有 hover）上常驻显示。
 */
function MessageActions({
  markdown = '',
  plain = '',
  replyCopy,
  showMarkdownCopy = false,
  plainLabel = '复制文本',
  showCopy = true,
  onRetry,
  retryLabel = '重试本轮',
  onFork,
  onRewrite,
  onReply
}: {
  markdown?: string
  plain?: string
  /** 整轮回复的纯文本；与单条消息不同时，操作条额外提供“复制整条回复”。 */
  replyCopy?: string
  showMarkdownCopy?: boolean
  plainLabel?: string
  showCopy?: boolean
  onRetry?: () => void
  retryLabel?: string
  onFork?: () => void
  onRewrite?: () => void
  /** 把这条消息引用到输入框上方，发送时作为引用块带给 Agent。 */
  onReply?: () => void
}) {
  return (
    <div className="msg-actions message-action-bar">
      {showCopy && replyCopy ? <CopyButton text={replyCopy} label="复制整条回复" icon="copy" /> : null}
      {showCopy && showMarkdownCopy ? <CopyButton text={markdown} label="复制 Markdown" /> : null}
      {showCopy ? <CopyButton text={plain} label={plainLabel} /> : null}
      {onRetry ? (
        <button type="button" className="message-action" onClick={onRetry}>
          <Icon name="refresh" size={11} />
          {retryLabel}
        </button>
      ) : null}
      {onFork ? (
        <button type="button" className="message-action" onClick={onFork}>
          <Icon name="branch" size={11} />
          从此分叉
        </button>
      ) : null}
      {onRewrite ? (
        <button type="button" className="message-action" onClick={onRewrite}>
          改写
        </button>
      ) : null}
      {onReply ? (
        <button type="button" className="message-action" onClick={onReply} title="引用这条消息回复">
          回复
        </button>
      ) : null}
    </div>
  )
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type ActivityItem = Extract<ChatItem, { kind: 'tool' | 'reasoning' }>
type RetryNotice = Extract<ChatItem, { kind: 'notice' }>

// retryTurn 认的是带 retryTurn 动作的 notice，而不是用户消息或 turn 本身；
// 同一 stage 可能失败多次，取最新的一条作为这次“重试本轮”的目标。
function retryNoticeIn(items: readonly ChatItem[], stageId: string): RetryNotice | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item?.kind === 'notice' && item.stageId === stageId && item.action?.kind === 'retryTurn') return item
  }
  return null
}

function compactTokens(count: number): string {
  if (count >= 100_000) return `${Math.round(count / 1000)}k`
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/.0$/, '')}k`
  return String(count)
}

function secondsLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 1 ? '<1s' : `${seconds}s`
}

// A thought or a running call reads in tenths under a minute, as Antumi's does.
function elapsedLabel(ms: number): string {
  return ms < 60_000 ? `${Math.max(0.1, ms / 1000).toFixed(1)}s` : secondsLabel(ms)
}

// A tool or a thought on the vertical execution line: the node and its content stay visible, as in
// Antumi. Only the output or the thought body folds; nothing hides the step itself.
const TimelineItem = memo(function TimelineItem({
  item,
  agent,
  connected,
  nextAt,
  revealed
}: {
  item: ActivityItem
  agent: string | undefined
  connected: boolean
  nextAt: number | undefined
  revealed: boolean
}) {
  const running = item.kind === 'tool' && item.status === 'running'
  const [, tick] = useState(0)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => tick((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [running])
  const duration =
    item.kind === 'tool'
      ? running
        ? elapsedLabel(Date.now() - item.at)
        : item.durationMs !== undefined
          ? elapsedLabel(item.durationMs)
          : null
      : item.streaming
        ? null
        : nextAt !== undefined
          ? elapsedLabel(nextAt - item.at)
          : null
  const status = item.kind === 'tool' ? item.status : item.streaming ? 'running' : 'done'
  return (
    <div className={`activity-item${connected ? ' connected' : ''}`}>
      <span className="activity-node" data-status={status}>
        <Icon name={item.kind === 'tool' ? toolIcon(item.name, item.display) : 'spark'} size={12} />
      </span>
      <div className="activity-content">
        <ItemView item={item} agent={agent} duration={duration ?? undefined} revealed={revealed} />
      </div>
    </div>
  )
})

// Antumi folds a whole run into one line: 12 steps, 52 seconds. It opens while the run works and
// folds back to that line when it settles; expanding it shows the tool/thought timeline.
// What a run did, in words like Antumi's summary: three commands, two files read, one edit.
function runSummary(tools: ToolItem[]): string {
  const counts = new Map<string, number>()
  for (const tool of tools) {
    const key = tool.name.replace(/^mcp__[^_]+__/, '').replace(/^antumi[._]/, '').split(/[._]/)[0]?.toLowerCase() ?? ''
    const kind = /bash|shell|commandexecution|monitor|terminal/.test(key)
      ? '命令'
      : /read|imageview|ls|list/.test(key)
        ? '读取'
        : /edit|write|multiedit|notebookedit|filechange|apply_patch|delete|move/.test(key)
          ? '修改'
          : /grep|glob|search/.test(key)
            ? '搜索'
            : /webfetch|browser/.test(key)
              ? '网页'
              : /task|agent|spawnagent/.test(key)
                ? '委派'
                : toolLabel(tool.name, tool.display)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return [...counts.entries()].map(([kind, count]) => `${kind} ${count}`).join('，')
}

function ActivityGroupView({
  items,
  agent,
  endAt,
  turnLive,
  reveal,
  onStopTurn,
  onStopSubagent
}: {
  items: ActivityItem[]
  agent: string | undefined
  endAt?: number
  turnLive: boolean
  /** 聊天查找要跳转的条目 id；命中折叠在此组里时先展开。 */
  reveal?: ReadonlySet<string>
  /** 停止父回合：原生子 Agent 没有单独停止接口时的真实控制。 */
  onStopTurn?: () => Promise<void>
  /** 单独停止一个后台子 Agent；core 只在确知可行时标记 stoppable。 */
  onStopSubagent?: (itemId: string) => Promise<void>
}) {
  const tools = items.filter((item): item is ToolItem => item.kind === 'tool')
  // Native subagent calls are tools, not AgentCall records; draw a whole group of them as a fan-out.
  const subagents = tools.filter((tool) => toolLabel(tool.name, tool.display) === '子 Agent')
  const fanout = subagents.length >= 2 && subagents.length === tools.length
  const live =
    tools.some((tool) => tool.status === 'running') ||
    items.some((item) => item.kind === 'reasoning' && item.streaming)
  const failed = tools.some((tool) => tool.status === 'failed')
  const running = tools.find((tool) => tool.status === 'running')
  // 切走再回来时组件会重新挂载；用会话 + 组内第一条恢复用户上次的展开/收起。
  const disclosure = disclosureKey(useCore.getState().activeId, items[0]?.stageId ?? '', items[0]?.id ?? '')
  const [manual, setManual] = useState<boolean | null>(() => readDisclosure(disclosure))
  const revealed = Boolean(reveal && items.some((item) => reveal.has(item.id)))
  // 查到这一组里的内容时强制展开一次；用户之后仍可手动收起。
  useEffect(() => {
    if (revealed) setManual(null)
  }, [revealed])
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  // 整轮没结束前保持展开：工具之间短暂的空白不能让整组闪一下收起来。
  const open = manual ?? (revealed || live || turnLive)
  // A step's time is the whole segment (thoughts and calls), as Antumi's per-turn seconds are.
  const start = items[0]?.at ?? 0
  const end = live ? now : (items.at(-1)?.at ?? start)
  // Running: say what the call under way does. Settled: like Antumi, just N steps and how long.
  const headline = live ? (running?.description || runSummary(tools)) : null
  return (
    <div className={`activity-group${live ? ' live' : ''}`}>
      <button
        type="button"
        className="activity-group-head"
        aria-expanded={open}
        onClick={() => {
          const next = !open
          setManual(next)
          writeDisclosure(disclosure, next)
        }}
      >
        <Icon name="chevron" size={11} className="activity-group-chevron" />
        {live && tools.length ? <Icon name={toolIcon((running ?? tools[0])!.name, (running ?? tools[0])!.display)} size={11} /> : null}
        {fanout ? (
          <span className="activity-group-summary">委派 {subagents.length} 个</span>
        ) : headline ? (
          <>
            <span className="activity-group-summary">{headline}</span>
            <span className="activity-group-sep">·</span>
          </>
        ) : null}
        <span>{fanout ? '' : `${tools.length} 步`}</span>
        <span className="activity-group-sep">·</span>
        <span className="mono">{secondsLabel(end - start)}</span>
        {failed ? <span className="activity-group-failed">失败</span> : null}
      </button>
      {open && fanout && !revealed ? (
        <SubagentFanout
          tools={subagents}
          agent={agent}
          endAt={endAt}
          turnLive={turnLive}
          onStopTurn={onStopTurn}
          onStopSubagent={onStopSubagent}
        />
      ) : open ? (
        <div className="activity-timeline">
          {items.map((item, index) => {
            const next = items[index + 1]
            return (
              <TimelineItem
                key={item.stageId + ':' + item.id + ':' + item.revision}
                item={item}
                agent={agent}
                connected={index < items.length - 1 && Boolean(next)}
                nextAt={next?.at ?? endAt}
                revealed={reveal?.has(item.id) === true}
              />
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

// 分组的 items 数组每次都会重建，按元素引用比较，未变化的组不重渲染整条时间线。
const ActivityGroup = memo(
  ActivityGroupView,
  (previous, next) =>
    previous.agent === next.agent &&
    previous.endAt === next.endAt &&
    previous.turnLive === next.turnLive &&
    previous.reveal === next.reveal &&
    previous.onStopTurn === next.onStopTurn &&
    previous.onStopSubagent === next.onStopSubagent &&
    previous.items.length === next.items.length &&
    previous.items.every((item, index) => item === next.items[index])
)

// 每轮实际花在思考上的时间：同一 stage 内相邻 reasoning 的跨度。按轮次分块后，
// 一轮的条目不会被拆开，所以可以只在这块的 items 上计算，避免全量扫描。
function thinkingTotals(items: readonly ChatItem[]): Map<string, number> {
  const totals = new Map<string, number>()
  items.forEach((item, index) => {
    if (item.kind !== 'reasoning') return
    const next = items[index + 1]
    if (!next || next.stageId !== item.stageId) return
    totals.set(item.stageId, (totals.get(item.stageId) ?? 0) + Math.max(0, next.at - item.at))
  })
  return totals
}

function renderItems(
  items: ChatItem[],
  agent: string | undefined,
  thinkingByStage?: ReadonlyMap<string, number>,
  turnLive = false,
  reveal?: ReadonlySet<string>,
  onReply?: (quote: ReplyQuote) => void,
  onOpenRequest?: (id: string) => void,
  turnEvidence?: ReadonlyMap<string, TurnEvidence>,
  onStopTurn?: () => Promise<void>,
  onStopSubagent?: (itemId: string) => Promise<void>
): ReactNode[] {
  const blocks: ReactNode[] = []
  let group: ActivityItem[] = []
  // 当前活动组从哪个条目开始；用来判断它属于已结束的轮次还是正在跑的这一轮。
  let groupStart = 0
  let pendingTodos: Extract<ChatItem, { kind: 'todos' }> | null = null
  let pendingTodosAt = 0
  // 正在跑的轮次只有最后一段；前面的都已经收尾，不该跟着新消息继续展开或计时。
  const liveFrom = liveTurnStart(items, turnLive)
  const thinking = thinkingByStage ?? thinkingTotals(items)
  // 一轮里的助手文字可能分成多段推送；合并后供“复制整条回复”一次拿走整轮内容。
  const stageReplies = new Map<string, string>()
  for (const item of items) {
    if (item.kind !== 'assistant') continue
    const current = stageReplies.get(item.stageId)
    stageReplies.set(item.stageId, current ? `${current}\n\n${item.text}` : item.text)
  }
  const flush = (endAt?: number) => {
    if (!group.length) return
    const live = groupStart >= liveFrom
    const tools = group.filter((item) => item.kind === 'tool')
    if (tools.length) {
      blocks.push(
        <ActivityGroup
          key={'activity:' + group[0]?.stageId + ':' + group[0]?.id}
          items={group}
          agent={agent}
          endAt={endAt}
          turnLive={live}
          reveal={reveal}
          onStopTurn={onStopTurn}
          onStopSubagent={onStopSubagent}
        />
      )
    } else {
      // A thought with no tool is not a step; show it as the fold row it is.
      for (const item of group) {
        const next = items[items.indexOf(item) + 1]
        blocks.push(
          <ItemView
            key={item.stageId + ':' + item.id + ':' + item.revision}
            item={item}
            agent={agent}
            duration={item.kind === 'reasoning' && !item.streaming && next ? elapsedLabel(next.at - item.at) : undefined}
            revealed={reveal?.has(item.id) === true}
            onOpenRequest={onOpenRequest}
          />
        )
      }
    }
    group = []
  }
  // The checklist and the activity it caused are one block: steps are the timeline's nodes.
  const settleTodos = () => {
    if (!pendingTodos) return
    const todos = pendingTodos
    const live = pendingTodosAt >= liveFrom
    pendingTodos = null
    blocks.push(
      <StepTimeline
        key={'steps:' + todos.stageId + ':' + todos.id}
        item={todos}
        items={group}
        agent={agent}
        turnLive={live}
        reveal={reveal}
        onStopTurn={onStopTurn}
        onStopSubagent={onStopSubagent}
      />
    )
    group = []
  }
  for (const [index, item] of items.entries()) {
    if (item.kind === 'tool' || item.kind === 'reasoning') {
      if (!group.length) groupStart = index
      group.push(item)
      continue
    }
    if (item.kind === 'todos') {
      // Activity before the checklist (loading tools, the first thought) belongs to the first step,
      // so no command or thought sits beside the steps as a peer.
      if (pendingTodos) settleTodos()
      pendingTodos = item
      pendingTodosAt = index
      continue
    }
    if (pendingTodos) settleTodos()
    else flush(item.at)
    blocks.push(
      <ItemView
        key={item.stageId + ':' + item.id + ':' + item.revision}
        item={item}
        agent={agent}
        thinkingMs={thinking.get(item.stageId)}
        stageReply={item.kind === 'assistant' ? stageReplies.get(item.stageId) : undefined}
        evidence={item.kind === 'turn' ? (turnEvidence?.get(item.id) ?? null) : undefined}
        revealed={reveal?.has(item.id) === true}
        onReply={onReply}
        onOpenRequest={onOpenRequest}
      />
    )
  }
  if (pendingTodos) settleTodos()
  else flush(items.at(-1)?.at)
  return blocks
}

/**
 * 一个挂载中的轮次。
 *
 * 旧轮次不进入 React 树，所以它们里面的 Markdown、diff 和工具输出都不会创建 DOM；
 * memo 只在条目引用变化时重画，流式追加只更新正在写的那一轮。
 */
const TranscriptChunkView = memo(
  function TranscriptChunkView({
    chunk,
    agent,
    turnLive,
    reveal,
    onReply,
    onOpenRequest,
    turnEvidence,
    onStopTurn,
    onStopSubagent
  }: {
    chunk: TranscriptChunk
    agent: string | undefined
    turnLive: boolean
    reveal: ReadonlySet<string>
    onReply?: (quote: ReplyQuote) => void
    onOpenRequest?: (id: string) => void
    turnEvidence: ReadonlyMap<string, TurnEvidence>
    onStopTurn?: () => Promise<void>
    onStopSubagent?: (itemId: string) => Promise<void>
  }) {
    return (
      <div className="thread-chunk" data-window-chunk={chunk.key}>
        {renderItems(
          chunk.items,
          agent,
          undefined,
          turnLive,
          reveal,
          onReply,
          onOpenRequest,
          turnEvidence,
          onStopTurn,
          onStopSubagent
        )}
      </div>
    )
  },
  (previous, next) =>
    previous.chunk === next.chunk &&
    previous.agent === next.agent &&
    previous.turnLive === next.turnLive &&
    previous.reveal === next.reveal &&
    previous.onReply === next.onReply &&
    previous.onOpenRequest === next.onOpenRequest &&
    previous.turnEvidence === next.turnEvidence &&
    previous.onStopTurn === next.onStopTurn &&
    previous.onStopSubagent === next.onStopSubagent
)

/** 记录距离视口顶部最近的一个已挂载轮次；补挂旧内容时用它保持阅读位置。 */
function captureChunkAnchor(root: HTMLElement): { key: string; offset: number } | null {
  const rootTop = root.getBoundingClientRect().top
  for (const element of root.querySelectorAll<HTMLElement>('[data-window-chunk]')) {
    const rect = element.getBoundingClientRect()
    if (rect.bottom <= rootTop + 1) continue
    const key = element.dataset.windowChunk
    if (key) return { key, offset: rect.top - rootTop }
  }
  return null
}

function findChunkElement(root: HTMLElement, key: string): HTMLElement | null {
  for (const element of root.querySelectorAll<HTMLElement>('[data-window-chunk]')) {
    if (element.dataset.windowChunk === key) return element
  }
  return null
}

function previewMime(path: string): string {
  const ext = path.split('.').at(-1)?.toLowerCase() ?? ''
  return ext === 'html' || ext === 'htm'
    ? 'text/html'
    : ext === 'svg'
      ? 'image/svg+xml'
      : ext === 'png'
        ? 'image/png'
        : ext === 'gif'
          ? 'image/gif'
          : ext === 'webp'
            ? 'image/webp'
            : 'image/jpeg'
}

// The files an agent showed with show_preview: HTML and SVG in a frame of their own, images inline.
function PreviewCard({ item }: { item: ToolItem }) {
  const rpc = useCore((state) => state.rpc)
  const activeId = useCore((state) => state.activeId)
  const request = previewRequest(item.input, item.title)
  const [files, setFiles] = useState<Array<{ path: string; title: string | null; data: string | null }>>(
    request.files.map((file) => ({ ...file, data: null }))
  )

  useEffect(() => {
    if (!rpc || !activeId) return
    let disposed = false
    void Promise.all(
      request.files.map(async (file) => {
        try {
          const read = await rpc.call('previews.read', { conversationId: activeId, path: file.path })
          return { ...file, data: read?.data ?? null }
        } catch {
          return { ...file, data: null }
        }
      })
    ).then((next) => {
      if (!disposed) setFiles(next)
    })
    return () => {
      disposed = true
    }
  }, [rpc, activeId, item.id])

  if (!request.files.length) return null
  // 同一路径可能被 preview 请求重复列出；只保留第一份，避免同一预览并排出现两次。
  const seen = new Set<string>()
  const visible = files.filter((file) => {
    if (seen.has(file.path)) return false
    seen.add(file.path)
    return true
  })
  const missing = visible.every((file) => !file.data)
  return (
    <div className="preview-card">
      <div className="preview-head">
        <Icon name="layout" size={12} />
        <span>{request.title ?? '预览'}</span>
      </div>
      <div className={`preview-files layout-${request.layout ?? (visible.length > 1 ? 'grid' : 'compare')}`}>
        {visible.map((file) => (
          <div className="preview-file" key={file.path}>
            {file.data ? (
              isPreviewPage(file.path) ? (
                <iframe
                  className="preview-frame"
                  sandbox="allow-scripts"
                  src={`data:${previewMime(file.path)};base64,${file.data}`}
                  title={file.title ?? file.path}
                />
              ) : isPreviewImage(file.path) || file.path.endsWith('.svg') ? (
                <img
                  className="preview-image"
                  src={`data:${previewMime(file.path)};base64,${file.data}`}
                  alt={file.title ?? file.path}
                />
              ) : (
                <div className="note">这个文件类型不能预览：{file.path}</div>
              )
            ) : (
              <div className="note">{missing ? `无法读取或需要授权：${file.path}` : '正在读取…'}</div>
            )}
            {file.title ? <small>{file.title}</small> : null}
          </div>
        ))}
      </div>
    </div>
  )
}

// 工具按用途分成几类，卡片头和输出区各自用对应的说法，不再所有工具都叫“工具输出”。
type ToolKind = 'command' | 'search' | 'browser' | 'preview' | 'edit' | 'mcp' | 'other'

const COMMAND_TOOL = /bash|commandexecution|shell|terminal|monitor/i
const SEARCH_TOOL = /grep|glob|search|webfetch|fetch/i

function toolKindOf(item: ToolItem): ToolKind {
  if (isPreviewTool(item.name)) return 'preview'
  if (isBrowserTool(item.name)) return 'browser'
  if (item.diffs.length) return 'edit'
  if (COMMAND_TOOL.test(item.name)) return 'command'
  if (SEARCH_TOOL.test(item.name)) return 'search'
  // MCP 工具要么带 mcp__ 前缀，要么是 Codex 的 server.tool，或由 Agent 给出展示名。
  if (item.display?.server || item.name.startsWith('mcp__') || /^[a-z0-9_-]+\./i.test(item.name)) return 'mcp'
  return 'other'
}

function toolOutputLabel(item: ToolItem, kind: ToolKind): string {
  if (kind === 'command') return '命令输出'
  if (kind === 'search') return /webfetch|fetch/i.test(item.name) ? '网页内容' : '搜索结果'
  if (kind === 'browser') return '页面输出'
  if (kind === 'mcp') return '工具输出'
  return '工具输出'
}

// 标题行先说清行为，再放 Agent 给出的具体目标（命令、路径、页面），两者不重复。
function toolBehaviorLabel(item: ToolItem, kind: ToolKind): string {
  if (kind === 'command') return '运行命令'
  if (kind === 'search') return /webfetch|fetch/i.test(item.name) ? '读取网页' : '搜索'
  if (kind === 'browser') return '浏览器'
  if (kind === 'edit') return '文件变更'
  if (kind === 'preview') return '预览'
  if (kind === 'mcp') return '调用工具'
  return toolLabel(item.name, item.display)
}

// 同一份 diff 可能被 core 以多个 revision 重复推送；按内容去重，卡片里只展示一次。
function uniqueDiffs(diffs: readonly ChatDiff[]): ChatDiff[] {
  const seen = new Set<string>()
  return diffs.filter((diff) => {
    const key = `${diff.path}\u0000${diff.change}\u0000${diff.patch}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// 浏览器截图等附件可能重复出现；同一 attachment id 只渲染一次。
function uniqueImages(images: ToolItem['images']): NonNullable<ToolItem['images']> {
  const seen = new Set<string>()
  return (images ?? []).filter((image) => {
    if (seen.has(image.id)) return false
    seen.add(image.id)
    return true
  })
}

function diffCounts(diffs: readonly ChatDiff[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const diff of diffs) {
    for (const line of diff.patch.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added++
      else if (line.startsWith('-') && !line.startsWith('---')) removed++
    }
  }
  return { added, removed }
}

// 文件变更收在一处：先给改动统计，展开后逐个文件看 diff，避免和命令输出混在一起。
function ToolDiffs({ diffs }: { diffs: readonly ChatDiff[] }) {
  // 折叠状态下不构建逐行 DOM：一次展开几百个工具时，长 diff 是节点数的主要来源。
  // details 由浏览器维护开关，打开后才渲染正文，关闭时立即释放这些节点。
  const [open, setOpen] = useState(false)
  if (!diffs.length) return null
  const { added, removed } = diffCounts(diffs)
  return (
    <details className="tool-diffs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span>修改 {diffs.length} 个文件</span>
        {added ? <span className="tool-diff-added mono">+{added}</span> : null}
        {removed ? <span className="tool-diff-removed mono">−{removed}</span> : null}
      </summary>
      {open
        ? diffs.map((diff, index) => (
            <div className="tool-diff" key={`${diff.path}:${index}`}>
              <div className="tool-diff-path mono" title={diff.path}>
                <span className="tool-diff-change">
                  {diff.change === 'add' ? '新增' : diff.change === 'delete' ? '删除' : '修改'}
                </span>
                {diff.path}
              </div>
              {diff.patch ? (
                <div className="diff">
                  {diff.patch.split('\n').map((line, at) => {
                    const tone = line.startsWith('@@')
                      ? 'hunk'
                      : line.startsWith('+') && !line.startsWith('+++')
                        ? 'add'
                        : line.startsWith('-') && !line.startsWith('---')
                          ? 'del'
                          : 'ctx'
                    return (
                      <div className={`diff-line ${tone}`} key={at}>
                        <span className="ln" />
                        <span className="sign">{tone === 'add' ? '+' : tone === 'del' ? '−' : ''}</span>
                        <span className="src">{tone === 'add' || tone === 'del' ? line.slice(1) : line}</span>
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </div>
          ))
        : null}
    </details>
  )
}

// 工具输出由标题行控制展开；这里只负责渲染已展开的正文，避免时间线一展开就把长输出全画出来。
function ToolOutput({
  kind,
  label,
  output,
  lines,
  long
}: {
  kind: ToolKind
  label: string
  output: string
  lines: number
  long: boolean
}) {
  return (
    <div className={`tool-output tool-output-${kind}`}>
      <div className="tool-output-head">
        <span>{label}</span>
        <span className="tool-output-lines mono">{lines} 行</span>
      </div>
      {long ? (
        <div className="tool-output-tools">
          <CopyButton text={output} label="复制输出" className="tool-action" />
        </div>
      ) : null}
      <pre>{output}</pre>
    </div>
  )
}

type TodoItem = Extract<ChatItem, { kind: 'todos' }>
type Todo = TodoItem['todos'][number]

// The step that was in progress when an activity item happened. The checklist's history has every
// change of the turn with its time; before the first change, the first step owns the work.
function stepIndexAt(history: NonNullable<TodoItem['history']>, at: number, total: number): number {
  let snapshot: Todo[] | null = null
  for (const entry of history) {
    if (entry.at > at) break
    snapshot = entry.todos
  }
  if (!snapshot) return 0
  const active = snapshot.findIndex((todo) => todo.status === 'in_progress')
  if (active >= 0) return Math.min(active, total - 1)
  let done = -1
  snapshot.forEach((todo, index) => {
    if (todo.status === 'completed') done = index
  })
  return Math.min(Math.max(0, done), total - 1)
}

// A turn's checklist as the transcript's own timeline: steps are the nodes, and what each step did
// (thoughts, commands, reads, edits, sub-agents) hangs under it. A finished step folds its children
// away; the step under way keeps them open, with live seconds, so waiting never looks stuck.
function StepTimeline({
  item,
  items,
  agent,
  turnLive,
  reveal,
  onStopTurn,
  onStopSubagent
}: {
  item: TodoItem
  items: ActivityItem[]
  agent: string | undefined
  turnLive: boolean
  reveal?: ReadonlySet<string>
  onStopTurn?: () => Promise<void>
  onStopSubagent?: (itemId: string) => Promise<void>
}) {
  const total = item.todos.length
  // Steps appear only once they start: a pending step is still the plan's future, not progress.
  const visible = item.todos
    .map((todo, index) => ({ todo, index }))
    .filter(({ todo }) => todo.status !== 'pending')
  // `turnLive` is scoped to the turn still under way; an unfinished-looking status from an older
  // turn must not keep its timer running.
  const live = turnLive
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  const history = item.history ?? []
  const groups = new Map<number, ActivityItem[]>()
  for (const activity of items) {
    const index = stepIndexAt(history, activity.at, total)
    const list = groups.get(index)
    if (list) list.push(activity)
    else groups.set(index, [activity])
  }
  if (!total) return null
  // Before the first step starts, show the ordinary activity timeline; the checklist is only a plan.
  if (!visible.length) {
    return items.length ? (
      <ActivityGroup
        items={items}
        agent={agent}
        endAt={items.at(-1)?.at}
        turnLive={turnLive}
        reveal={reveal}
        onStopTurn={onStopTurn}
        onStopSubagent={onStopSubagent}
      />
    ) : null
  }
  const firstVisible = visible[0]?.index ?? 0
  // Work before the first started step (exploration, loading tools) belongs to that step.
  const childrenOf = (index: number): ActivityItem[] => {
    if (index !== firstVisible) return groups.get(index) ?? []
    const merged: ActivityItem[] = []
    for (const [each, list] of groups) if (each <= firstVisible) merged.push(...list)
    return merged.sort((left, right) => left.at - right.at)
  }
  const done = visible.filter(({ todo }) => todo.status === 'completed').length
  const first = items[0]?.at
  const last = items.at(-1)?.at
  const elapsed = first !== undefined ? secondsLabel((live ? now : last ?? now) - first) : null
  return (
    <section className="step-timeline" data-find-id={item.id} aria-label="执行步骤">
      <div className="step-timeline-head">
        <Icon name="list" size={11} />
        <span>执行步骤</span>
        <span className="step-timeline-count">{done}/{visible.length}</span>
        {elapsed ? <span className="step-timeline-time mono">{elapsed}</span> : null}
      </div>
      <div className="step-timeline-body">
        {visible.map(({ todo, index }) => (
          <StepNode
            key={`${todo.content}:${index}`}
            todo={todo}
            index={index}
            items={childrenOf(index)}
            agent={agent}
            now={now}
            turnLive={turnLive}
            reveal={reveal}
            onStopTurn={onStopTurn}
            onStopSubagent={onStopSubagent}
          />
        ))}
      </div>
    </section>
  )
}

function StepNode({
  todo,
  index,
  items,
  agent,
  now,
  turnLive,
  reveal,
  onStopTurn,
  onStopSubagent
}: {
  todo: Todo
  index: number
  items: ActivityItem[]
  agent: string | undefined
  now: number
  turnLive: boolean
  reveal?: ReadonlySet<string>
  onStopTurn?: () => Promise<void>
  onStopSubagent?: (itemId: string) => Promise<void>
}) {
  const active = todo.status === 'in_progress'
  const [open, setOpen] = useState(active)
  const previous = useRef(todo.status)
  useEffect(() => {
    if (todo.status === 'in_progress') setOpen(true)
    else if (todo.status === 'completed' && previous.current !== 'completed') setOpen(false)
    previous.current = todo.status
  }, [todo.status])
  const revealed = Boolean(reveal && items.some((item) => reveal.has(item.id)))
  useEffect(() => {
    if (revealed) setOpen(true)
  }, [revealed])
  const tools = items.filter((item): item is ToolItem => item.kind === 'tool')
  const thoughts = items.length - tools.length
  const summary = [runSummary(tools), thoughts ? `思考 ${thoughts}` : ''].filter(Boolean).join(' · ')
  const start = items[0]?.at
  const end = items.at(-1)?.at
  const duration = start !== undefined ? secondsLabel((active ? now : end ?? now) - start) : null
  const subagents = tools.filter((tool) => toolLabel(tool.name, tool.display) === '子 Agent')
  const fanout = subagents.length >= 2
  const firstSubagent = fanout ? items.findIndex((item) => item.kind === 'tool' && subagents.some((agent) => agent.id === item.id)) : -1
  return (
    <div className={`todo-step ${todo.status}`} data-step={index}>
      <button type="button" className="todo-step-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="todo-step-node" aria-hidden="true">
          {todo.status === 'completed' ? <Icon name="check" size={8} /> : todo.status === 'in_progress' ? <span className="todo-step-dot" /> : null}
        </span>
        <span className="todo-step-main">
          <span className="todo-step-title">{active ? todo.activeForm ?? todo.content : todo.content}</span>
          {!open && summary ? <span className="todo-step-summary">{summary}</span> : null}
          {active && !items.length ? <span className="todo-step-summary">正在开始…</span> : null}
        </span>
        {duration ? <span className="todo-step-time mono">{duration}</span> : null}
        {items.length ? <span className="todo-step-chev" aria-hidden="true">▾</span> : null}
      </button>
      {open && items.length ? (
        <div className="todo-step-children">
          {items.map((item, position) => {
            if (fanout && position === firstSubagent) {
              return (
                <SubagentFanout
                  key="subagents"
                  tools={subagents}
                  agent={agent}
                  endAt={end}
                  turnLive={turnLive}
                  onStopTurn={onStopTurn}
                  onStopSubagent={onStopSubagent}
                />
              )
            }
            if (fanout && item.kind === 'tool' && subagents.some((agent) => agent.id === item.id)) return null
            return (
              <TimelineItem
                key={item.stageId + ':' + item.id + ':' + item.revision}
                item={item}
                agent={agent}
                connected={position < items.length - 1}
                nextAt={items[position + 1]?.at}
                revealed={reveal?.has(item.id) === true}
              />
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

function NoticeCard({ item }: { item: Extract<ChatItem, { kind: 'notice' }> }) {
  const rpc = useCore((state) => state.rpc)
  const activeId = useCore((state) => state.activeId)
  const notify = useShell((state) => state.notify)
  const [busy, setBusy] = useState(false)
  const action = item.action
  const retry = async () => {
    if (!rpc || !activeId || !action) return
    setBusy(true)
    try {
      // core 以 notice 项作为重试目标，再通过它的 action.userItemId 找回原消息。
      await rpc.call('conversations.retryTurn', {
        id: activeId,
        stageId: item.stageId,
        itemId: item.id,
        ...(action.sync ? { syncOnly: true } : {})
      })
      notify('已请求重试本轮')
    } catch (error) {
      notify(`重试失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }
  // A CLI whose configured model was removed would otherwise repeat the raw SDK error on every run.
  const modelUnavailable = /unrecognized_model|unknown model|model.*not found/i.test(item.text)
  // Claude Code can exit 1 after a successful turn because its own title/SDK query uses a model
  // the custom endpoint does not serve. That is not a failed turn; do not put a banner over it.
  const auxiliaryModelQuery = /"query_source":"(?:generate_session_title|sdk)"/.test(item.text)
  const completedTurn = useCore((state) => {
    const items = state.activeId ? state.itemsByConversation[state.activeId] ?? [] : []
    return items.some((each) => each.kind === 'turn' && each.stageId === item.stageId && each.state === 'completed')
  })
  if (modelUnavailable && auxiliaryModelQuery && completedTurn) return null
  const unavailableModel = /"model"s*:s*"([^"]+)"/.exec(item.text)?.[1] ?? null
  const openModelPicker = () => {
    // The second chip in the composer is the model picker (Agent first). Clicking its trigger opens
    // the same menu the user would use, without duplicating the catalog or the selection logic here.
    const chip = document.querySelectorAll<HTMLButtonElement>('.composer-actions .composer-chip')[1]
    if (!chip) {
      notify('输入框下方没有模型选择器，请在设置里检查 Agent 配置')
      return
    }
    chip.scrollIntoView({ block: 'nearest' })
    chip.focus()
    chip.click()
  }
  return (
    <div className={`notice-card ${item.level}`} data-find-id={item.id}>
      {modelUnavailable ? (
        <div className="notice-copy">
          <span>
            {unavailableModel
              ? `当前 Agent 无法使用模型 ${unavailableModel}。请选择其他模型后重试。`
              : '当前 Agent 无法使用配置的模型。请选择其他模型后重试。'}
          </span>
          <details className="notice-raw">
            <summary>原始错误</summary>
            <code>{item.text}</code>
          </details>
        </div>
      ) : (
        <span>{item.text}</span>
      )}
      {modelUnavailable ? (
        <div className="notice-actions">
          <button type="button" className="btn small" onClick={openModelPicker}>
            切换模型
          </button>
          {action?.kind === 'retryTurn' ? (
            <button type="button" className="btn small" disabled={busy} onClick={() => void retry()}>
              {busy ? '重试中…' : '重试本轮'}
            </button>
          ) : null}
        </div>
      ) : action?.kind === 'retryTurn' ? (
        <button type="button" className="btn small" disabled={busy} onClick={() => void retry()}>
          {busy ? '重试中…' : '重试本轮'}
        </button>
      ) : null}
    </div>
  )
}

function UsageLimitCard({ item }: { item: Extract<ChatItem, { kind: 'usageLimit' }> }) {
  const rpc = useCore((state) => state.rpc)
  const activeId = useCore((state) => state.activeId)
  const notify = useShell((state) => state.notify)
  const [busy, setBusy] = useState(false)
  const [autoContinue, setAutoContinue] = useState(item.autoContinue)
  // core 可能在其他端改了自动继续；item 更新时同步，避免卡片停在旧勾选。
  useEffect(() => {
    setAutoContinue(item.autoContinue)
  }, [item.id, item.autoContinue])
  const waiting = item.status === 'waiting'
  const expired = item.resetsAt !== null && item.resetsAt <= Date.now()
  const resetsAt = item.resetsAt === null ? null : new Date(item.resetsAt).toLocaleString()
  const continueAt = item.continueAt === null ? null : new Date(item.continueAt).toLocaleString()
  const continuedAt = item.continuedAt === null ? null : new Date(item.continuedAt).toLocaleString()
  const label =
    item.status === 'waiting'
      ? item.resetsAt === null
        ? '额度用尽，等待恢复'
        : expired
          ? '额度已恢复，等待继续'
          : `额度用尽，预计 ${resetsAt} 恢复`
      : item.status === 'retrying'
        ? '额度恢复，正在继续'
        : item.status === 'continued'
          ? continuedAt
            ? `额度恢复后已于 ${continuedAt} 继续`
            : '额度恢复后已继续'
          : '额度限制已取消'
  const setAuto = async (next: boolean) => {
    if (!rpc || !activeId) return
    setAutoContinue(next)
    try {
      await rpc.call('conversations.setUsageLimitAutoContinue', {
        id: activeId,
        stageId: item.stageId,
        itemId: item.id,
        autoContinue: next
      })
    } catch (error) {
      setAutoContinue(!next)
      notify(`更新失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const retry = async () => {
    if (!rpc || !activeId) return
    setBusy(true)
    try {
      await rpc.call('conversations.retryUsageLimit', { id: activeId, stageId: item.stageId, itemId: item.id })
      notify('已请求立即继续')
    } catch (error) {
      notify(`继续失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="usage-limit-card" data-find-id={item.id}>
      <strong>{label}</strong>
      {item.message ? <p>{item.message}</p> : null}
      {waiting && autoContinue ? (
        <p>{continueAt ? `将在 ${continueAt} 自动继续` : '额度恢复后将自动继续'}</p>
      ) : null}
      {waiting && autoContinue && item.runId ? (
        <p>已由定时任务接管，将按计划自动继续。</p>
      ) : null}
      {item.error ? <p className="real-error">上次自动继续失败：{item.error}</p> : null}
      {item.autoContinueStopped && !autoContinue ? (
        <p>自动继续已停止：连续继续后又遇到额度限制。可以手动立即继续，或重新勾选自动继续。</p>
      ) : null}
      <div className="usage-limit-actions">
        {waiting ? (
          <>
            <label>
              <input type="checkbox" checked={autoContinue} onChange={(event) => void setAuto(event.target.checked)} />
              恢复后自动继续
            </label>
            <button type="button" className="btn small" disabled={busy} onClick={() => void retry()}>
              {busy ? '继续中…' : '立即继续'}
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}

function ReasoningView({
  item,
  duration,
  revealed = false
}: {
  item: Extract<ChatItem, { kind: 'reasoning' }>
  duration?: string
  /** 聊天查找跳到这条思考时自动展开，让命中内容可见。 */
  revealed?: boolean
}) {
  const [openState, setOpenState] = useState<boolean | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const open = openState ?? (item.streaming || revealed)
  useEffect(() => {
    if (revealed) setOpenState(true)
  }, [revealed])
  useEffect(() => {
    if (!item.streaming || !open) return
    const element = body.current
    if (!element || !stick.current) return
    element.scrollTop = element.scrollHeight
  }, [item.text, item.streaming, open])
  return (
    <details
      className="real-reasoning"
      data-find-id={item.id}
      open={open}
      onToggle={(event) => setOpenState(event.currentTarget.open)}
    >
      <summary>{item.streaming ? '正在思考…' : duration ? `思考了 ${duration}` : '思考'}</summary>
      <div
        ref={body}
        onScroll={(event) => {
          const element = event.currentTarget
          // 用户往上翻后不再抢滚动；回到底部附近时恢复跟随。
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24
        }}
      >
        {item.text}
      </div>
    </details>
  )
}

function referenceTitle(target: ChatReferenceTarget): string {
  switch (target.kind) {
    case 'file':
    case 'directory':
    case 'project':
      return target.path
    case 'conversation':
      return target.title
    case 'agent':
    case 'squad':
      return target.name
  }
}

// 发送时存的是完整路径/链接；显示时用引用跨度换回短名，和输入框里看到的一致。
function MentionedUserText({ text, references }: { text: string; references?: readonly ChatReference[] }) {
  if (!references?.length) return <div className="msg-user-text">{text}</div>
  const sorted = [...references].sort((left, right) => left.start - right.start)
  const parts: ReactNode[] = []
  let at = 0
  for (const reference of sorted) {
    if (reference.start < at || reference.end > text.length) continue
    if (reference.start > at) parts.push(text.slice(at, reference.start))
    parts.push(
      <span key={`${reference.start}:${reference.end}`} className="chat-mention" title={referenceTitle(reference.target)}>
        {mentionLabel(reference.target)}
      </span>
    )
    at = reference.end
  }
  if (at < text.length) parts.push(text.slice(at))
  return <div className="msg-user-text">{parts}</div>
}

const ItemView = memo(function ItemView({
  item,
  agent,
  duration,
  thinkingMs,
  stageReply,
  evidence,
  revealed = false,
  onReply,
  onOpenRequest
}: {
  item: ChatItem
  agent: string | undefined
  duration?: string
  thinkingMs?: number
  /** 同一 stage 内所有助手文字合并后的内容，用于“复制整条回复”。 */
  stageReply?: string
  /** core 为这一轮记录的真实证据；没有记录时不渲染证据卡。 */
  evidence?: TurnEvidence | null
  /** 聊天查找命中这条消息时展开它折叠的正文。 */
  revealed?: boolean
  /** 把这条消息引用到输入框上方。 */
  onReply?: (quote: ReplyQuote) => void
  /** 把视线带回输入框上方的请求卡片。 */
  onOpenRequest?: (id: string) => void
}) {
  // 工具行默认只占一行；点标题行才渲染输出正文，长输出不会在展开时间线时一起铺开。
  const [toolOpen, setToolOpen] = useState(false)
  // 聊天查找跳到折叠的工具输出时先展开，命令结果里的命中才可见。
  useEffect(() => {
    if (revealed) setToolOpen(true)
  }, [revealed])
  const activeId = useCore((state) => state.activeId)
  const rpc = useCore((state) => state.rpc)
  const workspacePath = useCore(
    (state) => state.conversations.find((each) => each.id === state.activeId)?.workspacePath ?? null
  )
  const replyKind = AGENT_KINDS.find((candidate) => candidate === agent)
  const supportsVisualizations =
    replyKind !== undefined && agentDescriptor(replyKind).inlineVisualizations === 'codex'
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState(item.kind === 'user' ? item.text : '')
  const [restoreFiles, setRestoreFiles] = useState(false)
  const forkConversation = useCore((state) => state.forkConversation)
  const retryTurn = useCore((state) => state.retryTurn)
  const openChat = useShell((state) => state.openChat)
  const notify = useShell((state) => state.notify)
  const insertComposer = useShell((state) => state.insertComposer)
  // 单行 shell 命令：开一个会话工作目录下的终端标签并选中它，输出对用户可见。
  const runCommand = useCallback((command: string) => {
    if (!rpc || !activeId || !workspacePath || !rpc.features.includes('terminal-commands')) return
    void rpc
      .call('terminals.open', {
        cwd: workspacePath,
        command,
        title: command.length > 80 ? `运行 ${command.slice(0, 77)}…` : `运行 ${command}`
      })
      .then((opened) => {
        focusTerminal(opened.id)
        useShell.getState().setDockTab('terminal')
      })
      .catch((error) => {
        notify(`运行失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }, [rpc, activeId, workspacePath, notify])
  // 只有失败的调用和轮次才关心重试记录；用布尔选择器订阅，记录后到也能刷新按钮，
  // 而不必让每条已稳定的消息随整个 items 数组变化重渲染。
  const failedStageId =
    item.kind === 'tool' && (item.status === 'failed' || item.status === 'denied' || item.status === 'interrupted')
      ? item.stageId
      : item.kind === 'turn' && item.state === 'failed'
        ? item.stageId
        : null
  const canRetry = useCore((state) => {
    if (!failedStageId || !state.activeId) return false
    return retryNoticeIn(state.itemsByConversation[state.activeId] ?? [], failedStageId) !== null
  })
  const forkHere = async () => {
    if (!activeId) return
    try {
      const id = await forkConversation(activeId, item.stageId, item.id)
      openChat(id)
      notify('已从这条消息分叉出新会话')
    } catch (error) {
      notify(`分叉失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const rewind = async () => {
    if (!rpc || !activeId || !editText.trim()) return
    try {
      const check = await rpc.call('conversations.rewindCheck', { id: activeId, stageId: item.stageId, itemId: item.id })
      if (!check.inPlace) {
        notify(check.reason ?? '这条消息不能原地改写，可以改用从此分叉')
        return
      }
      await rpc.call('conversations.rewind', {
        id: activeId,
        stageId: item.stageId,
        itemId: item.id,
        text: editText.trim(),
        restoreFiles
      })
      setEditing(false)
      notify('已改写并从这条消息重新开始')
    } catch (error) {
      notify(`改写失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // 失败轮的重试入口统一走 core 提供的 notice；没有记录时按钮保留但禁用，并说明原因。
  const retryFromNotice = async (stageId: string) => {
    if (!activeId) return
    const notice = retryNoticeIn(useCore.getState().itemsByConversation[activeId] ?? [], stageId)
    if (!notice) {
      notify('core 没有为这次失败提供重试记录，可以重新发送这条消息')
      return
    }
    try {
      await retryTurn(activeId, notice.stageId, notice.id)
      notify('已请求重试本轮')
    } catch (error) {
      notify(`重试失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // 回传：把失败输出放进输入框，用户可补充说明后再交给 Agent，不直接触发新回合。
  const echoOutput = (tool: ToolItem) => {
    const output = tool.output?.trim()
    if (!output) return
    const excerpt = output.length > 4000 ? `${output.slice(0, 4000)}\n…（输出已截断）` : output
    insertComposer(
      `工具调用失败，请分析原因并继续。\n\n${toolLabel(tool.name, tool.display)}：${tool.title}\n\n\`\`\`\n${excerpt}\n\`\`\`\n`
    )
  }
  if (item.kind === 'user') {
    return (
      <div className="msg-user-wrap" data-find-id={item.id}>
        {editing ? (
          <div className="msg-edit">
            <textarea value={editText} onChange={(event) => setEditText(event.target.value)} rows={3} autoFocus />
            <label className="msg-edit-restore">
              <input type="checkbox" checked={restoreFiles} onChange={(event) => setRestoreFiles(event.target.checked)} />
              同时把 Agent 之后改过的文件恢复到当时
            </label>
            <div className="msg-edit-actions">
              <button type="button" className="btn small primary" disabled={!editText.trim()} onClick={() => void rewind()}>
                从这里重发
              </button>
              <button type="button" className="btn small ghost" onClick={() => { setEditing(false); setEditText(item.text) }}>
                取消
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="msg-user">
              {item.images?.length ? (
                <div className="msg-user-images">
                  {item.images.map((image) => (
                    <AttachmentImage key={image.id} id={image.id} alt="消息图片" className="msg-user-image" />
                  ))}
                </div>
              ) : null}
              {item.text ? <MentionedUserText text={item.text} references={item.references} /> : null}
            </div>
            <MessageActions
              plain={item.text}
              plainLabel="复制"
              onFork={() => void forkHere()}
              onRewrite={() => setEditing(true)}
              onReply={onReply ? () => onReply({ author: '你', text: item.text || '图片消息' }) : undefined}
            />
          </>
        )}
      </div>
    )
  }
  if (item.kind === 'assistant') {
    const author = agent === 'codex' ? 'Codex' : agent === 'claude' ? 'Claude' : 'Agent'
    return (
      <div className="assistant-block" data-find-id={item.id}>
        <div className="assistant-head">
          <span className="agent-avatar tiny" data-agent={agent ?? 'claude'} aria-hidden="true">
            <AgentMark agent={agent} size={10} />
          </span>
          <span>{agent === 'codex' ? 'Codex' : agent === 'claude' ? 'Claude' : 'Agent'}</span>
        </div>
        <div className="reply real-reply markdown">
          <DeferredMarkdown
            id={item.id}
            text={item.text}
            force={revealed}
            streaming={item.streaming}
            {...(supportsVisualizations && activeId
              ? { conversationId: activeId, stageId: item.stageId }
              : {})}
            {...(item.streaming || !workspacePath ? {} : { onRunCommand: runCommand })}
          />
        </div>
        <MessageActions
          markdown={item.text}
          plain={markdownToPlain(item.text)}
          replyCopy={markdownToPlain(stageReply ?? item.text)}
          showMarkdownCopy
          onFork={() => void forkHere()}
          onReply={onReply ? () => onReply({ author, text: markdownToPlain(item.text) }) : undefined}
        />
      </div>
    )
  }
  if (item.kind === 'reasoning') return <ReasoningView item={item} duration={duration} revealed={revealed} />
  if (item.kind === 'tool') {
    const kind = toolKindOf(item)
    const running = item.status === 'running'
    const failed = item.status === 'failed' || item.status === 'denied' || item.status === 'interrupted'
    const diffs = uniqueDiffs(item.diffs)
    // 预览工具自己读取并渲染文件，图片列表跳过它，同一张图不会出现两次。
    const images = isPreviewTool(item.name) ? [] : uniqueImages(item.images)
    const output = item.output ?? ''
    const outputLines = output ? output.split('\n').length : 0
    // 长输出才额外给复制按钮；短输出直接在正文里选中更自然。
    const longOutput = outputLines > 12 || output.length > 1200
    // 已完成的状态标签是空串，只渲染真正需要说明的状态，避免空状态胶囊占位。
    const statusLabel = toolStatusLabel(item.status)
    const expandable = Boolean(output) && !running
    const row = (
      <>
        <Icon name={toolIcon(item.name, item.display)} size={12} />
        <span className="tool-name">{toolBehaviorLabel(item, kind)}</span>
        {item.display?.server ? <span className="tool-server">{item.display.server}</span> : null}
        <span className="real-text tool-summary">{item.title}</span>
        <span className="tool-meta">
          {running ? (
            <span className="tool-running">
              <span className="step-spinner" aria-hidden="true" />
              <span className="mono">{duration ?? '…'}</span>
            </span>
          ) : statusLabel ? (
            <span className={`status ${item.status === 'failed' || item.status === 'denied' ? 'bad' : 'warn'}`}>
              {statusLabel}
            </span>
          ) : null}
          {!running && duration ? <span className="tool-duration mono">{duration}</span> : null}
        </span>
      </>
    )
    return (
      <div className={`real-tool-wrap tool-kind-${kind}${failed ? ' tool-failed' : ''}`} data-find-id={item.id}>
        {expandable ? (
          <button
            type="button"
            className="real-tool"
            title={item.description ?? item.title}
            aria-expanded={toolOpen}
            onClick={() => setToolOpen((value) => !value)}
          >
            {row}
            <Icon name="chevron" size={11} className="tool-expand" />
          </button>
        ) : (
          <div className="real-tool" title={item.description ?? item.title}>
            {row}
          </div>
        )}
        <ToolDiffs diffs={diffs} />
        {images.length ? (
          <div className="tool-shots">
            {images.map((image) => (
              <AttachmentImage key={image.id} id={image.id} alt={item.title} />
            ))}
          </div>
        ) : null}
        {expandable && toolOpen ? (
          <ToolOutput kind={kind} label={toolOutputLabel(item, kind)} output={output} lines={outputLines} long={longOutput} />
        ) : null}
        {failed ? (
          <div className="tool-recovery">
            <button
              type="button"
              className="tool-action"
              disabled={!canRetry}
              title={canRetry ? '重试这一轮' : 'core 没有为这次失败提供重试记录'}
              onClick={() => void retryFromNotice(item.stageId)}
            >
              <Icon name="refresh" size={11} />
              重试本轮
            </button>
            {output ? (
              <button type="button" className="tool-action" onClick={() => echoOutput(item)}>
                回传输出
              </button>
            ) : null}
          </div>
        ) : null}
        {isPreviewTool(item.name) ? <PreviewCard item={item} /> : null}
      </div>
    )
  }
  if (item.kind === 'approval' || item.kind === 'question') {
    // 未处理的请求在输入框上方统一回答，对话里只留一行指过去；处理后换成写清答案的回执。
    return item.resolution === null
      ? <RequestWaitingLine item={item} onOpen={onOpenRequest} />
      : <RequestReceipt item={item} agent={AGENT_KINDS.find((kind) => kind === agent) ?? 'claude'} />
  }
  if (item.kind === 'todos') return <StepTimeline item={item} items={[]} agent={agent} turnLive={false} />
  if (item.kind === 'notice') return <NoticeCard item={item} />
  if (item.kind === 'usageLimit') return <UsageLimitCard item={item} />
  if (item.kind === 'turn') {
    const failed = item.state === 'failed'
    const usage = item.usage
    const models = item.metering?.models ?? []
    const input = usage && 'input' in usage ? usage.input : models.reduce((sum, model) => sum + model.input, 0)
    const output = usage && 'output' in usage ? usage.output : models.reduce((sum, model) => sum + model.output, 0)
    const calls = item.metering?.calls ?? null
    const seconds = item.durationMs === null ? null : item.durationMs / 1000
    const rate = output > 0 && seconds && seconds > 0 ? output / seconds : null
    const date = new Date(item.at)
    const when = `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    const duration = item.durationMs === null
      ? null
      : item.durationMs < 60_000
        ? `${Math.round(item.durationMs / 1000)}秒`
        : `${Math.floor(item.durationMs / 60_000)}分${Math.round((item.durationMs % 60_000) / 1000)}秒`
    const parts = [
      when,
      failed ? '失败' : item.state === 'completed' ? '完成' : '中断',
      duration,
      input > 0 || output > 0 ? `↑${compactTokens(input)} ↓${compactTokens(output)}` : null,
      thinkingMs && thinkingMs > 0 ? `思考 ${(thinkingMs / 1000).toFixed(1)}秒` : null,
      rate !== null ? `${rate.toFixed(1)} tok/s` : null,
      calls !== null && calls > 0 ? `${calls} 次请求` : null
    ].filter((part): part is string => Boolean(part))
    return (
      <>
        <div className={`real-turn${failed ? ' real-turn-failed' : ''}`} data-find-id={item.id}>
          {/* 完成瞬间盖一次轻量勾章；只给刚结束的回合，重开旧会话不会让历史页脚集体播放。 */}
          {!failed && item.state === 'completed' && Date.now() - item.at < 4000 ? (
            <span className="turn-seal" aria-hidden="true">
              <Icon name="check" size={9} />
            </span>
          ) : null}
          <span className="turn-meta">{parts.join(' · ')}</span>
          <CopyButton
            className="message-action turn-copy"
            text={parts.join(' · ')}
            label=""
            icon="copy"
            title="复制这一轮的统计"
            copiedLabel="已复制"
            failedLabel="复制失败"
          />
          {failed ? (
            <button
              type="button"
              className="message-action"
              disabled={!canRetry}
              title={canRetry ? '重试这一轮' : 'core 没有为这次失败提供重试记录'}
              onClick={() => void retryFromNotice(item.stageId)}
            >
              <Icon name="refresh" size={11} />
              重试
            </button>
          ) : null}
        </div>
        {evidence ? <TurnEvidenceCard evidence={evidence} /> : null}
      </>
    )
  }
  return null
})

export function RealThread() {
  const status = useCore((state) => state.status)
  const itemsByConversation = useCore((state) => state.itemsByConversation)
  const pages = useCore((state) => state.pages)
  const loadEarlier = useCore((state) => state.loadEarlier)
  const loadAround = useCore((state) => state.loadAround)
  const revealRequest = useCore((state) => state.revealRequest)
  const activeId = useCore((state) => state.activeId)
  const selectingId = useCore((state) => state.selectingId)
  const selectError = useCore((state) => state.selectError)
  const select = useCore((state) => state.select)
  const conversations = useCore((state) => state.conversations)
  const recentProjects = useCore((state) => state.recentProjects)
  const stop = useCore((state) => state.stop)
  const rpc = useCore((state) => state.rpc)
  const setOption = useCore((state) => state.setOption)
  const handoffToAgent = useCore((state) => state.handoffToAgent)
  const retryTurn = useCore((state) => state.retryTurn)
  const notify = useShell((state) => state.notify)
  // 发送提示跟随设置里的改键；禁用时显示“未绑定”，不继续展示旧键位。
  const sendShortcut = useKeybindingLabel('send-message')
  const alternateSendShortcut = useKeybindingLabel('send-alternate')
  const suggestionShortcut = useKeybindingLabel('accept-suggestion')
  const [environment, setEnvironment] = useState<AppEnvironment | null>(null)
  const [trustHash, setTrustHash] = useState<string | null>(null)
  const [suggestion, setSuggestion] = useState<{ dev: string; url: string | null } | null>(null)
  const [editingConfig, setEditingConfig] = useState(false)
  const [models, setModels] = useState<ChatModel[]>([])
  const { providers } = useModelProviders()
  const accountList = useAgentAccounts()
  const [switchingProvider, setSwitchingProvider] = useState(false)
  const [switchingAccount, setSwitchingAccount] = useState(false)
  const [text, setTextState] = useState(() => readDraft(activeId).text)
  // 正文里的结构化引用：输入框显示短名，发送时才展开成完整路径/链接。
  const [references, setReferences] = useState<ChatReference[]>(() => readDraft(activeId).references)
  // A send finishing after a chat switch must clear the chat it was sent from, not the new one.
  const draftId = useRef(activeId)
  // 发送是异步的；完成时用 ref 读取最新输入，判断用户是否在上传期间又写入了新草稿。
  const textRef = useRef(text)
  const referencesRef = useRef(references)
  useEffect(() => {
    textRef.current = text
  }, [text])
  useEffect(() => {
    referencesRef.current = references
  }, [references])
  const setText = useCallback(
    (
      next: string | ((current: string) => string),
      options?: { caret?: number | null; references?: readonly ChatReference[] }
    ) => {
      const current = textRef.current
      const value = typeof next === 'function' ? next(current) : next
      const nextReferences = options?.references
        ? [...options.references]
        : shiftMentions(referencesRef.current, current, value, options?.caret ?? null)
      // 同步更新 ref，连按/连续程序化插入时下一次调用能读到最新值。
      textRef.current = value
      referencesRef.current = nextReferences
      setTextState(value)
      setReferences(nextReferences)
      writeDraftContent(draftId.current, { text: value, references: nextReferences })
    },
    []
  )
  const [sending, setSending] = useState(false)
  // 长粘贴正在保存为文本文件；期间不发送，避免把占位引用发出去。
  const [pastingText, setPastingText] = useState(false)
  const pastingTextRef = useRef(false)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  // 菜单由草稿里的 / 或 @ 推导，不再是一个独立的搜索输入框。
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [fileMatches, setFileMatches] = useState<ProjectFileMatch[]>([])
  const [fileLoading, setFileLoading] = useState(false)
  // @ 菜单里的 Agent / 小队候选；按当前会话拉一次，文件搜索随输入变化。
  const [callTargets, setCallTargets] = useState<{ agents: ComposerMentionOption[]; squads: ComposerMentionOption[] }>({ agents: [], squads: [] })
  const [commands, setCommands] = useState<ChatCommand[]>([])
  const [commandsLoading, setCommandsLoading] = useState(false)
  // 用户自己保存并置顶的提示词命令；它们排在 Agent 命令前面，选择后展开成正文。
  const [savedCommands, setSavedCommands] = useState<SavedChatCommand[]>([])
  useEffect(() => {
    if (!rpc || !rpc.features.includes('chat-commands')) {
      setSavedCommands([])
      return
    }
    let disposed = false
    void rpc.call('chatCommands.list', {}).then(
      (commands) => {
        if (!disposed) setSavedCommands(commands)
      },
      () => {}
    )
    const off = rpc.on('chatCommands.changed', ({ commands }) => setSavedCommands(commands))
    return () => {
      disposed = true
      off()
    }
  }, [rpc])
  const [recentCommands, setRecentCommands] = useState<string[]>(readRecentCommands)
  const [sendError, setSendError] = useState<string | null>(null)
  // 发送结果未知（断线、core 内部错误）时保留这次尝试，让用户显式选择检查或作为新消息。
  const [sendUncertain, setSendUncertain] = useState<SendAttempt | null>(null)
  // 回复可以引用多条消息；引用随草稿一起保存，切换聊天或重启后恢复。
  const [replyQuotes, setReplyQuotes] = useState<ReplyQuote[]>(() => {
    const draft = readDraft(activeId)
    return draft.quotes ?? (draft.quote ? [draft.quote] : [])
  })
  const replyQuotesRef = useRef<ReplyQuote[]>(replyQuotes)
  useEffect(() => {
    replyQuotesRef.current = replyQuotes
  }, [replyQuotes])
  // 只有用户主动改引用时才回写草稿；切换聊天时用原始 setReplyQuotes 恢复，避免写进新会话。
  const setQuotes = useCallback((next: readonly ReplyQuote[]) => {
    const copy = next.map((quote) => ({ ...quote }))
    setReplyQuotes(copy)
    writeDraftQuotes(draftId.current, copy)
  }, [])
  const addQuote = useCallback((quote: ReplyQuote) => {
    if (replyQuotesRef.current.some((each) => sameQuote(each, quote))) return
    setQuotes([...replyQuotesRef.current, quote])
  }, [setQuotes])
  const removeQuote = (index: number) => {
    setQuotes(replyQuotesRef.current.filter((_, at) => at !== index))
  }
  // 聊天查找：命中来自 ChatItem 数据，展开/滚动只借用已渲染的消息节点。
  const [findOpen, setFindOpen] = useState(false)
  // 全量查找命中一条尚未加载的消息时，只发起一次跳转加载。
  const revealingFind = useRef<string | null>(null)
  const [findQuery, setFindQuery] = useState('')
  const [findIndex, setFindIndex] = useState(0)
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(() => new Set())
  // 请求标签页当前选中的条目；对话里的等待行点击后也切到这里。
  const [activeRequestKey, setActiveRequestKey] = useState<string | null>(null)
  // 工作区错误被用户关掉后不再挡路；出现新的错误文字时重新显示。
  const [dismissedWorkspaceError, setDismissedWorkspaceError] = useState<string | null>(null)
  // 队列动作的同步闸门：按钮 disabled 要等下一次渲染才更新，先在这里挡住连点。
  const queueGuard = useRef(createQueueActionGuard())
  const [, rerenderAfterQueueAction] = useState(0)
  const queueBusy = queueGuard.current.busy(activeId ? `${activeId}:` : '')
  // 双击“编辑”时只撤回一次，避免同一段文字被放回输入框两遍。
  const queueEditBusy = useRef(false)
  const findInput = useRef<HTMLInputElement>(null)
  // IME 组字期间不识别触发符，也不让菜单抢走方向键和 Enter。
  const composing = useRef(false)
  // Esc 关闭后，光标移动不应立刻把菜单重新打开；下一次输入再恢复。
  const triggerDismissed = useRef(false)
  const [agentHandoff, setAgentHandoff] = useState<AgentKind | null>(null)
  const [handoffNote, setHandoffNote] = useState('')
  const [installedAgents, setInstalledAgents] = useState<AgentKind[] | null>(null)
  const [agentStatusFailed, setAgentStatusFailed] = useState(false)
  const plusInput = useRef<HTMLInputElement>(null)
  const menuList = useRef<HTMLDivElement>(null)
  const commandsLoadedFor = useRef<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composerSeed = useShell((state) => state.composerSeed)
  useEffect(() => {
    if (!composerSeed) return
    setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${composerSeed.text}` : composerSeed.text))
    useShell.setState({ composerSeed: null })
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [composerSeed?.nonce])
  const [dragging, setDragging] = useState(false)
  // 每个会话正在进行的发送请求数。发送被接收后输入框立刻空出，请求在后台继续；
  // 因此不能再用一个全局 sending 锁住按钮：AI 思考时用户仍可继续写、继续发（与 Orca 一致）。
  const sendsInFlight = useRef(new Map<string, number>())
  const beginSendRequest = (conversationId: string) => {
    const requests = sendsInFlight.current
    requests.set(conversationId, (requests.get(conversationId) ?? 0) + 1)
    setSending(true)
  }
  const endSendRequest = (conversationId: string) => {
    const requests = sendsInFlight.current
    const next = (requests.get(conversationId) ?? 1) - 1
    if (next > 0) requests.set(conversationId, next)
    else requests.delete(conversationId)
    setSending(requests.size > 0)
  }
  // “发送到新会话 / 定时发送”互斥：它们不是消息发送，不占用上面的计数。
  const alternateSendBusy = useRef(false)
  // 已被接受、但还没有进入 core 聊天记录的第一条消息。它先按用户消息显示在会话里，
  // 像 Orca 的 admission：发送不必等 Agent 启动完，输入框立刻空出来，启动状态在下方提示。
  const [pendingSend, setPendingSend] = useState<{ conversationId: string; text: string; ref: string } | null>(null)
  // 图片随会话草稿保存：切换聊天或重启后，预览和原始文件都能恢复。
  const {
    images,
    addFiles,
    remove: removeImage,
    retry: retryImage,
    clear: clearImages,
    waitForImages,
    uploading: imagesUploading,
    failed: imagesFailed
  } = useComposerImages(rpc, notify, { draftId: activeId })
  // 文件在后台复制进会话附件目录；成功后才把路径引用插进正文。
  // 用 ref 接住最新的插入函数，避免上传完成时用到旧的正文快照。
  const insertTargetsRef = useRef<(targets: readonly MentionTarget[]) => void>(() => {})
  const fileUploads = useComposerFileUploads({
    rpc,
    conversationId: activeId,
    onAttached: (targets) => insertTargetsRef.current(targets),
    notify
  })
  // 图片在发送时等待；普通文件上传完成后才把引用插进正文，所以两类都在上传期间挡住发送。
  const attachmentsUploading = imagesUploading || fileUploads.uploading
  const attachmentsFailed = imagesFailed || fileUploads.failed

  // 发送成功后移除这条草稿；发送期间用户若又输入了新内容，只保留新内容，
  // 不把旧的引用或图片一起留在输入框里。
  const clearAcceptedDraft = useCallback(
    (conversationId: string, sent: SendAttempt) => {
      // 存储层只移除这条消息本身；用户等回执时写下的下一条（含新加的图片）原样保留。
      const remaining = settleAcceptedDraft(conversationId, {
        text: sent.text,
        quotes: attemptQuotes(sent),
        images: sent.images ?? 0
      })
      if (draftId.current !== conversationId) return
      const quotes = remaining.quotes ?? (remaining.quote ? [remaining.quote] : [])
      setTextState(remaining.text)
      setReferences(remaining.references)
      textRef.current = remaining.text
      referencesRef.current = remaining.references
      setReplyQuotes(quotes)
      replyQuotesRef.current = quotes
      // 这条消息带的图片已经发出；用户后来新加的图片由上面的剩余草稿保留。
      if (sent.images) clearImages()
    },
    [clearImages]
  )

  // 乐观接收在发送那一刻就清空了草稿；结果未确认或没送达时把它放回空输入框，
  // 用户才能检查后重试。用户已经写了新内容时不覆盖——那条消息仍留在发送记录里。
  const restoreAttemptText = useCallback((conversationId: string, attempt: SendAttempt) => {
    const stored = readDraft(conversationId)
    if (stored.text.trim()) return
    const quotes = attemptQuotes(attempt)
    writeDraftContent(conversationId, { text: attempt.text, references: stored.references })
    if (quotes.length) writeDraftQuotes(conversationId, quotes)
    if (draftId.current !== conversationId) return
    setTextState(attempt.text)
    setReferences(stored.references)
    textRef.current = attempt.text
    referencesRef.current = stored.references
    setReplyQuotes(quotes)
    replyQuotesRef.current = quotes
  }, [])

  // 重开聊天或重新连上 core 时，用同一条 ref/attempt 查回执：已送达的只清草稿，
  // 不再发送一次；未送达的留给用户重试；结果未知的显示明确提示。
  // 连发多条时会积下多条尝试，逐条核对，避免旧记录在下次打开时被当成未送达。
  const reconcileSend = useCallback(
    async (conversationId: string) => {
      if (!rpc || sendsInFlight.current.has(conversationId)) return
      let delivered = false
      let unresolved: { attempt: SendAttempt; undelivered: boolean } | null = null
      for (const saved of readSendAttempts(conversationId)) {
        const status = await querySendDelivery(rpc, conversationId, saved)
        if (status === 'submitted' || status === 'queued') {
          forgetSendAttempt(conversationId, saved.ref)
          // 只移除这条消息自己的内容；关闭前写下的下一条（含图片）保留在草稿里。
          const remaining = settleAcceptedDraft(conversationId, {
            text: saved.text,
            quotes: attemptQuotes(saved),
            images: saved.images ?? 0
          })
          if (draftId.current === conversationId) {
            const quotes = remaining.quotes ?? (remaining.quote ? [remaining.quote] : [])
            setTextState(remaining.text)
            setReferences(remaining.references)
            textRef.current = remaining.text
            referencesRef.current = remaining.references
            setReplyQuotes(quotes)
            replyQuotesRef.current = quotes
            // 这条旧尝试带了图片才清；恢复草稿时新贴的图片属于下一条消息。
            if (saved.images) clearImages()
            setSendUncertain(null)
            setSendError(null)
            delivered = true
          }
          continue
        }
        // 继续核对更早的尝试；最后按最新一条未确认的尝试提示。
        unresolved = { attempt: saved, undelivered: status === 'undelivered' }
      }
      if (unresolved) {
        // 乐观发送已经清空草稿；把没确认的正文放回空输入框，用户才能检查或重试。
        restoreAttemptText(conversationId, unresolved.attempt)
        if (draftId.current === conversationId) {
          if (unresolved.undelivered) {
            setSendUncertain(null)
            setSendError('上一条消息没有送达，可以重试。')
          } else {
            setSendUncertain(unresolved.attempt)
            setSendError('上一条消息的发送结果未确认，可能已经送达。')
          }
        }
      }
      if (delivered && draftId.current === conversationId) notify('上一条消息已送达，没有重复发送。')
    },
    [rpc, notify, clearImages, restoreAttemptText]
  )
  const scroll = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const lastHeight = useRef(0)
  const pendingRestore = useRef<SavedTranscriptScroll | null>(null)
  const scrollSave = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 每个会话最近一次读到的地方；切走时用它补写还没落盘的防抖保存。
  const scrollMemory = useRef(new Map<string, SavedTranscriptScroll>())
  const previousConversationId = useRef<string | null>(activeId)
  // 恢复位置时最多向前补多少页；目标已经被改写或删除时不能无限翻。
  const restoreFetches = useRef(0)
  const restoreLoading = useRef(false)
  const [restoreTick, setRestoreTick] = useState(0)
  // 防抖保存时用 ref 确认仍停留在同一个会话，避免切会话后把新位置写进旧会话。
  const activeConversation = useRef(activeId)
  activeConversation.current = activeId
  // 行窗口：null 表示跟随最新一轮；数字是已挂载窗口的第一轮下标，属于当时的会话。
  const [windowState, setWindowState] = useState<{ conversationId: string | null; start: number | null }>({
    conversationId: null,
    start: null
  })
  const windowGuard = useRef<HTMLDivElement>(null)
  // 补挂旧轮次前记下阅读锚点；内容变高后用它把视口放回原处。
  const prependAnchor = useRef<{
    key: string
    offset: number
    start: number
    firstKey: string | undefined
  } | null>(null)
  // 轮次对象在条目引用不变时复用，避免流式更新让所有挂载中的轮次重画。
  const chunkCache = useRef<{ conversationId: string | null; chunks: TranscriptChunk[] }>({
    conversationId: null,
    chunks: []
  })
  // 消息刻度按 id 找轮次时需要最新一次分组结果，异步跳转里不能读渲染闭包里的旧 chunks。
  const chunksRef = useRef<TranscriptChunk[]>([])
  const tailStartRef = useRef(0)
  const chunkCountRef = useRef(0)
  const effectiveStartRef = useRef(0)
  const effectiveEndRef = useRef(0)
  const visibleFirstKeyRef = useRef<string | undefined>(undefined)
  const firstItemSeen = useRef<{ conversationId: string | null; id: string | null }>({
    conversationId: null,
    id: null
  })
  const items = activeId ? (itemsByConversation[activeId] ?? []) : []
  // 已切到目标会话、首屏还没到时显示骨架；有缓存时保留内容，只在顶部显示细进度条。
  const opening = Boolean(activeId && selectingId === activeId)
  // 正式的 user 条目到了才撤掉临时气泡；这条消息在启动期间一直看得见。
  useEffect(() => {
    if (!pendingSend) return
    const recorded = items.some(
      (item) => item.kind === 'user' && (item.id === `u:${pendingSend.ref}` || item.text === pendingSend.text)
    )
    // 进入等待队列时也撤掉临时气泡：队列卡片已经代表这条消息，否则会显示两遍。
    const queued = items.some(
      (item) => item.kind === 'state' && item.queue.some((entry) => entry.ref === pendingSend.ref)
    )
    if (recorded || queued) setPendingSend(null)
  }, [items, pendingSend])
  // core 的聊天记录是最快的确认：消息作为用户项出现，或进入等待队列，就说明发送已被收下。
  // 这样即使发送回复丢失，也不必等重新连接才清掉草稿。
  useEffect(() => {
    if (!activeId) return
    // 连发时可能有多条尝试；逐条按 core 的记录确认，未确认的留着等下次核对。
    for (const saved of readSendAttempts(activeId)) {
      const acknowledged = items.some(
        (item) =>
          (item.kind === 'user' &&
            item.id === `u:${saved.ref}` &&
            item.delivery !== 'undelivered') ||
          (item.kind === 'state' && item.queue.some((entry) => entry.ref === saved.ref))
      )
      if (!acknowledged) continue
      forgetSendAttempt(activeId, saved.ref)
      clearAcceptedDraft(activeId, saved)
      setSendUncertain((current) => (current?.ref === saved.ref ? null : current))
      setSendError(null)
    }
  }, [items, activeId, clearAcceptedDraft])
  // 全量查找：新 core 在全部 stage 里找，返回 itemId + occurrence；尚未返回时先用已加载内容。
  const [remoteFind, setRemoteFind] = useState<{ query: string; hits: ChatFindHit[] } | null>(null)
  useEffect(() => {
    if (!findOpen || !activeId || !rpc || !rpc.features.includes('chat-search')) {
      setRemoteFind(null)
      return
    }
    const query = findQuery.trim()
    if (!query) {
      setRemoteFind(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void rpc.call('conversations.searchChatItems', { id: activeId, query, limit: 500 })
        .then((result) => {
          if (!cancelled) setRemoteFind({ query, hits: result.hits.map((hit) => ({ itemId: hit.itemId, occurrence: hit.occurrence })) })
        })
        .catch(() => {
          if (!cancelled) setRemoteFind(null)
        })
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [findOpen, activeId, rpc, findQuery])
  const findHits = useMemo(() => {
    if (!findOpen) return []
    const query = findQuery.trim()
    return remoteFind?.query === query ? remoteFind.hits : findChatHits(items, query)
  }, [findOpen, items, findQuery, remoteFind])
  const findCount = findHits.length
  const findPosition = findCount > 0 ? Math.min(findIndex, findCount - 1) : 0
  const findHit = findHits[findPosition] ?? null
  const hasEarlier = Boolean(activeId && hasEarlierChatPage(pages[activeId]))
  const conversation = conversations.find((each) => each.id === activeId)
  // 任务回合证据按 turnId 索引；最新回合结束（lastTurn 变化）时重新读取，core 会补上结束记录。
  const turnEvidence = useTurnEvidence(
    conversation?.taskId ?? null,
    conversation?.lastTurn
      ? `${conversation.lastTurn.stageId}:${conversation.lastTurn.id}:${conversation.lastTurn.state}`
      : null
  )
  // 输入、滚动等本组件状态变化不重建消息元素；只有消息数组或 Agent 真正变化时才重新分组。
  // 等待审批/回答时这一轮也还没结束，步骤仍应保持展开和计时。
  const turnLive =
    conversation?.chat?.turn === 'running' ||
    conversation?.chat?.turn === 'awaiting' ||
    items.some((item) => (item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming)
  // 按轮次切块；未变化的轮次复用旧对象，流式更新只重画正在写的那一轮。
  const chunks = useMemo(() => {
    const built = buildTranscriptChunks(items)
    const cached = chunkCache.current
    const previous =
      cached.conversationId === activeId
        ? new Map(cached.chunks.map((chunk) => [chunk.key, chunk]))
        : null
    const next = previous
      ? built.map((chunk) => {
          const old = previous.get(chunk.key)
          return old && sameChunkItems(old.items, chunk.items) ? old : chunk
        })
      : built
    chunkCache.current = { conversationId: activeId, chunks: next }
    return next
  }, [items, activeId])
  chunksRef.current = chunks
  const tailStart = transcriptTailStart(chunks.length)
  chunkCountRef.current = chunks.length
  tailStartRef.current = tailStart
  // 跟随最新时窗口起点随新轮次前移；用户向上读或查找跳转后固定在这个下标。
  const windowStart = windowState.conversationId === activeId ? windowState.start : null
  const windowRange = transcriptWindowRange(chunks.length, windowStart)
  const effectiveStart = windowRange.start
  const effectiveEnd = windowRange.end
  effectiveStartRef.current = effectiveStart
  effectiveEndRef.current = effectiveEnd
  visibleFirstKeyRef.current = chunks[effectiveStart]?.key
  // 窗口上方保留 overscan，下方也设上限：向上读时卸掉最新一侧，DOM 不随历史无限增长。
  const mountedChunks = useMemo(() => chunks.slice(windowRange.start, windowRange.end), [chunks, windowRange.start, windowRange.end])
  const setWindowStart = useCallback(
    (next: number | null) => setWindowState({ conversationId: activeId, start: next }),
    [activeId]
  )
  const expandOlder = useCallback(() => {
    const root = scroll.current
    const anchor = root ? captureChunkAnchor(root) : null
    if (anchor) {
      prependAnchor.current = {
        ...anchor,
        start: effectiveStartRef.current,
        firstKey: visibleFirstKeyRef.current
      }
    }
    setWindowState((previous) => {
      const current =
        previous.conversationId === activeId && previous.start !== null
          ? Math.min(previous.start, tailStartRef.current)
          : tailStartRef.current
      const next = olderTranscriptStart(current, chunkCountRef.current)
      if (previous.conversationId === activeId && previous.start === next) return previous
      return { conversationId: activeId, start: next }
    })
  }, [activeId])
  // core 分页把旧消息 prepend 进来后，仍用同一个锚点把视口放回原处。
  const loadOlderFromCore = useCallback(() => {
    const root = scroll.current
    const anchor = root ? captureChunkAnchor(root) : null
    if (anchor) {
      prependAnchor.current = {
        ...anchor,
        start: effectiveStartRef.current,
        firstKey: visibleFirstKeyRef.current
      }
    }
    void loadEarlier()
  }, [loadEarlier])
  // 右侧消息刻度按 id 跳转：先把 core 里更早的分页读进 store，再把包含目标消息的轮次
  // 挂到窗口里，最后滚到视口中间。窗口只常驻最新几轮，所以不能只靠 scrollIntoView。
  const revealChatItem = useCallback(
    async (id: string): Promise<boolean> => {
      const root = scroll.current
      if (!root || !activeId) return false
      const find = () => root.querySelector<HTMLElement>(`[data-find-id="${CSS.escape(id)}"]`)
      const loaded = () =>
        (useCore.getState().itemsByConversation[activeId] ?? []).some((item) => item.id === id)

      // 新 core 直接取以目标结尾的一页，并留下缺口提示；不再从尾部一页页往回翻。
      if (!loaded() && rpc?.features.includes('chat-search')) {
        await loadAround(id)
      }
      // 目标仍不在已加载内容里（旧 core 或取页失败）：退回按页向前补，最多 100 页。
      for (let attempt = 0; attempt < 100 && !loaded(); attempt++) {
        if (useCore.getState().activeId !== activeId) return false
        if (!hasEarlierChatPage(useCore.getState().pages[activeId])) break
        await loadEarlier()
      }

      // 目标所在的轮次可能已被窗口卸载：窗口起点前移到它，等提交后再重新找节点。
      for (let attempt = 0; attempt < 40; attempt++) {
        if (useCore.getState().activeId !== activeId) return false
        const index = chunksRef.current.findIndex((chunk) => chunk.itemIds.includes(id))
        if (index >= 0 && (index < effectiveStartRef.current || index >= effectiveEndRef.current)) {
          setWindowStart(Math.min(index, tailStartRef.current))
        }
        const target = find()
        if (target) {
          target.scrollIntoView({ block: 'center' })
          target.classList.add('message-nav-hit')
          window.setTimeout(() => target.classList.remove('message-nav-hit'), 1600)
          return true
        }
        // 没有更早的分页、也不在任何已挂载轮次里，说明这条消息不属于当前会话。
        if (index < 0 && !hasEarlierChatPage(useCore.getState().pages[activeId])) return false
        await new Promise<void>((resolve) => window.setTimeout(resolve, 32))
      }
      return false
    },
    [activeId, loadEarlier, loadAround, rpc, setWindowStart]
  )
  // 全局搜索选中一条消息后，切到对应会话再定位；请求在会话切换前到达时先保留。
  useEffect(() => {
    if (!revealRequest || revealRequest.conversationId !== activeId) return
    useCore.getState().clearRevealRequest()
    void revealChatItem(revealRequest.itemId).then((found) => {
      if (!found) notify('没有找到这条消息，可能已被改写')
    })
  }, [revealRequest, activeId, revealChatItem, notify])
  // 视口接近已挂载内容顶部时补一页更早的轮次；rootMargin 就是 overscan。
  useEffect(() => {
    const guard = windowGuard.current
    const root = scroll.current
    if (!guard || !root || effectiveStart === 0 || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) expandOlder()
      },
      { root, rootMargin: `${TRANSCRIPT_WINDOW_OVERSCAN_PX}px 0px 0px 0px` }
    )
    observer.observe(guard)
    return () => observer.disconnect()
  }, [effectiveStart, expandOlder])
  // 补挂旧轮次后恢复阅读位置。浏览器若已经做滚动锚定，delta 会接近 0，不会二次补偿。
  useLayoutEffect(() => {
    const anchor = prependAnchor.current
    const root = scroll.current
    if (!anchor || !root) return
    // 只有窗口起点前移或开头换成了更早的轮次才说明旧内容已经补进来；
    // 流式追加、无关的重渲染不能提前消费掉锚点。
    const expanded = effectiveStart < anchor.start
    const prepended = visibleFirstKeyRef.current !== anchor.firstKey
    if (!expanded && !prepended) return
    prependAnchor.current = null
    const element = findChunkElement(root, anchor.key)
    if (!element) return
    const offset = element.getBoundingClientRect().top - root.getBoundingClientRect().top
    const delta = offset - anchor.offset
    if (Math.abs(delta) > 0.5) root.scrollTop += delta
  }, [chunks, effectiveStart])
  // core 分页 prepend 更早消息时，把当前会话已加载的轮次全部挂上，否则新内容在窗口外看不见。
  useEffect(() => {
    const firstId = items[0]?.id ?? null
    const previous = firstItemSeen.current
    if (previous.conversationId !== activeId) {
      firstItemSeen.current = { conversationId: activeId, id: firstId }
      return
    }
    if (
      previous.id !== null &&
      firstId !== null &&
      firstId !== previous.id &&
      items.some((item) => item.id === previous.id) &&
      // 恢复上次位置时只挂目标轮次；这里全挂会把整段历史一次性塞进 DOM。
      !pendingRestore.current
    ) {
      setWindowState((current) =>
        current.conversationId === activeId && current.start === 0
          ? current
          : { conversationId: activeId, start: 0 }
      )
    }
    firstItemSeen.current = { conversationId: activeId, id: firstId }
  }, [items, activeId])
  // 点击对话里的等待行时切到对应请求；滚动和聚焦由 RequestDock 在 activeKey 变化时完成。
  const openRequest = useCallback((id: string) => setActiveRequestKey(id), [])
  const projectName = conversation
    ? ((conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath).split(/[\\/]/).filter(Boolean).at(-1) ?? '项目')
    : ''
  // Keep this agent's last model/effort for the next new conversation. The current model's effort
  // list is authoritative: a stale effort from a previous model is never carried over.
  useEffect(() => {
    if (!conversation) return
    const model = conversation.chatOptions?.model ?? ''
    const effort = conversation.chatOptions?.effort ?? ''
    if (!model && !effort) return
    const supported = models.find((each) => each.id === model)
    rememberChatDefaults(conversation.agent, {
      model,
      effort: supported && !supported.efforts.includes(effort) ? '' : effort
    })
  }, [conversation?.agent, conversation?.chatOptions?.model, conversation?.chatOptions?.effort, models])

  useEffect(() => {
    if (!rpc || !conversation) return
    let disposed = false
    void rpc
      .call('conversations.chatCatalog', {
        agent: conversation.agent,
        ...(conversation.modelProvider ? { modelProvider: conversation.modelProvider } : {})
      })
      .then((catalog) => {
        if (!disposed) setModels(catalog?.models ?? [])
      })
      .catch(() => {
        if (!disposed) setModels([])
      })
    return () => {
      disposed = true
    }
  }, [rpc, conversation?.agent, conversation?.modelProvider])

  useEffect(() => {
    if (!rpc || !activeId) {
      setEnvironment(null)
      return
    }
    let disposed = false
    void rpc.call('environments.status', { id: activeId }).then((next) => {
      if (!disposed) setEnvironment(next)
    }).catch(() => {})
    const off = rpc.on('environments.changed', ({ environment: next }) => {
      if (!disposed && next.conversationId === activeId) setEnvironment(next)
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc, activeId])

  // 切换聊天时关闭编辑器，避免把上一个项目的配置显示在当前项目下；同时换成该聊天的草稿。
  useEffect(() => {
    setEditingConfig(false)
    // 上一条草稿可能还有防抖中的修改；切走前立即落盘，回来时才是最新内容。
    const previous = draftId.current
    if (previous && previous !== activeId) flushDraft(previous)
    draftId.current = activeId
    const restored = readDraft(activeId)
    setTextState(restored.text)
    textRef.current = restored.text
    setReferences(restored.references)
    referencesRef.current = restored.references
    // 引用也是草稿的一部分；这里直接恢复，不经过会写存储的 setQuotes。
    const restoredQuotes = restored.quotes ?? (restored.quote ? [restored.quote] : [])
    setReplyQuotes(restoredQuotes)
    replyQuotesRef.current = restoredQuotes
    // 恢复上次的光标；没有记录时放到末尾，和浏览器对程序化赋值的行为一致。
    requestAnimationFrame(() => {
      const input = textareaRef.current
      if (!input) return
      const caret = Math.min(restored.caret ?? restored.text.length, restored.text.length)
      input.setSelectionRange(caret, caret)
    })
    // 命令与文件菜单都属于上一个聊天，切换后清空，避免旧结果闪一下。
    setTrigger(null)
    setCommands([])
    setFileMatches([])
    setFileLoading(false)
    commandsLoadedFor.current = null
    setSendError(null)
    setSendUncertain(null)
    // 请求标签页、输入建议和定时面板都属于上一个聊天。
    setActiveRequestKey(null)
    setDismissedWorkspaceError(null)
    setDismissedPromptSuggestion(null)
    setScheduleOpen(false)
  }, [activeId])

  // 另一个窗口写了同一草稿：本地为空时载入它；本地已经在写时保留本地，避免吞掉用户输入。
  useEffect(() => {
    if (!activeId) return
    return subscribeDraft(activeId, (draft) => {
      if (draftId.current !== activeId) return
      if (textRef.current !== '' || referencesRef.current.length > 0 || replyQuotesRef.current.length) return
      setTextState(draft.text)
      textRef.current = draft.text
      setReferences(draft.references)
      referencesRef.current = draft.references
      const restoredQuotes = draft.quotes ?? (draft.quote ? [draft.quote] : [])
      setReplyQuotes(restoredQuotes)
      replyQuotesRef.current = restoredQuotes
      requestAnimationFrame(() => {
        const input = textareaRef.current
        if (!input) return
        const caret = Math.min(draft.caret ?? draft.text.length, draft.text.length)
        input.setSelectionRange(caret, caret)
      })
      notify('已载入另一个窗口的草稿')
    })
  }, [activeId, notify])

  // 排队消息取回编辑：撤回成功但窗口在放入输入框前崩溃时，重开自动补回草稿。
  const restoreQueuedEditContent = useCallback((entry: RecoveredQueuedEdit, files: File[]) => {
    if (!activeId) return
    const content = shortenMentionedText({ text: entry.text, mentions: entry.references })
    const base = readDraft(activeId)
    const prefix = base.text ? `${base.text}\n` : ''
    const merged = prefix + content.text
    const references = [
      ...base.references,
      ...content.mentions.map((mention) => ({
        ...mention,
        start: mention.start + prefix.length,
        end: mention.end + prefix.length
      }))
    ]
    setText(merged, { references })
    if (files.length) addFiles(files)
  }, [activeId, addFiles, setText])

  useEffect(() => {
    if (!activeId || !rpc) return
    const pending = readQueuedEditRecovery(activeId)
    if (!pending) return
    let cancelled = false
    void (async () => {
      const outcome = await takeQueuedForEdit(rpc, activeId, pending.ref)
      if (cancelled) return
      if (!outcome.ok) {
        // 已经离开队列（多半已发出）就不再补回，避免重复消息；暂时失败则留着下次再试。
        if (outcome.kind === 'left-queue') forgetQueuedEditRecovery(activeId)
        return
      }
      let files: File[] = []
      if (pending.images.length) {
        try {
          files = await attachmentFiles(rpc, pending.images)
        } catch {
          if (!cancelled) notify('排队消息的图片未能恢复，请重新添加')
        }
      }
      if (cancelled || useCore.getState().activeId !== activeId) return
      restoreQueuedEditContent(pending, files)
      forgetQueuedEditRecovery(activeId)
      notify('已恢复一条尚未放回输入框的排队消息')
    })()
    return () => {
      cancelled = true
    }
  }, [activeId, rpc, restoreQueuedEditContent, notify])

  // 草稿恢复之后再核对未确认的发送；已送达的消息在这里被清掉，不会被重新发送。
  useEffect(() => {
    if (!activeId) return
    void reconcileSend(activeId)
  }, [activeId, reconcileSend])

  const startEnvironment = async () => {
    if (!rpc || !activeId) return
    try {
      setEnvironment(await rpc.call('environments.start', { id: activeId }))
      setTrustHash(null)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('信任') && conversation) {
        const info = await rpc.call('projects.config', { path: conversation.workspacePath }).catch(() => null)
        if (info?.hash) setTrustHash(info.hash)
      }
      if ((message.includes('project.json') || message.includes('dev 命令')) && conversation) {
        const suggested = await rpc.call('projects.suggestConfig', { path: conversation.workspacePath }).catch(() => null)
        if (suggested?.config.dev) setSuggestion({ dev: suggested.config.dev, url: suggested.config.url ?? null })
      }
      notify(`启动失败：${message}`)
    }
  }

  const configureAndStart = async () => {
    if (!rpc || !conversation || !suggestion) return
    const confirmed = await confirmAction({
      title: '写入并信任这个项目的运行配置？',
      description: '会在项目里写入开发服务器配置并信任它，之后 Agent 可以用它启动预览。',
      details: `${suggestion.dev}\n${suggestion.url ?? '自动检测端口'}`,
      confirmLabel: '写入并信任'
    })
    if (!confirmed) return
    try {
      const current = await rpc.call('projects.config', { path: conversation.workspacePath }).catch(() => null)
      const config = {
        ...(current?.config ?? {}),
        dev: suggestion.dev,
        ...(suggestion.url ? { url: suggestion.url } : {})
      }
      const info = await rpc.call('projects.writeConfig', { path: conversation.workspacePath, config })
      if (info?.hash) await rpc.call('projects.trustConfig', { path: conversation.workspacePath, hash: info.hash })
      setSuggestion(null)
      setTrustHash(null)
      await startEnvironment()
    } catch (error) {
      notify(`配置失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const trustAndStart = async () => {
    if (!rpc || !conversation || !trustHash) return
    try {
      await rpc.call('projects.trustConfig', { path: conversation.workspacePath, hash: trustHash })
      setTrustHash(null)
      await startEnvironment()
    } catch (error) {
      notify(`信任失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 编辑器自己完成写入和信任；这里只清掉旧的提示，并把已启动的环境带回状态栏。
  const configStarted = (next: AppEnvironment) => {
    setEnvironment(next)
    setTrustHash(null)
    setSuggestion(null)
  }

  const stopEnvironment = async () => {
    if (!rpc || !activeId) return
    try {
      setEnvironment(await rpc.call('environments.stop', { id: activeId }))
    } catch (error) {
      notify(`停止失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const openEnvironment = async () => {
    if (!rpc || !activeId || !environment?.url) return
    await rpc.call('browser.newTab', { conversationId: activeId, url: environment.url }).catch((error) =>
      notify(`打开失败：${error instanceof Error ? error.message : String(error)}`)
    )
  }

  const modelValue = conversation?.chatOptions?.model ?? models.find((each) => each.isDefault)?.id ?? models[0]?.id ?? ''
  const modelOptions = models.length
    ? models.map((each) => ({ value: each.id, label: each.label, description: each.description ?? undefined, efforts: each.efforts }))
    : conversation?.chatOptions?.model
      ? [{ value: conversation.chatOptions.model, label: conversation.chatOptions.model }]
      : [{ value: '', label: '默认模型' }]
  const busy =
    Boolean(conversation?.starting) ||
    items.some((item) => (item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming)

  const agentKind = conversation?.agent ?? 'claude'
  const providerId = conversation?.modelProvider ?? null
  const providerCapable = agentDescriptor(agentKind).capabilities.modelProviders.length > 0
  const providerChoice = providerSelection({
    providers,
    agent: agentKind,
    providerId,
    fallbackName: conversation?.route?.name ?? null
  })
  // 继承上级配置、已归档或由聊天平台管理的会话不能单独换 Provider 或账号。
  const configurationLocked = Boolean(
    conversation &&
      (conversation.profile ||
        conversation.squadRunId ||
        conversation.parentConversationId ||
        conversation.discussionId ||
        conversation.workspaceReadOnly ||
        conversation.helperOf != null ||
        conversation.channel ||
        conversation.archivedAt != null)
  )
  // 没有当前 Provider 也没有可选项时不渲染，避免点开只有“本机账号”的死控件。
  const providerSwitchable = Boolean(
    conversation &&
      rpc?.features.includes('provider-selection-v2') &&
      providerCapable &&
      !configurationLocked &&
      providerChoice.selectable
  )
  const providerSwitchReason = switchingProvider
    ? '正在切换 Provider…'
    : busy || conversation?.chat?.turn === 'running'
      ? '请在当前回合结束后再切换 Provider'
      : null
  // 用 Provider 的会话不跑在 Agent 账号上；沿用上级配置的会话也不能单独换账号。
  const accountChoice = accountSelection({
    accounts: accountList,
    agent: agentKind,
    selected: conversation?.chatOptions?.account ?? null
  })
  const accountSwitchable = Boolean(
    conversation &&
      rpc?.features.includes('conversation-accounts') &&
      !providerId &&
      !configurationLocked &&
      accountChoice.selectable
  )
  const accountSwitchReason = switchingAccount
    ? '正在切换账号…'
    : busy || conversation?.chat?.turn === 'running'
      ? '请在当前回合结束后再切换账号'
      : null

  // 切换由 core 保存到会话，并会按新 Provider 重启 Agent；模型列表随后重新读取。
  const switchProvider = async (value: string) => {
    if (!rpc || !conversation || !activeId) return
    const next = value || null
    if (next === (conversation.modelProvider ?? null)) return
    setSwitchingProvider(true)
    try {
      const updated = await rpc.call('conversations.setModelProvider', { id: activeId, modelProvider: next })
      useCore.setState((state) => ({
        conversations: state.conversations.map((each) => (each.id === updated.id ? updated : each))
      }))
      const name = providerChoice.options.find((option) => option.value === (next ?? ''))?.label
      notify(next ? `已切换到 ${updated.route?.name ?? name ?? next}` : '已切换回本机账号')
    } catch (error) {
      notify(`切换 Provider 失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSwitchingProvider(false)
    }
  }

  // 切换账号由 core 保存到会话；空闲的 Agent 会按新账号重启，下一轮继续。
  const switchAccount = async (value: string) => {
    if (!rpc || !conversation || !activeId) return
    const next = value || null
    if (next === (conversation.chatOptions?.account ?? null)) return
    setSwitchingAccount(true)
    try {
      const updated = await rpc.call('conversations.setAccount', { id: activeId, account: next })
      useCore.setState((state) => ({
        conversations: state.conversations.map((each) => (each.id === updated.id ? updated : each))
      }))
      const name = next
        ? accountChoice.options.find((option) => option.value === next)?.label ?? next
        : null
      notify(name ? `已切换到账号 ${name}` : '已改为跟随当前账号')
    } catch (error) {
      notify(`切换账号失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSwitchingAccount(false)
    }
  }

  const state = latestChatState(items)
  // 发送按钮要以 core 的回合状态为准：工具运行中可能还没有流式文本，busy 会短暂为 false。
  // awaiting 也是回合的一部分：Agent 正等着审批/回答，仍可插话或被中断。
  const running =
    busy ||
    conversation?.chat?.turn === 'running' ||
    conversation?.chat?.turn === 'awaiting'
  // Starting a warmed agent is not a turn: with nothing sent, the button stays Send, never Stop.
  const turnRunning =
    conversation?.chat?.turn === 'running' ||
    conversation?.chat?.turn === 'awaiting' ||
    items.some((item) =>
      (item.kind === 'tool' && item.status === 'running') ||
      ((item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming)
    )
  // 插话能力同样按回合判断：长时间的工具调用期间没有流式文本，若只看 busy，
  // “插入最早一条”会在最需要插入的时候被禁用。
  const steerable = running && state?.steerable === true
  const queued = state?.queue ?? []
  const queuePaused = state?.queuePaused === true
  const queuePauseReason = state?.queuePauseReason ?? null
  const queuePauseSupported = Boolean(rpc?.features.includes('chat-queue-pause'))
  const queueControls = queueControlsState({
    supported: queuePauseSupported,
    paused: queuePaused,
    pauseReason: queuePauseReason,
    queueLength: queued.length,
    busy: queueBusy
  })
  // 等待处理的请求是对话项的事实：已处理的留在记录里，未处理的进输入框上方的卡片。
  const pendingRequests = useMemo(
    () =>
      items.filter(
        (item): item is RequestItem =>
          (item.kind === 'approval' || item.kind === 'question') && item.resolution === null
      ),
    [items]
  )
  // 请求全部处理完后把焦点还给输入框，用户可以直接继续写。
  const hadPendingRequests = useRef(false)
  useEffect(() => {
    if (pendingRequests.length > 0) {
      hadPendingRequests.current = true
      return
    }
    if (!hadPendingRequests.current) return
    hadPendingRequests.current = false
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [pendingRequests.length])
  const [queueOpen, setQueueOpen] = useState(true)
  const [queueInterrupting, setQueueInterrupting] = useState(false)
  const [followUpBehavior, setFollowUpBehavior] = useState<FollowUpBehavior>(readFollowUpBehavior)
  // Agent 预测的下一句只作为 ghost placeholder；Esc 收起后同一条建议不再出现。
  const [dismissedPromptSuggestion, setDismissedPromptSuggestion] = useState<string | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  // 进行中的回合在首个实时条目出现前先占一行，避免发送后聊天看起来是空的。
  const lastUserIndex = items.findLastIndex((item) => item.kind === 'user')
  const latestUser = lastUserIndex >= 0 ? items[lastUserIndex] : undefined
  const lastUserText = latestUser?.kind === 'user' ? latestUser.text : ''
  const lastUserReferences = latestUser?.kind === 'user' ? latestUser.references ?? [] : []
  const conversationPermission =
    CHAT_PERMISSION_MODES.find((mode) => mode === conversation?.chatOptions?.permissionMode) ?? null
  const descriptorModes = agentDescriptor(agentKind).modes
  const planSupported = descriptorModes.plan !== undefined
  const isKnownMode = (mode: string): mode is (typeof CHAT_PERMISSION_MODES)[number] =>
    CHAT_PERMISSION_MODES.some((each) => each === mode)
  // 运行中由 core 报出实际可用的模式；空闲或旧 core 退回描述符列出的模式。
  const stateModes = state?.permissionModes ?? []
  const offeredModes = (stateModes.length ? stateModes : Object.keys(descriptorModes))
    .filter(isKnownMode)
    .filter((mode) => descriptorModes[mode] !== undefined)
  const currentPermission = conversation?.chatOptions?.permissionMode ?? state?.permissionMode ?? null
  const permissionOptions: Array<{ value: string; label: string; description?: string }> = (() => {
    const seen = new Set<string>()
    const options: Array<{ value: string; label: string; description?: string }> = offeredModes.flatMap((mode) => {
      if (seen.has(mode)) return []
      seen.add(mode)
      const text = descriptorModes[mode]
      return [{ value: mode, label: text?.label ?? mode, description: text?.description }]
    })
    // Agent 自己的模式名不在描述符里时仍然显示当前值，避免列表看似“没有权限模式”。
    if (currentPermission && !seen.has(currentPermission)) {
      const known = isKnownMode(currentPermission)
      const text = known ? descriptorModes[currentPermission] : undefined
      options.unshift({ value: currentPermission, label: text?.label ?? currentPermission, description: text?.description })
    }
    return options
  })()
  // A steer inserted into a running turn does not start a second "thinking" row: the command or
  // stream already running in that stage is the activity the user should see.
  const liveActivity = latestUser?.kind === 'user' && items.some(
    (item) =>
      item.stageId === latestUser.stageId &&
      ((item.kind === 'tool' && item.status === 'running') ||
        ((item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming))
  )
  const waitingForFirstReply =
    !liveActivity &&
    pendingRequests.length === 0 &&
    (sending ||
      (running &&
        lastUserIndex >= 0 &&
        !items
          .slice(lastUserIndex + 1)
          .some((item) =>
            item.kind === 'assistant' || item.kind === 'reasoning' || item.kind === 'tool' || item.kind === 'notice'
          )))
  const failedTurnText =
    conversation?.lastTurn?.stageId
      ? items
          .flatMap((item) =>
            (item.kind === 'assistant' || item.kind === 'notice') &&
            item.stageId === conversation.lastTurn?.stageId
              ? [item.text]
              : []
          )
          .join(String.fromCharCode(10))
      : ''
  const freshSessionNeeded = needsFreshSession(failedTurnText)
  // 发送失败、项目启动失败或最近一条错误通知指向缺失的工作区时，才给出恢复入口。
  const workspaceErrorMessage = useMemo(() => {
    const candidates: Array<string | null | undefined> = [sendError, environment?.lastError]
    const lastNotice = [...items]
      .reverse()
      .find((item) => item.kind === 'notice' && item.level === 'error')
    if (lastNotice?.kind === 'notice') candidates.push(lastNotice.text)
    return candidates.find((text): text is string => Boolean(text) && isMissingWorkspaceError(text)) ?? null
  }, [sendError, environment?.lastError, items])
  const workspaceError =
    workspaceErrorMessage && workspaceErrorMessage !== dismissedWorkspaceError ? workspaceErrorMessage : null
  // 引用也算可发送内容；只有图片或引用时同样允许发送。
  const hasOutgoing = Boolean(text.trim() || images.length || replyQuotes.length)
  // 附件只在“这条发送还没被接收、输入框内容仍属于它”时冻结：带图片的消息要等上传完；
  // 文字已被乐观接收后，用户可以为下一条消息继续加附件（同 Orca，发送不再锁住输入框）。
  const attachmentsLocked = sending && hasOutgoing
  // 只有带图片的发送还需要在按钮上显示进度；文字发送发出即被接收，按钮马上回到可用态。
  const sendInProgress = sending && images.length > 0
  // 等待中的问题只能在上方卡片里回答；审批则允许用一条消息“拒绝并改变方向”。
  const pendingQuestion = pendingRequests.find((item) => item.kind === 'question') ?? null
  const pendingApprovals = pendingRequests.filter((item) => item.kind === 'approval')
  // 空输入、空闲、无附件、无请求时，把 Agent 预测的下一句作为 ghost placeholder。
  // 输入框一有内容或菜单打开就收回，避免遮住用户正在写的东西。
  const promptSuggestion = promptSuggestionFor({
    suggestion: conversation?.chat?.suggestion,
    dismissed: dismissedPromptSuggestion,
    text,
    imageCount: images.length,
    reply: replyQuotes.length > 0,
    pending: pendingRequests.length > 0,
    idle: !turnRunning && !sending,
    sending,
    triggerOpen: trigger !== null
  })
  // 不能插话的 Agent 在运行中仍可“先停后发”；与 Orca 的 Interrupt & send 对应。
  const interruptSendable = canInterruptSend({
    running: turnRunning,
    steerable,
    feature: Boolean(rpc?.features.includes('chat-interrupt-settle'))
  })
  // 复制当前会话配置另开一轮；任务、讨论、子会话等不满足复用条件时不给这个入口。
  const reusable = Boolean(
    rpc?.features.includes('conversation-configuration') &&
    conversation &&
    canReuseConversation(conversation)
  )
  const scheduleEnabled = Boolean(
    rpc?.features.includes('schedules') &&
    conversation &&
    agentDescriptor(conversation.agent).capabilities.unattended &&
    !conversation.routineId &&
    !conversation.helperOf
  )
  const scheduleBlocked = !hasOutgoing
    ? '先写点什么或添加图片再定时'
    : images.length > 0 && !rpc?.features.includes('schedule-images')
      ? '当前 core 还不能定时发送图片'
      : null
  // 上下文刻度只使用 core 已上报的数据；窗口未知时不猜测，整条刻度直接不出现。
  // 最新 state 可能在失败后被清空 context；回退到最近一条仍带上下文的 state，
  // 再回退到会话持久化的读数，避免模型/强度切换后刻度消失。
  const contextUse =
    latestChatState(items, (item) => item.context !== null)?.context ??
    conversation?.context ??
    null
  const contextWindow =
    contextUse?.window ?? models.find((each) => each.id === modelValue)?.contextWindow ?? null
  const contextPercent =
    contextUse && contextWindow && contextWindow > 0
      ? Math.min(1, contextUse.used / contextWindow)
      : null

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    void rpc.call('system.agentCliStatus', {}).then(
      (statuses) => {
        if (disposed) return
        // 只把已安装或由工作台管理的 Agent 放进切换菜单；可安装/缺失的不展示。
        const installed = statuses
          .filter((status) => status.availability === 'current' || status.availability === 'managed' || status.availability === 'unknown')
          .map((status) => status.agent)
        setInstalledAgents(installed)
      },
      () => {
        if (disposed) return
        setInstalledAgents(null)
        setAgentStatusFailed(true)
      }
    )
    return () => { disposed = true }
  }, [rpc])

  // 状态还在读取时只显示当前 Agent，避免短暂把未安装的 Agent 全列出来；读取失败才回退完整列表。
  const switchableAgents = installedAgents
    ? AGENT_KINDS.filter((kind) => installedAgents.includes(kind) || kind === conversation?.agent)
    : agentStatusFailed
      ? AGENT_KINDS
      : conversation?.agent
        ? [conversation.agent]
        : []
  const agentOptions = switchableAgents.map((kind) => ({
    value: kind,
    label: agentDescriptor(kind).label,
  }))

  // 会话中途换 Agent 走 core 的 handoff：保留聊天记录，新 Agent 从当前上下文继续。
  const performAgentSwitch = async (next: AgentKind, note: string) => {
    if (!conversation) return
    try {
      await handoffToAgent(conversation.id, next, note)
      setModels([])
      setAgentHandoff(null)
      setHandoffNote('')
      notify(`已交给 ${agentDescriptor(next).label}`)
    } catch (error) {
      notify(`切换 Agent 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // A poisoned provider history (tool_definition vs tool_reference) cannot be retried in place.
  // Start a fresh conversation with the same workspace/model/effort and put the user's last words
  // back in the composer, so nothing is lost except the incompatible history.
  const continueInNewSession = async () => {
    if (!conversation) return
    const lastUser = [...items]
      .reverse()
      .find((item): item is Extract<ChatItem, { kind: 'user' }> => item.kind === 'user')
    const project = conversation.projectPaths[0] ?? conversation.workspacePath
    if (!project) {
      notify('没有可用的项目路径，无法新建会话')
      return
    }
    const options = conversation.chatOptions
    const permissionMode = CHAT_PERMISSION_MODES.find((mode) => mode === options?.permissionMode)
    try {
      const id = await useCore.getState().createDeferred([project], {
        agent: conversation.agent,
        model: options?.model ?? modelValue,
        ...(options?.effort ? { effort: options.effort } : {}),
        ...(permissionMode ? { permissionMode } : {})
      })
      const carried = lastUser?.kind === 'user' && lastUser.text.trim() ? lastUser.text : ''
      const carriedReferences = lastUser?.kind === 'user' ? lastUser.references ?? [] : []
      // Write the draft before switching, so the activeId effect reads it instead of overwriting
      // a composer seed that was inserted in the same React batch.
      if (carried) {
        const carriedContent = shortenMentionedText({ text: carried, mentions: carriedReferences })
        writeDraftContent(id, { text: carriedContent.text, references: carriedContent.mentions })
      }
      useShell.getState().openChat(id)
      await useCore.getState().select(id)
      notify(carried ? '已在新会话继续，原消息已放回输入框' : '已在新会话继续')
    } catch (error) {
      notify(`新建会话失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const switchAgent = async (value: string) => {
    if (!conversation || !activeId || value === conversation.agent) return
    const next = AGENT_KINDS.find((kind) => kind === value)
    if (!next) return
    const untouched = !items.some((item) => item.kind !== 'state') && !conversation.lastTurn
    if (untouched) {
      await performAgentSwitch(next, '')
      return
    }
    if (busy) {
      notify('当前 Agent 还在执行，请先停止再切换')
      return
    }
    // Electron 没有 window.prompt；交接说明用应用内弹窗，不能静默中止切换。
    setHandoffNote('')
    setAgentHandoff(next)
  }

  useEffect(() => {
    if (trigger?.kind !== 'file' || !rpc || !activeId) return
    let disposed = false
    setFileLoading(true)
    const timer = setTimeout(() => {
      void rpc
        .call('conversations.searchFiles', { id: activeId, query: trigger.query.trim() })
        .then((found) => {
          if (disposed) return
          setFileMatches(found.slice(0, 30))
          setFileLoading(false)
        })
        .catch(() => {
          if (disposed) return
          setFileMatches([])
          setFileLoading(false)
        })
    }, 160)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [trigger?.kind, trigger?.query, rpc, activeId])

  // 打开 @ 菜单时拉一次可派发的 Agent 和小队；文件搜索仍按输入实时查询。
  useEffect(() => {
    if (trigger?.kind !== 'file' || !rpc || !activeId) return
    let cancelled = false
    const agents = rpc.features.includes('direct-agent-calls')
      ? rpc.call('agentCalls.targets', { id: activeId }).catch(() => [])
      : Promise.resolve([])
    const squads = rpc.features.includes('squad-calls')
      ? rpc.call('squadCalls.targets', { id: activeId }).catch(() => [])
      : Promise.resolve([])
    void Promise.all([agents, squads]).then(([agentTargets, squadTargets]) => {
      if (cancelled) return
      setCallTargets({
        agents: agentTargets.flatMap((target) =>
          target.profileId
            ? [{
                key: `agent:${target.profileId}`,
                label: target.name,
                detail: target.description || agentDescriptor(target.agent).label,
                group: 'Agent',
                target: { kind: 'agent' as const, id: target.profileId, name: target.name }
              }]
            : []
        ),
        squads: squadTargets.flatMap((target) =>
          target.reason === null
            ? [{
                key: `squad:${target.squad.id}`,
                label: target.squad.name,
                detail: target.squad.description ?? '小队',
                group: '小队',
                target: { kind: 'squad' as const, id: target.squad.id, name: target.squad.name }
              }]
            : []
        )
      })
    })
    return () => {
      cancelled = true
    }
  }, [trigger?.kind, rpc, activeId])

  useEffect(() => {
    if (trigger?.kind !== 'command' || !rpc || !activeId) return
    // 同一个聊天里命令列表不会变；只在打开菜单或换聊天后读取一次。
    if (commandsLoadedFor.current === activeId) return
    let disposed = false
    setCommandsLoading(true)
    // /plan is Antumi's own, not the agent's: keep it first and never duplicate an agent one.
    const withPlan = (found: ChatCommand[]) =>
      planSupported ? [PLAN_COMMAND, ...found.filter((command) => command.name !== 'plan')] : found
    void rpc
      .call('conversations.chatCommands', { id: activeId })
      .then((found) => {
        if (disposed) return
        setCommands(withPlan(found ?? []))
        commandsLoadedFor.current = activeId
        setCommandsLoading(false)
      })
      .catch(() => {
        if (disposed) return
        setCommands(withPlan([]))
        commandsLoadedFor.current = activeId
        setCommandsLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [trigger?.kind, rpc, activeId, planSupported])

  const insertAtCaret = (value: string) => {
    const element = textareaRef.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? start
    const next = `${text.slice(0, start)}${value}${text.slice(end)}`
    setText(next, { caret: start + value.length })
    setTrigger(null)
    triggerDismissed.current = false
    requestAnimationFrame(() => {
      element?.focus()
      const caret = start + value.length
      element?.setSelectionRange(caret, caret)
    })
  }

  // 从草稿和光标重新推导菜单；组字期间跳过，Esc 关闭后等下一次输入再恢复。
  const syncTrigger = (value: string, caret: number | null, allowWhenDismissed: boolean) => {
    if (composing.current) return
    if (triggerDismissed.current && !allowWhenDismissed) return
    const next = caret === null ? null : detectTrigger(value, caret)
    setTrigger(next)
    if (!next) setActiveIndex(0)
  }

  const changeText = (value: string, caret: number | null) => {
    setText(value)
    setSendError(null)
    triggerDismissed.current = false
    syncTrigger(value, caret, true)
  }

  const syncTriggerFromCaret = () => {
    const element = textareaRef.current
    if (!element) return
    syncTrigger(element.value, element.selectionStart, false)
  }

  const dismissTrigger = () => {
    triggerDismissed.current = true
    setTrigger(null)
  }

  // 工具栏的 @ 与 / 按钮也走同一条触发路径：光标在词中时先补空格，满足行首/空白后的规则。
  const startTrigger = (kind: 'file' | 'command') => {
    if (trigger?.kind === kind) {
      dismissTrigger()
      requestAnimationFrame(() => textareaRef.current?.focus())
      return
    }
    const element = textareaRef.current
    const caret = element?.selectionStart ?? text.length
    const selectionEnd = element?.selectionEnd ?? caret
    // 光标已在同类 token 里（例如 Esc 关闭后再次点按钮）时复用它，不重复插入触发符。
    const existing = detectTrigger(text, caret)
    if (existing && existing.kind === kind) {
      triggerDismissed.current = false
      setTrigger(existing)
      setActiveIndex(0)
      requestAnimationFrame(() => element?.focus())
      return
    }
    const marker = kind === 'file' ? '@' : '/'
    // 没有选区且光标在词中时，把触发符放到词尾，避免把原来的 token 劈开。
    const inToken = selectionEnd === caret && caret > 0 && /\S/.test(text[caret - 1] ?? '')
    const at = inToken ? tokenEnd(text, caret) : caret
    const prefix = at > 0 && /\S/.test(text[at - 1] ?? '') ? ' ' : ''
    setText(`${text.slice(0, at)}${prefix}${marker}${text.slice(inToken ? at : selectionEnd)}`)
    triggerDismissed.current = false
    const start = at + prefix.length
    setTrigger({ kind, start, query: '' })
    setActiveIndex(0)
    requestAnimationFrame(() => {
      element?.focus()
      const caretAt = start + 1
      element?.setSelectionRange(caretAt, caretAt)
    })
  }

  // 插入选项时替换整个触发 token，并把光标放到新 token 之后。
  const insertTriggerToken = (value: string) => {
    const element = textareaRef.current
    const caret = element?.selectionStart ?? text.length
    const start = trigger?.start ?? caret
    const end = Math.max(tokenEnd(text, caret), element?.selectionEnd ?? caret)
    setText(`${text.slice(0, start)}${value}${text.slice(end)}`, { caret: start + value.length })
    setTrigger(null)
    triggerDismissed.current = false
    requestAnimationFrame(() => {
      element?.focus()
      const caretAt = start + value.length
      element?.setSelectionRange(caretAt, caretAt)
    })
  }

  // 选择一个提及：输入框里放短名，引用跨度随正文保存，发送时才展开成完整路径/链接。
  const insertMentionTarget = (target: MentionTarget, closing = true) => {
    const element = textareaRef.current
    const caret = element?.selectionStart ?? text.length
    const range = trigger
      ? { start: trigger.start, end: Math.max(tokenEnd(text, caret), element?.selectionEnd ?? caret), query: trigger.query }
      : { start: caret, end: caret, query: '' }
    const placed = placeMention({ text, mentions: referencesRef.current }, range, target)
    setText(placed.value.text, { references: placed.value.mentions, caret: placed.caret })
    setTrigger(null)
    triggerDismissed.current = false
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(placed.caret, placed.caret)
    })
  }

  const rememberCommand = (name: string) => {
    setRecentCommands((current) => {
      const next = [name, ...current.filter((each) => each !== name)].slice(0, RECENT_COMMAND_LIMIT)
      writeRecentCommands(next)
      return next
    })
  }

  const chooseCommand = (command: ChatCommand) => {
    rememberCommand(command.name)
    const saved = pinnedByName.get(command.name)
    if (saved) {
      // 用户保存的提示词命令：把正文直接展开进输入框，而不是发给 Agent 一个斜杠名。
      const prompt = saved.prompt.split(CHAT_COMMAND_ARGUMENTS).join('').trim()
      if (prompt) insertTriggerToken(prompt)
      return
    }
    insertTriggerToken(`/${command.name} `)
  }

  const insertMentionTargets = (targets: readonly MentionTarget[]) => {
    if (!targets.length) return
    const element = textareaRef.current
    const caret = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? caret
    const placed = placeTargets({ text, mentions: referencesRef.current }, caret, end, targets)
    setText(placed.value.text, { references: placed.value.mentions, caret: placed.caret })
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(placed.caret, placed.caret)
    })
  }
  // 文件上传完成时用的是最新一次渲染的正文和引用，而不是发起上传时的快照。
  useEffect(() => {
    insertTargetsRef.current = insertMentionTargets
  })

  // 长粘贴存成会话里的文本文件；输入框只留一个短引用，失败时退回原文。
  const savePastedText = async (value: string) => {
    if (!rpc || !activeId) {
      insertAtCaret(value)
      return
    }
    const conversationId = activeId
    pastingTextRef.current = true
    setPastingText(true)
    try {
      const target = await keepPastedText(rpc, conversationId, value)
      // 上传期间切走时不要再插进新会话。
      if (useCore.getState().activeId !== conversationId) return
      if (target) insertMentionTarget(target)
      else {
        insertAtCaret(value)
        notify('长粘贴保存失败，已作为普通文本放入输入框')
      }
    } finally {
      pastingTextRef.current = false
      setPastingText(false)
    }
  }

  const attachPaths = async (paths: string[]) => {
    if (!rpc || !activeId || !paths.length) return
    const conversationId = activeId
    const targets: MentionTarget[] = []
    for (const source of paths) {
      // 已经在项目里的文件直接引用原路径；项目外的才复制到会话附件目录。
      const inside = pathTarget(source, 'file', conversation?.workspacePath ?? null)
      if (inside.kind === 'file' && inside.relative !== null) {
        targets.push(inside)
        continue
      }
      try {
        const attached = await rpc.call('files.attach', { conversationId, path: source })
        targets.push({ kind: 'file', path: attached.path, relative: attached.relative })
      } catch (error) {
        notify(`添加附件失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (useCore.getState().activeId !== conversationId) return
    insertMentionTargets(targets)
  }

  // File 对象不再依赖本地路径：上传到 core 的会话附件目录，远程 core 和浏览器也同样可用。
  const attachFiles = (files: File[]) => {
    fileUploads.addFiles(files)
  }

  // A copied file reaches the page as a File, or as file:// URIs when the source app only put
  // those on the clipboard; both go to the same attach path.
  const pasteFiles = (data: DataTransfer) => {
    const all = [...(data.files ?? [])]
    const images = imageFilesOf(data)
    const files = all.filter((file) => !images.includes(file))
    if (images.length) addFiles(images)
    if (files.length) void attachFiles(files)
    if (all.length) return true
    const paths = data
      .getData('text/uri-list')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('file://'))
      .map((line) => {
        try {
          return decodeURIComponent(new URL(line).pathname).replace(/^\/([A-Za-z]:)/, '$1')
        } catch {
          return ''
        }
      })
      .filter(Boolean)
    if (paths.length) void attachPaths(paths)
    return paths.length > 0
  }

  const commandQuery = trigger?.kind === 'command' ? trigger.query.trim().toLowerCase() : ''
  // 用户置顶的提示词命令：只在这一会话的项目里可选，排在 Agent 命令前面。
  const pinnedSaved = savedCommands
    .filter((command) => command.pinnedAt != null)
    .filter((command) =>
      !command.projectPath ||
      conversation?.projectPaths.includes(command.projectPath) ||
      command.projectPath === conversation?.workspacePath
    )
    .sort((left, right) => (left.pinnedAt ?? 0) - (right.pinnedAt ?? 0))
  const pinnedByName = new Map(pinnedSaved.map((command) => [command.name, command]))
  const pinnedEntries: ChatCommand[] = pinnedSaved.map((command) => ({
    name: command.name,
    description: command.description,
    argumentHint: null
  }))
  const pinnedNames = new Set(pinnedEntries.map((command) => command.name))
  const allCommands = [
    ...pinnedEntries,
    ...commands.filter((command) => !pinnedByName.has(command.name))
  ]
  const matchingCommands = allCommands
    .map((command) => ({ command, rank: commandMatchRank(command, commandQuery) }))
    .filter((entry) => entry.rank >= 0)
    .sort((left, right) =>
      left.rank - right.rank || left.command.name.localeCompare(right.command.name)
    )
    .map((entry) => entry.command)
  const commandGroups: Array<{ title: string; items: ChatCommand[] }> = []
  if (commandQuery) {
    // 搜索时只按“名字命中优先、说明命中靠后”排一张表，技能和命令不再分开，避免分组打乱顺序。
    if (matchingCommands.length) commandGroups.push({ title: '匹配结果', items: matchingCommands })
  } else {
    // 没有过滤词时置顶命令最前，其次最近用过，其余按命令/技能分组。
    if (pinnedEntries.length) commandGroups.push({ title: '置顶命令', items: pinnedEntries })
    const recentItems = recentCommands
      .map((name) => commands.find((command) => command.name === name))
      .filter((command): command is ChatCommand =>
        command !== undefined && !pinnedNames.has(command.name))
    const recentNames = new Set(recentItems.map((command) => command.name))
    const remainingCommands = matchingCommands.filter(
      (command) => !recentNames.has(command.name) && !pinnedNames.has(command.name)
    )
    if (recentItems.length) commandGroups.push({ title: '最近使用', items: recentItems })
    const plainCommands = remainingCommands.filter((command) => command.kind !== 'skill')
    const skillCommands = remainingCommands.filter((command) => command.kind === 'skill')
    if (plainCommands.length) commandGroups.push({ title: '命令', items: plainCommands })
    if (skillCommands.length) commandGroups.push({ title: '技能', items: skillCommands })
  }
  const menuCommands = commandGroups.flatMap((group) => group.items)
  // @ 菜单：文件、项目、其他会话、Agent、小队共用一个列表；短名和引用目标一起插入。
  const mentionOptions = useMemo(() => {
    if (trigger?.kind !== 'file') return []
    const needle = trigger.query.trim().toLowerCase()
    const options: ComposerMentionOption[] = []
    for (const file of fileMatches) {
      const target = fileTarget(file, conversation?.workspacePath ?? null)
      options.push({
        key: `file:${file.path}`,
        label: mentionLabel(target),
        detail: file.relative,
        group: file.kind === 'directory' ? '文件夹' : '文件',
        target
      })
    }
    for (const path of matchProjects(recentProjects, needle)) {
      options.push({
        key: `project:${path}`,
        label: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
        detail: path,
        group: '项目',
        target: { kind: 'project', path, relative: null }
      })
    }
    for (const entry of matchConversations(conversations, needle, activeId ?? undefined)) {
      options.push({
        key: `conversation:${entry.id}`,
        label: entry.title || entry.id.slice(0, 8),
        detail: [
          agentDescriptor(entry.agent).label,
          entry.projectPaths[0]?.split(/[\\/]/).filter(Boolean).at(-1)
        ].filter(Boolean).join(' · '),
        group: '会话',
        target: { kind: 'conversation', id: entry.id, title: entry.title }
      })
    }
    for (const target of callTargets.agents) {
      if (needle && !target.label.toLowerCase().includes(needle)) continue
      options.push(target)
    }
    for (const target of callTargets.squads) {
      if (needle && !target.label.toLowerCase().includes(needle)) continue
      options.push(target)
    }
    return options.slice(0, 40)
  }, [trigger?.kind, trigger?.query, fileMatches, recentProjects, conversations, activeId, callTargets, conversation?.workspacePath])
  const menuCount =
    trigger?.kind === 'file' ? mentionOptions.length : trigger?.kind === 'command' ? menuCommands.length : 0
  const activeCommand = trigger?.kind === 'command' ? menuCommands[activeIndex] : undefined
  const activeMention = trigger?.kind === 'file' ? mentionOptions[activeIndex] : undefined

  // 换过滤词时从头选择；结果变少时把选择收回到最后一项。
  useEffect(() => {
    setActiveIndex(0)
  }, [trigger?.kind, trigger?.query])

  useEffect(() => {
    setActiveIndex((index) => (index >= menuCount ? Math.max(0, menuCount - 1) : index))
  }, [menuCount])

  // 键盘选择时让高亮项始终留在可视区，命令很多时也不会选到看不见的项。
  useEffect(() => {
    const active = menuList.current?.querySelector('.is-active')
    if (active instanceof HTMLElement) active.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, trigger?.kind, trigger?.query])

  const pinToBottom = (smooth = false) => {
    const element = scroll.current
    if (!element) return
    element.scrollTo({ top: element.scrollHeight, ...(smooth ? { behavior: 'smooth' as const } : {}) })
    lastHeight.current = element.scrollHeight
    setAwayFromBottom(false)
  }

  const toBottom = () => {
    stickToBottom.current = true
    setAwayFromBottom(false)
    // 回到最新时释放用户向上读出来的旧轮次；最新一轮始终挂载。
    setWindowStart(null)
    pinToBottom(true)
  }

  const clearFindHighlights = useCallback(() => {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return
    CSS.highlights.delete('chat-find-all')
    CSS.highlights.delete('chat-find-current')
  }, [])

  const applyFindHighlights = useCallback((query: string, current: Range | null) => {
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return
    const root = scroll.current
    if (!root) return
    const ranges = chatFindRanges(root, query)
    CSS.highlights.set('chat-find-all', new Highlight(...ranges))
    const active = current
      ? ranges.find(
          (range) =>
            range.startContainer === current.startContainer && range.startOffset === current.startOffset
        )
      : undefined
    const highlight = new Highlight(...(active ? [active] : []))
    highlight.priority = 1
    CSS.highlights.set('chat-find-current', highlight)
  }, [])

  // 命中来自 ChatItem 数据；这里只负责展开折叠内容并把对应消息滚到视口中间。
  const goToFindHit = useCallback(
    (hit: ChatFindHit | null, query: string) => {
      const root = scroll.current
      if (!root || !hit) {
        clearFindHighlights()
        return
      }
      setRevealedIds((current) => (current.has(hit.itemId) ? current : new Set([...current, hit.itemId])))
      let cancelled = false
      let attempts = 0
      const tick = () => {
        if (cancelled) return
        const element = root.querySelector<HTMLElement>(`[data-find-id="${CSS.escape(hit.itemId)}"]`)
        if (!element) {
          if (attempts++ < 10) window.setTimeout(tick, 40)
          return
        }
        element.querySelectorAll('details').forEach((detail) => {
          if (detail instanceof HTMLDetailsElement) detail.open = true
        })
        const ranges = chatFindRanges(element, query)
        // 折叠的工具输出是异步展开的；还没渲染出正文时再等一帧，避免只滚到标题行。
        if (!ranges.length && attempts++ < 10) {
          window.setTimeout(tick, 40)
          return
        }
        const target = ranges[hit.occurrence % Math.max(1, ranges.length)] ?? null
        if (target) {
          const bounds = target.getBoundingClientRect()
          const box = root.getBoundingClientRect()
          root.scrollTo({
            top: root.scrollTop + bounds.top - box.top - root.clientHeight / 2 + bounds.height / 2,
            behavior: 'smooth'
          })
        } else {
          element.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
        applyFindHighlights(query, target)
      }
      const timer = window.setTimeout(tick, 40)
      return () => {
        cancelled = true
        window.clearTimeout(timer)
      }
    },
    [applyFindHighlights, clearFindHighlights]
  )

  const findItemId = findHit?.itemId ?? null
  const findOccurrence = findHit?.occurrence ?? 0

  // 命中落在已卸载的旧轮次时，先把窗口补到那一轮；goToFindHit 的重试会等到节点出现。
  useEffect(() => {
    if (!findItemId) return
    const index = chunks.findIndex((chunk) => chunk.itemIds.includes(findItemId))
    if (index < 0) return
    setWindowState((previous) => {
      const current =
        previous.conversationId === activeId && previous.start !== null
          ? Math.min(previous.start, tailStartRef.current)
          : tailStartRef.current
      if (index >= current) return previous
      return { conversationId: activeId, start: index }
    })
  }, [findItemId, chunks, activeId])

  // server 查找返回的命中可能还没加载：先按 id 取到它附近，再走正常的滚动/高亮。
  useEffect(() => {
    if (!findOpen || !findItemId || !rpc?.features.includes('chat-search')) return
    if (chunks.some((chunk) => chunk.itemIds.includes(findItemId))) return
    if (revealingFind.current === findItemId) return
    revealingFind.current = findItemId
    void revealChatItem(findItemId)
      .then((found) => {
        revealingFind.current = null
        if (found) goToFindHit(findHit, findQuery)
      })
      .catch(() => {
        revealingFind.current = null
      })
  }, [findOpen, findItemId, chunks, rpc, revealChatItem, goToFindHit, findHit, findQuery])

  useEffect(() => {
    if (!findOpen) {
      clearFindHighlights()
      return
    }
    return goToFindHit(findHit, findQuery)
  }, [findOpen, findQuery, findItemId, findOccurrence, goToFindHit, clearFindHighlights])

  useEffect(() => clearFindHighlights, [clearFindHighlights])

  const closeFind = useCallback(() => {
    setFindOpen(false)
    clearFindHighlights()
  }, [clearFindHighlights])

  const openFind = useCallback(() => {
    setFindOpen(true)
    requestAnimationFrame(() => {
      findInput.current?.focus()
      findInput.current?.select()
    })
  }, [])

  const moveFind = useCallback(
    (direction: number) => {
      if (!findCount) return
      setFindIndex((current) => nextFindIndex(current, direction, findCount))
    },
    [findCount]
  )

  useEffect(() => {
    // 查找键位来自统一注册表；弹窗与终端有自己的查找行为，不在这里接管。
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return
      if (matchesKeybindingAction('find-in-chat', event)) {
        const target = event.target
        if (target instanceof Element && target.closest('[role="dialog"], dialog, .xterm')) return
        event.preventDefault()
        openFind()
        return
      }
      if (findOpen && event.key === 'Escape') {
        event.preventDefault()
        closeFind()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [findOpen, closeFind, openFind])

  // 切会话时查找属于上一个对话，直接清空；引用由上面的草稿恢复负责，不能在这里清掉。
  useEffect(() => {
    setFindOpen(false)
    setFindQuery('')
    setFindIndex(0)
    setRevealedIds(new Set())
    clearFindHighlights()
  }, [activeId, clearFindHighlights])

  // 命令面板或快捷键发来的查找请求复用同一条查找栏；请求在会话挂载前到达时由模块缓存。
  useEffect(
    () =>
      subscribeChatFindRequest((query) => {
        setFindQuery(query)
        setFindIndex(0)
        setFindOpen(true)
        requestAnimationFrame(() => {
          findInput.current?.focus()
          findInput.current?.select()
        })
      }),
    []
  )

  // 新会话以 deferStart 创建，第一条消息前必须先启动 Agent；启动中 core 会拒绝发送。
  const ensureAgentStarted = async (id: string, allowBypass?: boolean): Promise<void> => {
    if (!rpc) return
    let current = await rpc.call('conversations.get', { id })
    if (current.sessionId && !current.starting) return
    if (!current.starting) {
      notify('正在启动 Agent…')
      const bypass = allowBypass ?? current.chatOptions?.permissionMode === 'bypass'
      current = await rpc.call('conversations.continue', { id, allowBypass: bypass })
    }
    for (let attempt = 0; attempt < 80; attempt++) {
      current = await rpc.call('conversations.get', { id })
      if (current.sessionId && !current.starting) return
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error('Agent 启动超时，请检查 Agent CLI 是否已安装并登录')
  }

  // `/plan` is a composer command of Antumi's own, not a message. It switches the stage now
  // (or the next start, when idle) and leaves the plan approval to pick the run mode. Text after
  // it goes back to the composer, ready for that planned turn.
  // A /plan message runs once in planning; when its turn settles, the mode the conversation had
  // before it comes back. The check keeps running after a chat switch, so planning never sticks.
  async function restorePlanAfterTurn(
    id: string,
    previous: string,
    lastTurnBefore: string | null | undefined
  ): Promise<void> {
    if (!rpc) return
    const started = Date.now()
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      let current
      try {
        current = await rpc.call('conversations.get', { id })
      } catch {
        return
      }
      if (current.chat?.turn !== 'idle') continue
      const newTurn = Boolean(current.lastTurn?.id && current.lastTurn.id !== lastTurnBefore)
      // No turn started at all (a dropped send): restore after a short grace so plan never sticks.
      if (!newTurn && Date.now() - started < 5000) continue
      try {
        await rpc.call('conversations.setOption', { id, option: 'permissionMode', value: previous })
      } catch (error) {
        notify(`恢复权限模式失败：${error instanceof Error ? error.message : String(error)}`)
      }
      return
    }
  }

  // 正文和引用一起展开：输入框里是短名，发给 core 的是完整路径/链接；
  // 引用跨度跟着引用块和首尾空白一起平移，消息气泡才能继续显示短名。
  const composeOutgoing = (draft: string, refs: readonly ChatReference[]) => {
    const expanded = writeMentionedText(
      { text: draft, mentions: [...refs] },
      conversation?.agent ?? 'claude'
    )
    const trimmed = expanded.text.trim()
    const leadingTrim = expanded.text.length - expanded.text.trimStart().length
    const quotePrefix = replyQuotes.length
      ? `${replyQuotes.map(quoteBlockOf).join('\n\n')}\n\n`
      : ''
    const sendText = quotePrefix + trimmed
    const shift = quotePrefix.length - leadingTrim
    const sendReferences = expanded.references
      .map((reference) => ({
        ...reference,
        start: reference.start + shift,
        end: reference.end + shift
      }))
      .filter((reference) => reference.start >= 0 && reference.end <= sendText.length)
    return { sendText, sendReferences }
  }

  const acceptPromptSuggestion = () => {
    if (!promptSuggestion) return
    const value = promptSuggestion
    setText(value, { caret: value.length })
    // 程序化写 value 后浏览器不保证光标在末尾；显式放到建议末尾，接着输入就是追加。
    requestAnimationFrame(() => {
      const input = textareaRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(value.length, value.length)
    })
  }

  // 把这条草稿发到一个沿用当前配置的新会话；当前会话继续运行，草稿在成功后清掉。
  const sendNew = async () => {
    if (!rpc || !activeId || !conversation || !reusable) return
    if (alternateSendBusy.current) return
    if (pastingTextRef.current) {
      notify('正在保存粘贴的文本，请稍候')
      return
    }
    if (pendingQuestion) {
      notify('先在上方回答 Agent 的问题，或取消这个请求')
      return
    }
    if (attachmentsFailed) {
      notify('有附件上传失败，请重试或移除后再发送')
      return
    }
    if (attachmentsUploading) {
      notify('附件正在上传，请稍候再发送')
      return
    }
    const outgoing = composeOutgoing(text, referencesRef.current)
    if (!outgoing.sendText.trim() && images.length === 0) return
    const conversationId = activeId
    const draft = text
    const quotes = replyQuotesRef.current
    const imageCount = images.length
    alternateSendBusy.current = true
    try {
      const imageIds = images.length
        ? await waitForImages(images.map((image) => image.key))
        : []
      const created = await withinSendBudget(sendToNewConversation(rpc, conversation, {
        text: outgoing.sendText,
        references: outgoing.sendReferences,
        imageIds
      }))
      const primary = created.projectPaths[0]
      useCore.setState((state) => ({
        conversations: [created, ...state.conversations.filter((each) => each.id !== created.id)],
        recentProjects:
          primary && !state.recentProjects.includes(primary)
            ? [primary, ...state.recentProjects]
            : state.recentProjects
      }))
      // 先清掉原会话草稿，再切过去；打开失败时消息仍已发送，不会诱导用户重发。
      clearAcceptedDraft(conversationId, newSendAttempt({ text: draft, quotes, images: imageCount }))
      notify('已在新会话发送')
      try {
        await useCore.getState().select(created.id)
      } catch {
        notify('消息已在新会话发送，但打开新会话失败，可从侧栏进入')
      }
    } catch (error) {
      notify(`发送到新会话失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      alternateSendBusy.current = false
    }
  }

  // 定时发送不立刻启动 Agent：core 保存消息和附件，到期后按无人值守模式运行。
  const scheduleSend = async (notBefore: number | null): Promise<boolean> => {
    if (!rpc || !activeId) return false
    if (alternateSendBusy.current) return false
    if (pastingTextRef.current) {
      notify('正在保存粘贴的文本，请稍候')
      return false
    }
    if (pendingQuestion) {
      notify('先在上方回答 Agent 的问题，或取消这个请求')
      return false
    }
    if (attachmentsFailed) {
      notify('有附件上传失败，请重试或移除后再发送')
      return false
    }
    if (attachmentsUploading) {
      notify('附件正在上传，请稍候再发送')
      return false
    }
    const outgoing = composeOutgoing(text, referencesRef.current)
    if (!outgoing.sendText.trim() && images.length === 0) {
      notify('先写点什么或添加图片再定时')
      return false
    }
    if (images.length > 0 && !rpc.features.includes('schedule-images')) {
      notify('当前 core 还不能定时发送图片')
      return false
    }
    const conversationId = activeId
    const draft = text
    const quotes = replyQuotesRef.current
    const imageCount = images.length
    alternateSendBusy.current = true
    try {
      const imageIds = images.length
        ? await waitForImages(images.map((image) => image.key))
        : []
      await withinSendBudget(rpc.call('schedules.create', {
        target: {
          kind: 'conversation',
          conversationId,
          text: outgoing.sendText,
          ...(outgoing.sendReferences.length
            ? { references: outgoing.sendReferences }
            : {}),
          ...(imageIds.length ? { images: imageIds } : {})
        },
        notBefore
      }))
      clearAcceptedDraft(conversationId, newSendAttempt({ text: draft, quotes, images: imageCount }))
      notify(`已安排${scheduleLabel(notBefore)}`)
      return true
    } catch (error) {
      notify(`定时发送失败：${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      alternateSendBusy.current = false
    }
  }

  const take = (
    mode?: FollowUpBehavior | 'interrupt',
    options?: { fresh?: boolean; text?: string; planPrevious?: string; references?: readonly ChatReference[] }
  ) => {
    if (pastingTextRef.current) {
      notify('正在保存粘贴的文本，请稍候')
      return
    }
    if (attachmentsFailed) {
      notify('有附件上传失败，请重试或移除后再发送')
      return
    }
    if (attachmentsUploading) {
      notify('附件正在上传，请稍候再发送')
      return
    }
    const draft = options?.text ?? text
    const draftReferences = options?.references ?? referencesRef.current
    const body = draft.trim()
    const quotes = replyQuotes
    // 只有图片或引用也能发送；core 接受不带文字的图片消息。
    if ((!body && !images.length && !quotes.length) || !rpc || !activeId) return
    // 问题必须在上方卡片里回答。审批不必先点卡片：发送一条消息就等于拒绝它并改变方向。
    if (pendingQuestion) {
      notify('先在上方回答 Agent 的问题，或取消这个请求')
      return
    }
    const approvals = pendingRequests.filter((item) => item.kind === 'approval')
    const conversationId = activeId
    const planPrevious = options?.planPrevious ?? null
    const lastTurnBefore = conversation?.lastTurn?.id ?? null
    // 输入框里的 /plan 只给这一条消息用：先切到规划，回合结束后恢复原权限。
    const planCommand = /^\/plan(?:\s+([\s\S]*))?$/i.exec(body)
    if (planCommand) {
      const rest = (planCommand[1] ?? '').trim()
      if (!rest) {
        notify('在 /plan 后面输入这次要规划的内容，例如：/plan 帮我梳理…')
        return
      }
      if (conversation?.chat?.turn === 'running') {
        notify('当前这一轮还在执行，请等它结束后再用 /plan')
        return
      }
      const previous = state?.permissionMode ?? conversation?.chatOptions?.permissionMode ?? 'ask'
      // 只清掉命令本身；图片仍然属于这条消息，提及跟着正文向后移。
      const planReferences = shiftMentions(draftReferences, text, rest, 0)
      writeDraftContent(conversationId, { text: '', references: [] })
      setTextState('')
      setReferences([])
      referencesRef.current = []
      textRef.current = ''
      setTrigger(null)
      setSendError(null)
      take(undefined, {
        text: rest,
        references: planReferences,
        ...(previous !== 'plan' ? { planPrevious: previous } : {})
      })
      return
    }
    // 短名在发送时展开成完整路径/链接；正文和引用一起提交，消息里才能显示回短名。
    const { sendText, sendReferences } = composeOutgoing(draft, draftReferences)
    // 上一次结果未知的发送，只要草稿内容没变就沿用同一 ref/attempt：
    // core 已收下时这次是 no-op，不会变成两条消息。用户明确选择“作为新消息”时才换 ref。
    const saved = options?.fresh ? null : readSendAttempt(conversationId)
    const reuse = saved && saved.text === draft && sameQuotes(attemptQuotes(saved), quotes) ? saved : null
    if (options?.fresh && saved) forgetSendAttempt(conversationId, saved.ref)
    const attempt = reuse ?? newSendAttempt({ text: draft, quotes, images: images.length })
    // 先落这次发送，再清草稿：即使启动期间应用退出，重开也能按同一 ref 核对并恢复。
    rememberSendAttempt(conversationId, attempt)
    // 用户主动发送时回到最新一侧；窗口上限可能已经把最新块卸掉，否则消息发出去了却看不见。
    setWindowStart(null)
    // 纯文本消息按 Orca 的 admission 处理：气泡立刻出现、输入框立刻空出，发送请求在后台完成。
    // 正在跑的一轮同样适用：用户边看 AI 思考边补一句，不该被一个发送锁挡住。
    // 带图片的消息仍等上传与 core 接受后再清；审批先拒绝卡片，也不乐观显示，避免重复。
    const optimistic = images.length === 0 && body.length > 0 && pendingRequests.length === 0
    if (optimistic) {
      setPendingSend({ conversationId, text: withQuotes(quotes, body), ref: attempt.ref })
      clearDraft(conversationId)
      if (draftId.current === conversationId) {
        setTextState('')
        setReferences([])
        textRef.current = ''
        referencesRef.current = []
        setReplyQuotes([])
        replyQuotesRef.current = []
      }
    }
    beginSendRequest(conversationId)
    setSendError(null)
    setSendUncertain(null)
    void (async () => {
      // 上传附件或启动 Agent 失败时消息还没有交给 core，不必按“结果未知”处理。
      let dispatched = false
      let planApplied = false
      // 已乐观清掉的草稿在确定没送达时放回去；用户已输入的新内容接在后面，不覆盖。
      const restoreOptimisticDraft = () => {
        if (!optimistic) return
        const here = draftId.current === conversationId
        const stored = here ? null : readDraft(conversationId)
        const current = here ? textRef.current : (stored?.text ?? '')
        const merged = current.trim() ? `${draft}\n\n${current}` : draft
        const mergedReferences = current.trim()
          ? shiftMentions(draftReferences, draft, merged, null)
          : [...draftReferences]
        const currentQuotes = here
          ? replyQuotesRef.current
          : (stored?.quotes ?? (stored?.quote ? [stored.quote] : []))
        writeDraftContent(conversationId, { text: merged, references: mergedReferences })
        if (here) {
          setTextState(merged)
          setReferences(mergedReferences)
          textRef.current = merged
          referencesRef.current = mergedReferences
        }
        if (!currentQuotes.length && quotes.length) {
          writeDraftQuotes(conversationId, quotes)
          if (here) {
            setReplyQuotes(quotes)
            replyQuotesRef.current = quotes
          }
        }
      }
      // 这条消息没有发出去：把这一条用的规划模式立刻还原，别留在会话上。
      const restorePlanNow = () => {
        if (!planApplied || !planPrevious) return
        planApplied = false
        void rpc.call('conversations.setOption', { id: conversationId, option: 'permissionMode', value: planPrevious }).catch(() => {})
      }
      // /plan 的正文是单独送进发送流程的；失败时它不在草稿状态里，需要放回输入框。
      const restoreCommandText = () => {
        if (options?.text && !optimistic && draftId.current === conversationId) setText(draft)
      }
      try {
        // 延迟创建的空会话没有 model/effort；先落盘界面显示的模型，避免 CLI 回退到本机配置。
        const chatOptions = conversation?.chatOptions
        if (!chatOptions?.model && modelValue) {
          await setOption('model', modelValue)
          if (chatOptions?.effort) await setOption('effort', chatOptions.effort)
        }
        // 这一条消息要在规划模式下跑：先切过去，启动的 Agent 也从规划开始。
        if (planPrevious) {
          await rpc.call('conversations.setOption', { id: conversationId, option: 'permissionMode', value: 'plan' })
          planApplied = true
        }
        // 图片在加入时已开始后台上传；发送只等待这批图片并取附件 id。
        const imageIds = images.length
          ? await waitForImages(images.map((image) => image.key))
          : []
        // Starting in plan must not revoke a bypass the conversation already had.
        const bypass = planPrevious === 'bypass' || conversation?.chatOptions?.permissionMode === 'bypass'
        await ensureAgentStarted(conversationId, bypass)
        // 带审批发送：先拒绝上方请求；回合可能因此结束，所以后面仍带上 queue，
        // core 会在空闲时立即发送，回合还在时排队或插入。
        for (const request of approvals) {
          // 有 choices 的 Agent 需要一个明确的拒绝选项；优先不带授权的纯拒绝。
          const deny =
            request.choices?.find((choice) => choice.decision === 'deny' && choice.grants.length === 0) ??
            request.choices?.find((choice) => choice.decision === 'deny')
          await rpc.call('conversations.respond', {
            id: conversationId,
            requestId: request.requestId,
            decision: 'deny',
            ...(deny ? { choice: deny.id } : {})
          })
        }
        const interrupting = mode === 'interrupt'
        // “中断并发送”不插入旧回合：先让回合 settle，再把消息作为下一轮发出。
        if (interrupting) {
          try {
            await rpc.call('conversations.interrupt', { id: conversationId, settle: true })
          } catch {
            // 回合可能已经结束；发送本身会给出最终结果。
          }
          // stop 之后 Agent 可能已经退出；需要时重新启动，否则 send 会没有可用的会话。
          await ensureAgentStarted(conversationId, bypass)
        }
        const desired = interrupting ? 'queue' : (mode ?? (running && steerable ? followUpBehavior : 'queue'))
        // 带审批发送时，即使用户默认排队，也要把消息送进等待中的回合去改变方向。
        const steer = !interrupting && steerable && (approvals.length > 0 || desired === 'steer')
        // core 比界面更清楚 agent 是否还在跑；总是带 queue，空闲时会立即发送，忙时等待而不是报错。
        // 同时带 steer 时 core 只在真的运行中插入，空闲则直接开会话，不会卡在队列里。
        // ref/deliveryAttempt 让同一次发送在回复丢失后仍可安全重试。
        dispatched = true
        // 发送预算与 Orca 一致：core 超过 30 秒没有回执就按“结果未知”查回执，
        // 不再让输入框永远停在发送中。底层请求不会被取消，重试仍用同一 ref 去重。
        await withinSendBudget(rpc.call('conversations.send', {
          id: conversationId,
          text: sendText,
          ...(sendReferences.length ? { references: sendReferences } : {}),
          ...(imageIds.length ? { images: imageIds } : {}),
          ...(steer ? { steer: true, queue: true } : { queue: true }),
          ref: attempt.ref,
          deliveryAttempt: attempt.attempt
        }), SEND_BUDGET_MS)
        forgetSendAttempt(conversationId, attempt.ref)
        clearAcceptedDraft(conversationId, attempt)
        if (planApplied && planPrevious) {
          planApplied = false
          void restorePlanAfterTurn(conversationId, planPrevious, lastTurnBefore)
        }
        if (interrupting) notify('已中断当前回合并发送')
        else if (approvals.length) notify(steer ? '已拒绝上方请求并插入当前轮' : '已拒绝上方请求，消息已排队')
        else if (steer) notify('已插入当前一轮')
        else if (busy || conversation?.chat?.turn === 'running') notify('已排队，当前一轮结束后发送')
      } catch (error) {
        // 失败时保留文字、图片和引用供重试；已上传但未引用的附件由 core 定期清理。
        const message = error instanceof Error ? error.message : String(error)
        // 发送期间用户可能已切到别的聊天；错误只显示在它所属的会话里。
        // 尝试记录仍保留，切回原会话时会重新核对。
        const shownHere = draftId.current === conversationId
        if (!dispatched) {
          // 还没调用 conversations.send：消息一定没进 core，直接保留草稿等用户重试。
          forgetSendAttempt(conversationId, attempt.ref)
          restoreOptimisticDraft()
          restoreCommandText()
          restorePlanNow()
          setPendingSend(null)
          if (shownHere) {
            setSendUncertain(null)
            setSendError(message)
          }
          notify(`发送失败：${message}`)
          return
        }
        if (classifySendFailure(error) === 'rejected') {
          // core 明确拒绝，消息没有写入；丢掉这次尝试，重试时用新的 ref 即可。
          forgetSendAttempt(conversationId, attempt.ref)
          restoreOptimisticDraft()
          restoreCommandText()
          restorePlanNow()
          setPendingSend(null)
          if (shownHere) {
            setSendUncertain(null)
            setSendError(message)
          }
          notify(`发送失败：${message}`)
          return
        }
        // 结果未知：先按这次 attempt 查回执。已送达的只清草稿，绝不自动再发一条。
        const status = await querySendDelivery(rpc, conversationId, attempt)
        if (status === 'submitted' || status === 'queued') {
          forgetSendAttempt(conversationId, attempt.ref)
          clearAcceptedDraft(conversationId, attempt)
          if (planApplied && planPrevious) {
            planApplied = false
            void restorePlanAfterTurn(conversationId, planPrevious, lastTurnBefore)
          }
          if (draftId.current === conversationId) notify('消息已送达；之前没有收到确认。')
        } else {
          setPendingSend(null)
          if (status === 'undelivered') {
            forgetSendAttempt(conversationId, attempt.ref)
            restoreOptimisticDraft()
            restoreCommandText()
            restorePlanNow()
          } else {
            restoreCommandText()
            // 乐观接收已清空草稿；结果未确认时把正文放回空输入框，用户可检查后再决定。
            restoreAttemptText(conversationId, attempt)
            if (planApplied && planPrevious) {
              planApplied = false
              void restorePlanAfterTurn(conversationId, planPrevious, lastTurnBefore)
            }
          }
          // 不在这个会话里就不弹错误；草稿已写回，切回时再核对。
          if (draftId.current === conversationId) {
            if (status === 'undelivered') {
              setSendUncertain(null)
              setSendError('消息没有送达，可以重试。')
              notify('消息没有送达，可以重试。')
            } else {
              setSendUncertain(attempt)
              setSendError('发送结果未确认，消息可能已经送达。')
            }
          }
        }
      } finally {
        restorePlanNow()
        endSendRequest(conversationId)
      }
    })()
  }

  // 结果未知时由用户显式检查；只有确认未送达才回到可以重试的状态。
  const checkPendingSend = async () => {
    if (!rpc || !activeId || !sendUncertain) return
    const status = await querySendDelivery(rpc, activeId, sendUncertain)
    if (status === 'submitted' || status === 'queued') {
      forgetSendAttempt(activeId, sendUncertain.ref)
      clearAcceptedDraft(activeId, sendUncertain)
      setSendUncertain(null)
      setSendError(null)
      notify('消息已送达')
    } else if (status === 'undelivered') {
      restoreAttemptText(activeId, sendUncertain)
      setSendUncertain(null)
      setSendError('消息没有送达，可以重试。')
      notify('消息没有送达，可以重试。')
    } else {
      // 仍无法确认：正文先回到空输入框，用户可检查后再决定是否作为新消息发送。
      restoreAttemptText(activeId, sendUncertain)
      notify(
        status === 'uncertain'
          ? '仍无法确认发送结果；可以先检查本轮输出。'
          : '暂时无法连接 core 检查发送结果。'
      )
    }
  }

  // 取回排队消息编辑：core 确认撤回成功后才放回输入框。
  // 已经离开队列的消息绝不补回输入框，否则用户会误以为它还等着发送。
  const editQueued = async (message: ChatQueued) => {
    if (!rpc || !activeId || queueEditBusy.current) return
    if (message.images.length && images.length + message.images.length > MAX_CHAT_IMAGES) {
      notify(`一条消息最多 ${MAX_CHAT_IMAGES} 张图片，请先移除一些再取回这条排队消息`)
      return
    }
    queueEditBusy.current = true
    try {
      // 先把排队消息的图片取回来；取不到就不撤回，避免消息留在队列外却缺图。
      let files: File[] = []
      if (message.images.length) {
        try {
          files = await attachmentFiles(rpc, message.images)
        } catch (error) {
          notify(`取回排队消息的图片失败：${error instanceof Error ? error.message : String(error)}`)
          return
        }
      }
      if (useCore.getState().activeId !== activeId) return
      rememberQueuedEditRecovery(activeId, message)
      const outcome = await takeQueuedForEdit(rpc, activeId, message.ref)
      if (!outcome.ok) {
        forgetQueuedEditRecovery(activeId)
        if (outcome.kind === 'left-queue') {
          notify('这条消息已经离开队列（可能已发送或被取消），没有放回输入框。', {
            tone: 'info',
            action: { label: '定位到最新', run: toBottom }
          })
        } else {
          notify(`取回排队消息失败：${outcome.message}`, { tone: 'error' })
        }
        return
      }
      // 撤回后用户切走：不要写进新会话；保留恢复记录，回到原会话时自动补回。
      if (useCore.getState().activeId !== activeId) {
        notify('已切换到其他会话，这条排队消息会在回到原会话时恢复')
        return
      }
      restoreQueuedEditContent({
        ref: message.ref,
        text: message.text,
        references: message.references ?? [],
        images: message.images,
        at: Date.now()
      }, files)
      forgetQueuedEditRecovery(activeId)
      requestAnimationFrame(() => textareaRef.current?.focus())
    } finally {
      queueEditBusy.current = false
    }
  }

  // 同一会话的队列动作串行执行；key 带会话 id，切换会话后旧请求不会挡住新会话。
  const runQueueAction = useCallback(
    async (chatId: string, action: string, run: () => Promise<void>) => {
      const guard = queueGuard.current
      if (guard.busy(`${chatId}:`)) return
      const key = `${chatId}:${action}`
      if (!guard.begin(key)) return
      rerenderAfterQueueAction((version) => version + 1)
      try {
        await run()
      } finally {
        guard.end(key)
        rerenderAfterQueueAction((version) => version + 1)
      }
    },
    []
  )

  const sendQueueNow = async (ref: string) => {
    const id = activeId
    if (!rpc || !id) return
    await runQueueAction(id, `send:${ref}`, async () => {
      try {
        // now:true 把这条从队列取出，能插入运行中的回合就插入，否则立刻开始一轮。
        await rpc.call('conversations.sendQueued', { id, ref, now: true })
      } catch (error) {
        notify(`发送排队消息失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  const insertEarliestQueued = async () => {
    const first = queued[0]
    if (!first) return
    await sendQueueNow(first.ref)
  }

  const sendAllQueued = async () => {
    const id = activeId
    if (!rpc || !id) return
    // 批次快照：按下这一刻的队列才算“全部”，之后新入队或改动的消息不混进这一批。
    const batch = queueBatchSnapshot(queued)
    if (!batch.length) return
    await runQueueAction(id, 'send-all', async () => {
      let sent = 0
      for (let index = 0; index < batch.length; index++) {
        const ref = batch[index]
        if (!ref) continue
        try {
          await rpc.call('conversations.sendQueued', { id, ref, now: true })
          sent += 1
        } catch (error) {
          // 当前 Agent 不能插入运行中的回合：把这一条和剩余的放回队列，本轮结束后依次发出。
          const rest = batch.slice(index)
          const released = await Promise.allSettled(
            rest.map((each) => rpc.call('conversations.sendQueued', { id, ref: each }))
          )
          if (released.every((result) => result.status === 'rejected')) {
            notify(`全部发送失败：${error instanceof Error ? error.message : String(error)}`)
          } else {
            notify(`已立即发送 ${sent} 条，其余将在当前回合结束后发送`)
          }
          return
        }
      }
      notify(`已发送全部 ${sent} 条排队消息`)
    })
  }

  // 队列操作各自的禁用原因：按钮不做事时必须说清为什么，避免出现“点了没反应”。
  const queueOrderReason = !rpc
    ? 'core 未连接'
    : !rpc.features.includes('chat-queue-order')
      ? '当前 core 不支持调整排队顺序'
      : null
  const queueSteerReason = !rpc
    ? 'core 未连接'
    : !running
      ? '当前没有运行中的回合'
      : !steerable
        ? '当前 Agent 不支持把消息插入运行中的回合'
        : !queued.length
          ? '没有排队消息'
          : null
  const interruptSendReason = !rpc
    ? 'core 未连接'
    : !rpc.features.includes('chat-interrupt-settle')
      ? '当前 core 不支持中断并立即发送'
      : !running
        ? '当前没有运行中的回合'
        : !queued.length
          ? '没有排队消息'
          : null

  const toggleQueuePause = async () => {
    const id = activeId
    if (!rpc || !id) return
    const control = queuePaused ? queueControls.resume : queueControls.pause
    if (control.disabled) {
      if (control.reason) notify(control.reason)
      return
    }
    await runQueueAction(id, queuePaused ? 'resume' : 'pause', async () => {
      try {
        if (queuePaused) await rpc.call('conversations.resumeQueue', { id })
        else await rpc.call('conversations.pauseQueue', { id })
      } catch (error) {
        notify(`${queuePaused ? '继续' : '暂停'}队列失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  const clearQueueNow = async () => {
    const id = activeId
    if (!rpc || !id) return
    if (queueControls.clear.disabled) {
      if (queueControls.clear.reason) notify(queueControls.clear.reason)
      return
    }
    await runQueueAction(id, 'clear', async () => {
      try {
        await rpc.call('conversations.clearQueue', { id })
      } catch (error) {
        notify(`清空队列失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  const moveQueued = async (ref: string, direction: 'up' | 'down') => {
    const id = activeId
    if (!rpc || !id) return
    if (queueOrderReason) {
      notify(queueOrderReason)
      return
    }
    await runQueueAction(id, `move:${ref}`, async () => {
      try {
        await rpc.call('conversations.moveQueued', { id, ref, direction })
      } catch (error) {
        notify(`调整排队顺序失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  const releaseQueued = async (ref: string) => {
    const id = activeId
    if (!rpc || !id) return
    await runQueueAction(id, `release:${ref}`, async () => {
      try {
        // 不带 now：让暂缓的消息回到队列，在本轮结束后按顺序发出。
        await rpc.call('conversations.sendQueued', { id, ref })
      } catch (error) {
        notify(`放行排队消息失败：${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }

  // 队首插话：把最早一条排队消息送进运行中的回合；只有 Agent 支持插话时才可用。
  const steerQueuedHead = async () => {
    const head = queued[0]
    if (!head) return
    if (queueSteerReason) {
      notify(queueSteerReason)
      return
    }
    await sendQueueNow(head.ref)
  }

  // 中断并发送：先等被中断的回合真正结束（core 的 settle），再把队首立即送出。
  const interruptAndSendHead = async () => {
    const head = queued[0]
    if (!head) return
    if (interruptSendReason) {
      notify(interruptSendReason)
      return
    }
    const id = activeId
    if (!rpc || !id) return
    await runQueueAction(id, 'interrupt-send', async () => {
      setQueueInterrupting(true)
      try {
        await rpc.call('conversations.interrupt', { id, settle: true })
        await rpc.call('conversations.sendQueued', { id, ref: head.ref, now: true })
      } catch (error) {
        notify(`中断并发送失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        setQueueInterrupting(false)
      }
    })
  }

  const escapingStop = useRef(false)
  const stopOnEscape = useCallback(async () => {
    if (escapingStop.current) return
    escapingStop.current = true
    try {
      // 断开时先重连：否则“执行中”和停止按钮都只会在没有连接的会话上失败。
      const current = useCore.getState()
      if (!current.rpc) {
        notify('正在重新连接 core…')
        await current.connect(5)
        if (!useCore.getState().rpc) throw new Error('core 仍未连接')
      }
      await stop()
    } catch (error) {
      notify(`停止失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      escapingStop.current = false
    }
  }, [stop, notify])
  // 只停一个后台子 Agent：ConversationService 转给 live driver。Claude 用 stop_task
  // 停掉 task_started 给出的 task_id；Codex 的 spawnAgent 从不被标记 stoppable，
  // 因为 app-server 没有面向客户端的单子 Agent 停止请求，只能随父回合停止。
  const stopSubagent = useCallback(async (itemId: string) => {
    const current = useCore.getState()
    if (!current.rpc || !current.activeId) throw new Error('core 未连接')
    await current.rpc.call('conversations.stopBackground', { id: current.activeId, itemId })
  }, [])

  // Esc 直接停止运行中的回合，即使输入框里已经有草稿。菜单、查找、弹窗和等待中的请求
  // 优先处理自己的 Esc；文档级监听只在它们都不在场时接手。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (!running || pendingRequests.length > 0) return
      if (findOpen || trigger || agentHandoff || editingConfig) return
      if (document.querySelector('.select-menu, .agent-picker-menu, [role="menu"]')) return
      const target = event.target
      if (target instanceof Element && target.closest('[role="dialog"], [role="listbox"], .composer-menu, .explorer-editor-host')) return
      event.preventDefault()
      void stopOnEscape()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [running, pendingRequests.length, findOpen, trigger, agentHandoff, editingConfig, stopOnEscape])

  useEffect(() => {
    // 关窗或卸载时补写当前会话的位置；平时由 150ms 防抖和切会话时的补写负责。
    const flush = () => {
      const id = activeConversation.current
      const record = id ? scrollMemory.current.get(id) : null
      if (id && record && record.top > 0) writeSavedTranscriptScroll(localStorage, id, record)
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      if (scrollSave.current) clearTimeout(scrollSave.current)
      flush()
    }
  }, [])

  useEffect(() => {
    const previous = previousConversationId.current
    if (previous && previous !== activeId) {
      // 切走时把还没落盘的防抖保存补写掉；内存里的 top 在每次滚动时都更新过，
      // 不依赖切换后的 DOM 还停在上一个会话。
      if (scrollSave.current) {
        clearTimeout(scrollSave.current)
        scrollSave.current = null
      }
      const memory = scrollMemory.current.get(previous)
      if (memory && memory.top > 0) writeSavedTranscriptScroll(localStorage, previous, memory)
    } else if (scrollSave.current) {
      clearTimeout(scrollSave.current)
      scrollSave.current = null
    }
    previousConversationId.current = activeId
    restoreFetches.current = 0
    restoreLoading.current = false
    let saved: SavedTranscriptScroll | null = scrollMemory.current.get(activeId ?? '') ?? null
    if (!saved) {
      try {
        saved = readSavedTranscriptScroll(localStorage, activeId ?? '')
      } catch {
        saved = null
      }
    }
    pendingRestore.current = saved && saved.top > 0 ? saved : null
    stickToBottom.current = pendingRestore.current === null
    // 新会话从最新一轮打开；恢复记录若在更早的位置，下面的 effect 会把窗口补到那里。
    setWindowStart(null)
    if (pendingRestore.current === null) pinToBottom()
  }, [activeId])

  // Images and markdown arrive after the first scroll; keep the bottom while the user stays there.
  useEffect(() => {
    const content = column.current
    if (!content) return
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) pinToBottom()
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const record = pendingRestore.current
    const element = scroll.current
    if (!record || !element || chunks.length === 0) {
      if (!record && stickToBottom.current) pinToBottom()
      return
    }
    const settle = () => {
      const away = element.scrollHeight - element.scrollTop - element.clientHeight > 120
      stickToBottom.current = !away
      setAwayFromBottom(away && items.length > 0)
    }
    let frame = 0
    const key = record.key
    if (key) {
      const index = chunks.findIndex((chunk) => chunk.key === key)
      if (index >= 0) {
        // 记录指向的轮次在窗口外（更早或已被上限卸掉）：先让它挂载，下一次渲染再定位。
        if (index < effectiveStart || index >= effectiveEnd) {
          setWindowStart(Math.min(index, transcriptTailStart(chunks.length)))
          return
        }
        frame = requestAnimationFrame(() => {
          const target = findChunkElement(element, key)
          if (target) {
            const offset = target.getBoundingClientRect().top - element.getBoundingClientRect().top
            element.scrollTop += offset - (record.offset ?? offset)
          } else {
            element.scrollTop = record.top
          }
          pendingRestore.current = null
          settle()
        })
        return () => cancelAnimationFrame(frame)
      }
      // 记录指向的轮次还没读进来：按游标继续向前补，直到找到它或补页预算用完。
      if (hasEarlier && !selectError && restoreFetches.current < MAX_RESTORE_PAGES) {
        if (restoreLoading.current) return
        restoreLoading.current = true
        restoreFetches.current += 1
        void loadEarlier().finally(() => {
          restoreLoading.current = false
          // 加载完成或失败后再让 effect 跑一次；失败时由 selectError 走下面的兜底。
          if (pendingRestore.current === record) setRestoreTick((tick) => tick + 1)
        })
        return
      }
    }
    frame = requestAnimationFrame(() => {
      const max = element.scrollHeight - element.clientHeight
      // 旧记录或尚未加载的分页可能落在窗口上方；先把本地轮次全部挂上，避免被夹到最底部。
      if (record.top > max + 1 && effectiveStart > 0) {
        setWindowStart(0)
        return
      }
      // 找不到原来的锚点就停在已加载内容的最早处；夹到 max 会把人带到会话末尾。
      element.scrollTop = record.top <= max + 1 ? Math.max(0, record.top) : 0
      pendingRestore.current = null
      settle()
    })
    return () => cancelAnimationFrame(frame)
  }, [chunks.length, effectiveStart, effectiveEnd, items.length, activeId, hasEarlier, loadEarlier, selectError, restoreTick])

  return (
    <>
      {findOpen ? (
        <div className="chat-find" role="search" aria-label="在当前对话中查找">
          <div className="chat-find-bar">
            <Icon name="search" size={15} />
            <input
              ref={findInput}
              className="chat-find-input"
              type="search"
              value={findQuery}
              placeholder="查找当前对话"
              aria-label="查找当前对话的消息和计划"
              title="搜索当前对话的消息、计划和折叠的工具内容"
              onChange={(event) => {
                setFindQuery(event.target.value)
                setFindIndex(0)
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  moveFind(event.shiftKey ? -1 : 1)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeFind()
                }
              }}
            />
            <span className="chat-find-count" role="status" aria-live="polite">
              {findCount ? `${findPosition + 1} / ${findCount}` : '0 / 0'}
            </span>
            <button
              type="button"
              className="icon-btn tiny chat-find-previous"
              aria-label="上一个匹配"
              title="上一个匹配（Shift+Enter）"
              disabled={!findCount}
              onClick={() => moveFind(-1)}
            >
              <Icon name="chevron" size={12} />
            </button>
            <button
              type="button"
              className="icon-btn tiny"
              aria-label="下一个匹配"
              title="下一个匹配（Enter）"
              disabled={!findCount}
              onClick={() => moveFind(1)}
            >
              <Icon name="chevron" size={12} />
            </button>
            <button
              type="button"
              className="icon-btn tiny chat-find-close"
              aria-label="关闭查找"
              title="关闭（Esc）"
              onClick={closeFind}
            >
              <Icon name="plus" size={12} />
            </button>
          </div>
        </div>
      ) : null}
      <div
        className="thread-scroll"
        ref={scroll}
        onWheel={(event) => {
          const element = scroll.current
          if (!element) return
          const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80
          // Wheel up means the user wants to read older content; wheel back down near the end re-pins.
          if (event.deltaY < 0) {
            stickToBottom.current = false
            // 用户开始向上读时固定窗口，避免新轮次追加时把正在读的旧轮次移出窗口。
            if (windowStart === null && effectiveStart > 0) setWindowStart(effectiveStart)
          } else if (nearBottom) {
            stickToBottom.current = true
          }
        }}
        onScroll={() => {
          const element = scroll.current
          if (!element) return
          const away = element.scrollHeight - element.scrollTop - element.clientHeight > 120
          stickToBottom.current = !away
          setAwayFromBottom(away && items.length > 0)
          // 回到最底部后释放向上读出来的旧轮次；查找定位期间不释放，避免命中节点被卸载。
          if (
            !away &&
            element.scrollHeight - element.scrollTop - element.clientHeight < 24 &&
            windowStart !== null &&
            !findOpen &&
            !pendingRestore.current
          ) {
            setWindowStart(null)
          }
          if (activeId) {
            const conversationId = activeId
            const top = element.scrollTop
            const remembered = scrollMemory.current.get(conversationId)
            // 先记住 top：即使 150ms 防抖还没落盘，切走时也能把位置写回去。
            scrollMemory.current.set(conversationId, {
              top,
              key: remembered?.key ?? null,
              offset: remembered?.offset ?? null
            })
            if (scrollSave.current) clearTimeout(scrollSave.current)
            // 锚点要等滚动停下来再量，避免滚轮期间每帧读取布局。
            scrollSave.current = setTimeout(() => {
              // 切换会话后旧定时器可能才触发；此时滚动位置属于新会话，不能覆盖旧记录。
              if (activeConversation.current !== conversationId) return
              const anchor = captureChunkAnchor(element)
              const record = {
                top,
                key: anchor?.key ?? null,
                offset: anchor?.offset ?? null
              }
              scrollMemory.current.set(conversationId, record)
              writeSavedTranscriptScroll(localStorage, conversationId, record)
            }, 150)
          }
        }}
        onTouchMove={() => {
          const element = scroll.current
          if (!element) return
          const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80
          stickToBottom.current = nearBottom
          if (!nearBottom && windowStart === null && effectiveStart > 0) setWindowStart(effectiveStart)
        }}
      >
        <div className="column" ref={column}>
          {effectiveStart > 0 ? (
            // 已挂载窗口之前还有本地轮次：补挂一页，视口锚点由 expandOlder 保持。
            <div className="thread-window-more" ref={windowGuard}>
              <button type="button" className="load-earlier" onClick={expandOlder}>
                加载更早的 {Math.min(effectiveStart, TRANSCRIPT_WINDOW_OVERSCAN)} 轮
              </button>
            </div>
          ) : hasEarlier ? (
            <button type="button" className="load-earlier" onClick={loadOlderFromCore}>
              加载更早的消息
            </button>
          ) : null}
          {opening && items.length > 0 ? <div className="chat-opening-bar" aria-hidden="true" /> : null}
          {opening && items.length === 0 ? (
            <div className="chat-opening" aria-busy="true" aria-label="正在打开会话">
              {[0, 1].map((turn) => (
                <div className="chat-opening-turn" key={turn}>
                  <span className="chat-opening-meta skeleton-shimmer" />
                  <span className="chat-opening-line skeleton-shimmer" />
                  <span className="chat-opening-line skeleton-shimmer" />
                  <span className="chat-opening-line is-short skeleton-shimmer" />
                </div>
              ))}
            </div>
          ) : null}
          {selectError ? (
            <div className="chat-open-error" role="alert">
              <span>打开会话失败：{selectError}</span>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  // 连接已经断开时 select 会直接返回；先重连，否则“重试”看起来没反应。
                  if (rpc) void select(activeId ?? '')
                  else void useCore.getState().connect()
                }}
              >
                重试
              </button>
            </div>
          ) : null}
          {status === 'error' ? <div className="empty-thread">core 连接失败：请检查后端是否启动</div> : null}
          {status === 'connected' &&
          !opening &&
          !selectError &&
          !items.some((item) => item.kind !== 'state') &&
          !conversation?.lastTurn &&
          !sending ? (
            <div className="thread-empty">
              <div className="thread-empty-head">
                <div className="thread-empty-mark" data-agent={conversation?.agent ?? 'claude'}>
                  <AgentMark agent={conversation?.agent} size={22} />
                </div>
                <div className="thread-empty-agent">
                  当前由 <strong>{agentDescriptor(conversation?.agent ?? 'claude').label}</strong> 接手
                </div>
              </div>
              <div className="thread-empty-context">{projectName}</div>
              <h2>开始这一轮</h2>
              <p>描述目标，或从下面的起步指令改一改。Agent 会在项目里读代码、跑命令，并在浏览器里验证。</p>
              <div className="thread-empty-actions">
                {[
                  '先读取这个项目的结构，用三句话说明它是什么、怎么运行。',
                  '启动项目，打开本地页面，确认首页能正常加载并截图。',
                  '运行项目的测试和类型检查；有失败就定位并修复。'
                ].map((prompt, index) => (
                  <button
                    key={prompt}
                    type="button"
                    // 前两条并排作为主起步卡，其余收成窄带，避免等宽卡片把空态拉成一列。
                    className={`thread-empty-prompt${index === 2 ? ' is-strip' : ''}`}
                    onClick={() => setText(prompt)}
                  >
                    <span>{prompt}</span>
                    <Icon name="chevron" size={11} />
                  </button>
                ))}
                <button
                  type="button"
                  className="thread-empty-prompt is-strip bug-loop-seed"
                  onClick={() => {
                    setText(BUG_LOOP_PROMPT)
                    requestAnimationFrame(() => textareaRef.current?.focus())
                  }}
                >
                  <div className="bug-loop-seed-main">
                    <strong>复现并验证 Bug</strong>
                    <small>定位当前 worktree 的服务与端口，浏览器复现、截图，修复后回到同一页复测并跑检查。</small>
                  </div>
                  <Icon name="chevron" size={11} />
                </button>
              </div>
            </div>
          ) : null}
          {mountedChunks.map((chunk) => (
            <TranscriptChunkView
              key={chunk.key}
              chunk={chunk}
              agent={conversation?.agent}
              // 只有最新的这一轮可能还在跑；更早的阶段即使没收尾，也不该跟着新回合计时。
              turnLive={turnLive && chunk === chunks.at(-1)}
              reveal={revealedIds}
              onReply={addQuote}
              onOpenRequest={openRequest}
              turnEvidence={turnEvidence}
              onStopTurn={stopOnEscape}
              onStopSubagent={stopSubagent}
            />
          ))}
          {pendingSend &&
          pendingSend.conversationId === activeId &&
          !items.some((item) => item.kind === 'user' && (item.id === `u:${pendingSend.ref}` || item.text === pendingSend.text)) ? (
            <div className="msg-user-wrap" data-pending="true" aria-live="polite">
              <div className="msg-user">
                <div className="msg-user-text">{pendingSend.text}</div>
              </div>
            </div>
          ) : null}
          {waitingForFirstReply ? (
            <div className="assistant-block pending-reply" aria-live="polite" aria-busy="true">
              <div className="assistant-head">
                <span className="agent-avatar tiny" data-agent={conversation?.agent ?? 'claude'} aria-hidden="true">
                  <AgentMark agent={conversation?.agent} size={10} />
                </span>
                <span>{agentDescriptor(conversation?.agent ?? 'claude').label}</span>
              </div>
              <div className="pending-reply-body">
                <span className="pending-reply-text">
                  {conversation?.starting ? '正在启动 Agent…' : '正在思考…'}
                </span>
                <span className="pending-reply-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
              <div className="pending-reply-skeleton" aria-hidden="true">
                <span />
                <span />
              </div>
            </div>
          ) : null}
          {activeId && conversation && !(conversation.taskId && conversation.lastTurn && turnEvidence.has(conversation.lastTurn.id)) ? (
            <ConversationChanges items={items} projectPath={conversation.workspacePath ?? ''} />
          ) : null}
          {rpc && activeId ? (
            <RealDelegation rpc={rpc} conversationId={activeId} parentAgent={conversation?.agent ?? 'claude'} />
          ) : null}
          {conversation?.lastTurn?.state === 'failed' && !busy ? (
            <div className="turn-recover">
              <span>{freshSessionNeeded ? '这段历史与当前模型不兼容，重试不会成功。' : '这一轮失败了。可以保留原消息重试。'}</span>
              {freshSessionNeeded ? (
                <button type="button" className="btn small primary" onClick={() => void continueInNewSession()}>
                  在新会话继续
                </button>
              ) : null}
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  const turn = conversation.lastTurn
                  if (!turn || !activeId) return
                  // core 以带重试动作的 notice 为准；找不到时才回退到 turn 自身。
                  const notice = retryNoticeIn(items, turn.stageId)
                  void retryTurn(activeId, turn.stageId, notice?.id ?? turn.id).catch((error: unknown) =>
                    notify(`重试失败：${error instanceof Error ? error.message : String(error)}`)
                  )
                }}
              >
                重试这一轮
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {awayFromBottom ? (
        <button type="button" className="back-to-latest" onClick={toBottom}>
          <Icon name="down" size={12} />
          回到最新
        </button>
      ) : null}

      {queued.length || queuePaused ? (
        <div
          className={`queued-bar${queuePaused ? ' is-paused' : ''}`}
          data-paused={queuePaused ? 'true' : undefined}
          aria-label={queuePaused ? '队列已暂停' : '等待发送的消息'}
        >
          <div className="queued-head-row">
            <button type="button" className="queued-head" aria-expanded={queueOpen} onClick={() => setQueueOpen((open) => !open)}>
              <span className="queued-title">{queuePaused ? '已暂停' : '已排队'}</span>
              <span className="queued-count">{queued.length}</span>
              {queuePaused ? <span className="queued-pause-mark">暂停中</span> : null}
              <Icon name="chevron" size={10} className="queued-chevron" />
            </button>
            <span className="queued-head-actions">
              <button
                type="button"
                className="queued-header-action"
                disabled={!rpc || !activeId || queueControls[queuePaused ? 'resume' : 'pause'].disabled}
                title={
                  queuePaused
                    ? queueControls.resume.reason ?? queuePauseReason ?? '继续处理队列，按顺序发出等待的消息'
                    : queueControls.pause.reason ?? '暂停队列：新消息会留在队列里，直到继续'
                }
                onClick={() => void toggleQueuePause()}
              >
                {queuePaused ? '继续' : '暂停'}
              </button>
              <button
                type="button"
                className="queued-header-action"
                disabled={!rpc || !activeId || queueControls.clear.disabled}
                title={queueControls.clear.reason ?? '清空所有排队消息'}
                onClick={() => void clearQueueNow()}
              >
                清空
              </button>
              <button
                type="button"
                className="queued-header-action"
                disabled={!rpc || !activeId || queueBusy || !queued.length || (running && !steerable)}
                title={
                  !queued.length
                    ? '没有排队消息'
                    : running && !steerable
                      ? '当前 Agent 不支持把消息插入运行中的回合'
                      : '把最早一条消息插入当前回合，空闲时立即发送'
                }
                onClick={() => void insertEarliestQueued()}
              >
                插入最早一条
              </button>
              <button
                type="button"
                className="queued-header-action"
                disabled={!rpc || !activeId || queueBusy || interruptSendReason !== null}
                title={interruptSendReason ?? '中断当前回合，再把最早一条排队消息立即送出'}
                onClick={() => void interruptAndSendHead()}
              >
                {queueInterrupting ? '中断中…' : '中断并发送'}
              </button>
              <button
                type="button"
                className="queued-header-action"
                disabled={!rpc || !activeId || queueBusy || !queued.length}
                title={queued.length ? '立即发送全部排队消息' : '没有排队消息'}
                onClick={() => void sendAllQueued()}
              >
                全部发送
              </button>
            </span>
          </div>
          {queuePaused && queuePauseReason ? <div className="queued-pause-note">{queuePauseReason}</div> : null}
          {queueOpen ? queued.map((message, index) => {
            // 队列可能保存了入队时的模型/权限；和会话当前值不同时明确标出来。
            const optionDiff = Boolean(
              message.options &&
              ((message.options.model && message.options.model !== conversation?.chatOptions?.model) ||
                (message.options.effort && message.options.effort !== conversation?.chatOptions?.effort) ||
                (message.options.permissionMode &&
                  message.options.permissionMode !== conversation?.chatOptions?.permissionMode))
            )
            return (
            <div className={`queued-row${optionDiff ? ' is-different' : ''}`} key={message.ref}>
              <span className="queued-grip" aria-hidden="true"><Icon name="dots" size={11} /></span>
              <span className="queued-main">
                <span className="queued-text" title={message.text}>
                  {message.held ? '暂缓 · ' : ''}
                  {message.text || '图片消息'}
                </span>
                {message.images.length || message.options || message.at ? (
                  <span className="queued-meta">
                    {message.images.length ? (
                      <span className="queued-chip">图片 {message.images.length}</span>
                    ) : null}
                    {message.options?.model ? (
                      <span className="queued-chip mono" title="入队时使用的模型">
                        {models.find((model) => model.id === message.options?.model)?.label ??
                          message.options.model}
                        {message.options.effort ? ` · ${message.options.effort}` : ''}
                      </span>
                    ) : null}
                    {message.options?.permissionMode ? (
                      <span className="queued-chip" title="入队时使用的权限模式">
                        {modeLabel(agentKind, message.options.permissionMode)}
                      </span>
                    ) : null}
                    {message.at ? (
                      <span className="queued-chip mono" title="入队时间">
                        {queueTime(message.at)}
                      </span>
                    ) : null}
                    {optionDiff ? (
                      <span className="queued-chip is-diff" title="与当前会话的模型或权限不同">
                        与当前不同
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </span>
              <span className="queued-actions">
                <button
                  type="button"
                  className="icon-btn tiny"
                  aria-label="上移这条排队消息"
                  title={queueOrderReason ?? (index === 0 ? '已经在最前' : '上移一位')}
                  disabled={!rpc || !activeId || queueBusy || queueOrderReason !== null || index === 0}
                  onClick={() => void moveQueued(message.ref, 'up')}
                >
                  <Icon name="send" size={10} />
                </button>
                <button
                  type="button"
                  className="icon-btn tiny"
                  aria-label="下移这条排队消息"
                  title={queueOrderReason ?? (index === queued.length - 1 ? '已经在最后' : '下移一位')}
                  disabled={!rpc || !activeId || queueBusy || queueOrderReason !== null || index === queued.length - 1}
                  onClick={() => void moveQueued(message.ref, 'down')}
                >
                  <Icon name="down" size={10} />
                </button>
                {message.held ? (
                  <button
                    type="button"
                    className="icon-btn tiny"
                    aria-label="放行这条暂缓的排队消息"
                    title="放行：本轮结束后按顺序发送"
                    disabled={!rpc || !activeId || queueBusy}
                    onClick={() => void releaseQueued(message.ref)}
                  >
                    <Icon name="play" size={10} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn tiny"
                  aria-label="取回这条排队消息编辑"
                  title="编辑"
                  disabled={!rpc || !activeId || queueEditBusy.current}
                  onClick={() => void editQueued(message)}
                >
                  <Icon name="pencil" size={11} />
                </button>
                <button
                  type="button"
                  className="icon-btn tiny"
                  aria-label="取消这条排队消息"
                  title="删除"
                  disabled={!rpc || !activeId || queueBusy}
                  onClick={() => {
                    if (rpc && activeId) void rpc.call('conversations.cancelQueued', { id: activeId, ref: message.ref })
                  }}
                >
                  ×
                </button>
                <button
                  type="button"
                  className="queued-send-now"
                  title={running && !steerable ? '当前 Agent 不支持把消息插入运行中的回合' : '不等本轮结束，立即发送'}
                  disabled={!rpc || !activeId || queueBusy || (running && !steerable)}
                  onClick={() => void sendQueueNow(message.ref)}
                >
                  <Icon name="send" size={10} />
                  立即发送
                </button>
              </span>
            </div>
            )
          }) : null}
        </div>
      ) : null}

      {environment && environment.status !== 'stopped' ? (
      <div className={`env-bar ${environment.status}`}>
        <span
          className={`state-dot ${
            environment?.status === 'running'
              ? 'ok'
              : environment?.status === 'starting'
                ? 'run'
                : environment?.status === 'failed'
                  ? 'bad'
                  : ''
          }`}
          aria-hidden="true"
        />
        <span className="env-label">
          {environment?.status === 'running'
            ? (environment.url ?? `端口 ${environment.port ?? ''}`)
            : environment?.status === 'starting'
              ? '项目启动中…'
              : environment?.status === 'failed'
                ? `启动失败：${environment.lastError ?? '查看日志'}`
                : '项目未运行'}
        </span>
        {environment?.status === 'running' ? (
          <>
            <button type="button" className="tool-btn" onClick={() => void openEnvironment()}>
              打开
            </button>
            <button
              type="button"
              className="tool-btn"
              title={environment.external ? '只关闭这里的记录，不会停止 IIS 等外部服务' : undefined}
              onClick={() => void stopEnvironment()}
            >
              {environment.external ? '关闭' : '停止'}
            </button>
          </>
        ) : environment?.status === 'starting' ? null : (
          <>
            <button type="button" className="tool-btn" onClick={() => setEditingConfig(true)}>
              编辑配置
            </button>
            {suggestion ? (
              <button type="button" className="tool-btn" onClick={() => void configureAndStart()}>
                配置并启动
              </button>
            ) : trustHash ? (
              <button type="button" className="tool-btn" onClick={() => void trustAndStart()}>
                信任并启动
              </button>
            ) : (
              <button type="button" className="tool-btn" onClick={() => void startEnvironment()}>
                启动项目
              </button>
            )}
          </>
        )}
      </div>
      ) : null}

      {editingConfig && conversation && rpc ? (
        <RunConfigEditor
          rpc={rpc}
          conversationId={conversation.id}
          workspacePath={conversation.workspacePath}
          onClose={() => setEditingConfig(false)}
          onStarted={configStarted}
          notify={notify}
        />
      ) : null}

      <div className="composer-wrap">
        {workspaceError && rpc && conversation ? (
          <WorkspaceRecovery
            rpc={rpc}
            conversation={conversation}
            message={workspaceError}
            lastUserText={lastUserText}
            lastUserReferences={lastUserReferences}
            model={modelValue}
            effort={conversation.chatOptions?.effort ?? ''}
            permissionMode={conversationPermission}
            notify={notify}
            onResolved={() => {
              setSendError(null)
              setDismissedWorkspaceError(workspaceError)
            }}
            onDismiss={() => setDismissedWorkspaceError(workspaceError)}
          />
        ) : null}
        {pendingRequests.length > 0 && conversation ? (
          <RequestDock
            conversationId={conversation.id}
            items={pendingRequests}
            agent={conversation.agent}
            rpc={rpc}
            modes={permissionOptions.map((option) => option.value)}
            activeKey={activeRequestKey}
            onActiveKey={setActiveRequestKey}
            onStop={() => void stopOnEscape()}
            notify={notify}
            enabled={!findOpen && !agentHandoff && !editingConfig}
          />
        ) : null}
        {/* 等待回答时输入框仍然可用：审批可以直接用一条消息拒绝并改变方向，草稿也不会丢。 */}
        <div
          className={`composer${dragging ? ' dragging' : ''}`}
          data-awaiting={pendingRequests.length > 0 || undefined}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            // 即使正在发送也要拦下默认行为，避免把文件拖进窗口后发生页面跳转。
            event.preventDefault()
            if (attachmentsLocked) return
            event.dataTransfer.dropEffect = 'copy'
            setDragging(true)
          }}
          onDragLeave={(event) => {
            // 移到子元素上也会触发 dragleave；仍在 composer 内时保持高亮。
            const next = event.relatedTarget
            if (next instanceof Node && event.currentTarget.contains(next)) return
            setDragging(false)
          }}
          onDrop={(event) => {
            setDragging(false)
            if (!event.dataTransfer) return
            event.preventDefault()
            if (attachmentsLocked) return
            const items = [...event.dataTransfer.items] as Array<
              DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
            >
            const hasDirectory = items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)
            if (hasDirectory) {
              // 文件夹拖入时浏览器只在 entry 里给出内容；展开成文件后走同一套上传。
              void filesFromDrop(event.dataTransfer).then((dropped) => {
                const pictures = dropped.filter((file) => file.type.startsWith('image/'))
                const others = dropped.filter((file) => !file.type.startsWith('image/'))
                if (pictures.length) addFiles(pictures)
                if (others.length) attachFiles(others)
              })
              return
            }
            pasteFiles(event.dataTransfer)
          }}
        >
          {replyQuotes.length ? (
            <div role="group" aria-label="正在回复的消息">
              {replyQuotes.map((quote, index) => (
                <div className="composer-reply" key={`${quote.author}:${index}:${quote.text.slice(0, 20)}`}>
                  <span className="composer-reply-icon" aria-hidden="true">↩</span>
                  <span className="composer-reply-body">
                    <span className="composer-reply-author">{quote.author}</span>
                    <span className="composer-reply-text" title={quote.text}>
                      {quote.text.replace(/\s+/g, ' ').trim()}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="composer-reply-remove"
                    aria-label={`取消引用 ${quote.author}`}
                    title="取消这条引用"
                    onClick={() => removeQuote(index)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <ComposerFiles
            files={fileUploads.files}
            disabled={attachmentsLocked}
            onRemove={fileUploads.remove}
            onRetry={fileUploads.retry}
          />
          <ComposerImages
            images={images}
            disabled={attachmentsLocked}
            onRemove={removeImage}
            onRetry={retryImage}
          />
          <div className="composer-input">
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              onChange={(event) => changeText(event.target.value, event.target.selectionStart)}
              onSelect={(event) => {
                syncTriggerFromCaret()
                writeDraftCaret(activeId, event.currentTarget.selectionStart)
              }}
              onCompositionStart={() => {
                composing.current = true
              }}
              onCompositionEnd={(event) => {
                composing.current = false
                triggerDismissed.current = false
                syncTrigger(event.currentTarget.value, event.currentTarget.selectionStart, true)
              }}
              onKeyDown={(event) => {
                // An IME uses Enter to pick a candidate; sending here would cut a Chinese word in half.
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (trigger) {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    dismissTrigger()
                    return
                  }
                  if (event.key === 'ArrowDown' && menuCount > 0) {
                    event.preventDefault()
                    setActiveIndex((index) => (index + 1) % menuCount)
                    return
                  }
                  if (event.key === 'ArrowUp' && menuCount > 0) {
                    event.preventDefault()
                    setActiveIndex((index) => (index - 1 + menuCount) % menuCount)
                    return
                  }
                  if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                    // 菜单打开时 Enter 只用于插入，绝不发送半条命令。
                    event.preventDefault()
                    if (trigger.kind === 'command' && activeCommand) chooseCommand(activeCommand)
                    else if (trigger.kind === 'file' && activeMention) insertMentionTarget(activeMention.target)
                    else dismissTrigger()
                    return
                  }
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    dismissTrigger()
                    return
                  }
                  // 退格交给浏览器；触发符被删掉后 onChange 会自然关闭菜单。
                }
                // 空输入框里的建议：Tab/→ 接受，Esc 收起；建议只在没有候选菜单时出现。
                if (promptSuggestion && matchesKeybindingAction('accept-suggestion', event)) {
                  event.preventDefault()
                  acceptPromptSuggestion()
                  return
                }
                if (promptSuggestion && event.key === 'Escape') {
                  event.preventDefault()
                  setDismissedPromptSuggestion(promptSuggestion)
                  return
                }
                // 三个发送动作都从注册表匹配；触发菜单打开时上面的分支已经消费了 Enter。
                // Cmd/Ctrl+Shift+Enter 把队首插进当前回合；没有可插的回合或 Agent 不支持时说明原因。
                if (matchesKeybindingAction('steer-queued', event)) {
                  event.preventDefault()
                  void steerQueuedHead()
                  return
                }
                const alternate = matchesKeybindingAction('send-alternate', event)
                if (alternate || matchesKeybindingAction('send-message', event)) {
                  event.preventDefault()
                  // Plain Enter follows the chosen follow-up; the alternate chord does the other
                  // thing, matching Orca's queue/steer pair. An agent that takes no steer uses that
                  // chord to stop and send instead.
                  take(
                    alternate
                      ? alternateSendMode({
                          steerable,
                          interruptSendable,
                          followUp: followUpBehavior
                        })
                      : undefined
                  )
                }
              }}
              onPaste={(event) => {
                if (attachmentsLocked) return
                if (pasteFiles(event.clipboardData)) {
                  event.preventDefault()
                  return
                }
                const pasted = event.clipboardData.getData('text/plain')
                if (pasted.length > PASTE_AS_FILE_CHARS) {
                  event.preventDefault()
                  void savePastedText(pasted)
                }
              }}
              placeholder={
                pendingQuestion
                  ? '先在上方回答问题；也可以继续写这条草稿'
                  : pendingApprovals.length > 0
                    ? '输入消息：发送会拒绝上方请求并改变方向'
                    : promptSuggestion ?? '描述改动，/ 命令、@ 文件，Enter 发送'
              }
              aria-label="继续这个聊天"
              aria-autocomplete={trigger ? 'list' : 'none'}
            />
            {sendError ? (
              <div className="composer-error" role="alert">
                <span className="composer-error-text" title={sendError}>
                  {sendError}
                </span>
                {sendUncertain ? (
                  <>
                    <button
                      type="button"
                      className="composer-error-retry"
                      onClick={() => void checkPendingSend()}
                    >
                      检查状态
                    </button>
                    <button
                      type="button"
                      className="composer-error-retry"
                      title="只在确认需要再次执行时使用；可能产生重复消息"
                      disabled={!hasOutgoing}
                      onClick={() => take(undefined, { fresh: true })}
                    >
                      作为新消息
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="composer-error-retry"
                    disabled={!hasOutgoing}
                    onClick={() => take()}
                  >
                    重试
                  </button>
                )}
                <button
                  type="button"
                  className="composer-error-close"
                  aria-label="关闭错误提示"
                  onClick={() => setSendError(null)}
                >
                  ×
                </button>
              </div>
            ) : null}
          </div>
          {trigger ? (
            <div
              className="composer-menu"
              role="listbox"
              aria-label={trigger.kind === 'file' ? '选择文件' : '选择命令'}
            >
              <div className="composer-menu-head">
                <span>{trigger.kind === 'file' ? '提及文件、会话或 Agent' : '斜杠命令'}</span>
                <span className="composer-menu-count">
                  {trigger.kind === 'file'
                    ? fileLoading
                      ? '搜索中…'
                      : `${mentionOptions.length} 项`
                    : commandsLoading
                      ? '读取中…'
                      : `${menuCommands.length} 项`}
                </span>
              </div>
              <div className="composer-menu-list" ref={menuList}>
                {trigger.kind === 'file' ? (
                  fileLoading && !mentionOptions.length ? (
                    <div className="composer-menu-state">
                      <span className="step-spinner" aria-hidden="true" />
                      正在搜索项目文件…
                    </div>
                  ) : mentionOptions.length ? (
                    mentionOptions.map((option, index) => (
                      <button
                        key={option.key}
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        className={`composer-menu-item${index === activeIndex ? ' is-active' : ''}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => insertMentionTarget(option.target)}
                        title={option.detail}
                      >
                        <Icon name={option.group === '文件夹' || option.group === '项目' ? 'folder' : 'file'} size={12} />
                        <span className="composer-menu-main">
                          <span className="composer-menu-name">
                            <span className="composer-menu-label">
                              <HighlightMatch text={option.label} query={trigger.query} />
                            </span>
                            <span className="composer-menu-arg">{option.group}</span>
                          </span>
                          {option.detail ? <span className="composer-menu-desc">{option.detail}</span> : null}
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="composer-menu-state">
                      没有匹配的提及{trigger.query.trim() ? `：${trigger.query.trim()}` : ''}
                    </div>
                  )
                ) : commandsLoading && !commands.length ? (
                  <div className="composer-menu-state">
                    <span className="step-spinner" aria-hidden="true" />
                    正在读取命令…
                  </div>
                ) : commandGroups.length ? (
                  commandGroups.map((group) => (
                    <div className="composer-menu-group" key={group.title}>
                      <div className="composer-menu-group-title">{group.title}</div>
                      {group.items.map((command) => {
                        const index = menuCommands.indexOf(command)
                        return (
                          <button
                            key={command.name}
                            type="button"
                            role="option"
                            aria-selected={index === activeIndex}
                            className={`composer-menu-item${index === activeIndex ? ' is-active' : ''}`}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setActiveIndex(index)}
                            onClick={() => chooseCommand(command)}
                          >
                            <span className="composer-menu-glyph" aria-hidden="true">
                              {command.kind === 'skill' ? <Icon name="spark" size={11} /> : '/'}
                            </span>
                            <span className="composer-menu-main">
                              <span className="composer-menu-name">
                                <span className="composer-menu-label">
                                  <HighlightMatch text={command.name} query={trigger.query} />
                                </span>
                                {command.argumentHint ? (
                                  <span className="composer-menu-arg">{command.argumentHint}</span>
                                ) : null}
                              </span>
                              {command.description ? (
                                <span className="composer-menu-desc">
                                  <HighlightMatch text={command.description} query={trigger.query} />
                                </span>
                              ) : null}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  ))
                ) : (
                  <div className="composer-menu-state">
                    没有匹配的命令{trigger.query.trim() ? `：${trigger.query.trim()}` : ''}
                  </div>
                )}
              </div>
              <div className="composer-menu-foot">
                {activeCommand?.argumentHint ? (
                  <span className="composer-menu-hint">参数：{activeCommand.argumentHint}</span>
                ) : (
                  <span className="composer-menu-hint">↑↓ 选择 · Enter/Tab 插入 · Esc 关闭</span>
                )}
                {trigger.kind === 'command' && activeCommand ? (
                  <span className="composer-menu-focus mono">/{activeCommand.name}</span>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="composer-bar">
            <button
              type="button"
              className="composer-plus"
              title="添加文件或图片"
              aria-label="添加文件或图片"
              disabled={attachmentsLocked}
              onClick={() => plusInput.current?.click()}
            >
              <Icon name="plus" size={15} />
            </button>
            <input
              ref={plusInput}
              type="file"
              hidden
              multiple
              disabled={attachmentsLocked}
              onChange={(event) => {
                const files = [...(event.target.files ?? [])]
                event.target.value = ''
                const images = files.filter((file) => file.type.startsWith('image/'))
                const others = files.filter((file) => !file.type.startsWith('image/'))
                if (images.length) addFiles(images)
                if (others.length) void attachFiles(others)
              }}
            />
            {promptSuggestion ? (
              <button
                type="button"
                className="composer-suggestion"
                title="采用 Agent 建议的下一句"
                onMouseDown={(event) => event.preventDefault()}
                onClick={acceptPromptSuggestion}
              >
                <Icon name="spark" size={12} />
                <span>{suggestionShortcut || 'Tab'} 采用建议</span>
              </button>
            ) : null}
            <span className="grow" />
            <div className="composer-actions">
              <SelectChip
                value={conversation?.agent ?? 'claude'}
                options={agentOptions}
                onChange={(value) => void switchAgent(value)}
                ariaLabel="选择 Agent"
                leading={<AgentMark agent={conversation?.agent ?? 'claude'} size={13} />}
                renderOption={(option) => {
                  const kind = AGENT_KINDS.find((each) => each === option.value) ?? 'claude'
                  return (
                    <span className="agent-option">
                      <AgentMark agent={kind} size={14} />
                      <strong>{option.label}</strong>
                    </span>
                  )
                }}
              />
              <SelectChip
                value={modelValue}
                options={modelOptions}
                onChange={(value) => {
                  if (value && value !== conversation?.chatOptions?.model) void setOption('model', value)
                }}
                ariaLabel="选择模型"
                icon="spark"
                effort={conversation?.chatOptions?.effort ?? null}
                onEffort={(value) => {
                  if (value !== conversation?.chatOptions?.effort) void setOption('effort', value)
                }}
                disabled={!models.length && !conversation?.chatOptions?.model}
              />
              {providerSwitchable ? (
                <span
                  className="composer-chip-slot"
                  title={providerSwitchReason ?? `当前 Provider：${providerChoice.label}`}
                >
                  <SelectChip
                    value={providerId ?? ''}
                    options={providerChoice.options}
                    onChange={(value) => void switchProvider(value)}
                    ariaLabel={providerSwitchReason ? `选择 Provider（${providerSwitchReason}）` : '选择 Provider'}
                    disabled={providerSwitchReason !== null}
                  />
                </span>
              ) : null}
              {accountSwitchable ? (
                <span
                  className="composer-chip-slot"
                  title={
                    accountSwitchReason ??
                    (accountChoice.selected
                      ? `当前账号：${accountChoice.label}`
                      : accountChoice.options[0]?.description ?? '跟随 Agent 当前账号')
                  }
                >
                  <SelectChip
                    value={accountChoice.selected ?? ''}
                    options={accountChoice.options}
                    onChange={(value) => void switchAccount(value)}
                    ariaLabel={accountSwitchReason ? `选择账号（${accountSwitchReason}）` : '选择 Agent 账号'}
                    disabled={accountSwitchReason !== null}
                  />
                </span>
              ) : null}
              {(() => {
                // Keep the footer's shape from the first keystroke: a warmed empty chat has no
                // reading yet, so the same ring shows 0% instead of disappearing.
                const known = Boolean(contextUse && contextPercent !== null && contextWindow)
                const percent = contextPercent ?? 0
                const used = contextUse?.used ?? 0
                const windowTokens = contextWindow ?? 0
                return (
                  <span
                    className={`composer-context${known && percent >= 0.9 ? ' is-high' : known && percent >= 0.75 ? ' is-warn' : ''}`}
                    title={
                      known
                        ? `上下文已用 ${compactTokens(used)} / ${compactTokens(windowTokens)} tokens`
                        : '上下文用量会在第一条消息后显示'
                    }
                  >
                    <svg className="composer-context-ring" viewBox="0 0 16 16" aria-hidden="true">
                      <circle className="composer-context-track" cx="8" cy="8" r="6" />
                      <circle
                        className="composer-context-fill"
                        cx="8"
                        cy="8"
                        r="6"
                        strokeDasharray={`${percent * 37.7} 37.7`}
                      />
                    </svg>
                    <span className="composer-context-value mono">{Math.round(percent * 100)}%</span>
                  </span>
                )
              })()}
              <div className="send-anchor">
                {hasOutgoing ? (
                  <div className="send-options" role="group" aria-label="发送方式">
                    {attachmentsFailed ? (
                      <span className="send-options-note">有附件上传失败，请重试或移除</span>
                    ) : attachmentsUploading ? (
                      <span className="send-options-note">附件正在上传，完成后可发送</span>
                    ) : null}
                    {pendingApprovals.length > 0 ? (
                      <span className="send-options-note">发送到当前会话会先拒绝上方请求</span>
                    ) : null}
                    {turnRunning ? (
                      <>
                        <button
                          type="button"
                          title={pendingQuestion ? '先在上方回答问题' : undefined}
                          onClick={() => take('queue')}
                          disabled={!hasOutgoing || Boolean(pendingQuestion) || attachmentsFailed || attachmentsUploading}
                        >
                          <span>排队发送</span>
                          <kbd>{steerable && followUpBehavior === 'steer' ? alternateSendShortcut || '未绑定' : sendShortcut || '未绑定'}</kbd>
                        </button>
                        {steerable ? (
                          <button
                            type="button"
                            title={pendingQuestion ? '先在上方回答问题' : undefined}
                            onClick={() => take('steer')}
                            disabled={!hasOutgoing || Boolean(pendingQuestion) || attachmentsFailed || attachmentsUploading}
                          >
                            <span>插入当前轮</span>
                            <kbd>{followUpBehavior === 'steer' ? sendShortcut || '未绑定' : alternateSendShortcut || '未绑定'}</kbd>
                          </button>
                        ) : null}
                        {interruptSendable ? (
                          <button
                            type="button"
                            title={pendingQuestion ? '先在上方回答问题' : '停止当前回合，再把这条消息作为下一轮发出'}
                            onClick={() => take('interrupt')}
                            disabled={!hasOutgoing || Boolean(pendingQuestion) || attachmentsFailed || attachmentsUploading}
                          >
                            <span>中断并发送</span>
                            <kbd>{alternateSendShortcut || '未绑定'}</kbd>
                          </button>
                        ) : null}
                        {steerable ? (
                          <button
                            type="button"
                            className="composer-send-preference"
                            onClick={() => {
                              const next = followUpBehavior === 'steer' ? 'queue' : 'steer'
                              setFollowUpBehavior(next)
                              writeFollowUpBehavior(next)
                            }}
                          >
                            默认：{followUpBehavior === 'steer' ? '插入当前轮' : '排队'} · 点击切换
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <button type="button" onClick={() => take()} disabled={!hasOutgoing || Boolean(pendingQuestion) || attachmentsFailed || attachmentsUploading}>
                        <span>发送</span>
                        <kbd>{sendShortcut || '未绑定'}</kbd>
                      </button>
                    )}
                    {reusable || scheduleEnabled ? <span className="send-separator" role="separator" /> : null}
                    {reusable ? (
                      <button
                        type="button"
                        onClick={() => void sendNew()}
                        disabled={sending || pastingText || Boolean(pendingQuestion) || attachmentsFailed || attachmentsUploading}
                        title={pendingQuestion ? '先在上方回答问题' : '沿用当前 Agent、项目和模型，在新会话里发送'}
                      >
                        <span>发送到新会话</span>
                      </button>
                    ) : null}
                    {scheduleEnabled ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          // 打开独立面板后让出发送菜单的焦点，避免 hover/focus 菜单留在面板后面。
                          event.currentTarget.blur()
                          setScheduleOpen(true)
                        }}
                        disabled={sending || pastingText || scheduleBlocked !== null || attachmentsFailed || attachmentsUploading}
                        title={scheduleBlocked ?? '配额恢复后或指定时间发送'}
                      >
                        <span>定时发送…</span>
                        <Icon name="clock" size={12} />
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {turnRunning && !hasOutgoing ? (
                  <button type="button" className="send stop" aria-label="停止" title="停止这一轮" onClick={() => void stopOnEscape()}>
                    <Icon name="stop" size={12} />
                  </button>
                ) : (
                  <button
                    type="button"
                    // Orca: while working, a draft turns Stop into Send; Enter queues it after the turn.
                    // 文字发送被乐观接收后，按钮立刻回到可用状态，不再被“发送中”锁住。
                    className={`send ${sendInProgress ? 'is-sending' : hasOutgoing ? 'is-ready' : 'is-empty'}`}
                    aria-label={
                      sendInProgress
                        ? '正在发送'
                        : attachmentsFailed
                          ? '有附件上传失败'
                          : attachmentsUploading
                            ? '附件正在上传'
                            : pendingQuestion
                              ? '先回答上方问题'
                              : pendingApprovals.length > 0
                                ? '拒绝上方请求并发送'
                                : turnRunning && steerable && followUpBehavior === 'steer'
                                  ? '插入当前轮'
                                  : turnRunning
                                    ? '排队发送'
                                    : '发送'
                    }
                    title={
                      attachmentsFailed
                        ? '有附件上传失败，请重试或移除'
                        : attachmentsUploading
                          ? '附件正在上传，完成后可发送'
                          : pendingQuestion
                            ? '先在上方回答 Agent 的问题，或取消这个请求'
                            : pendingApprovals.length > 0
                              ? '发送会拒绝上方请求并改变方向'
                              : turnRunning && steerable
                                ? followUpBehavior === 'steer'
                                  ? `${sendShortcut || '未绑定'} 插入当前轮；${alternateSendShortcut || '未绑定'} 排队`
                                  : `${sendShortcut || '未绑定'} 排队；${alternateSendShortcut || '未绑定'} 插入当前轮`
                                : turnRunning && interruptSendable
                                  ? `${sendShortcut || '未绑定'} 排队发送；${alternateSendShortcut || '未绑定'} 中断并发送`
                                  : turnRunning
                                    ? '发送后排队，当前一轮结束后再发出'
                                    : '发送'
                    }
                    onClick={() => take()}
                    disabled={!hasOutgoing || Boolean(pendingQuestion) || attachmentsFailed || attachmentsUploading}
                  >
                    {sendInProgress ? (
                      <span className="step-spinner send-spinner" aria-hidden="true" />
                    ) : (
                      <Icon name="send" size={14} />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
          <ScheduleSendPopover
            open={scheduleOpen}
            disabledReason={scheduleBlocked}
            onClose={() => setScheduleOpen(false)}
            onSchedule={scheduleSend}
          />
        </div>
      </div>
      {activeId ? (
        <MessageRail
          key={activeId}
          conversationId={activeId}
          items={items}
          scrollRef={scroll}
          onReveal={revealChatItem}
        />
      ) : null}

      {agentHandoff ? (
        <div
          className="agent-handoff-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAgentHandoff(null)
          }}
        >
          <div className="agent-handoff" role="dialog" aria-modal="true" aria-labelledby="agent-handoff-title">
            <div className="agent-handoff-head">
              <AgentMark agent={agentHandoff} size={18} />
              <div>
                <h2 id="agent-handoff-title">交给 {agentDescriptor(agentHandoff).label}</h2>
                <p>聊天记录会保留，新 Agent 从当前上下文继续。</p>
              </div>
            </div>
            <label className="agent-handoff-note">
              交接说明（可选）
              <textarea
                autoFocus
                rows={3}
                value={handoffNote}
                onChange={(event) => setHandoffNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setAgentHandoff(null)
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault()
                    void performAgentSwitch(agentHandoff, handoffNote.trim())
                  }
                }}
                placeholder="例如：重点看刚才失败的检查，不要重做已通过的步骤"
              />
            </label>
            <div className="agent-handoff-actions">
              <button type="button" className="btn ghost" onClick={() => setAgentHandoff(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void performAgentSwitch(agentHandoff, handoffNote.trim())}
              >
                交给 {agentDescriptor(agentHandoff).label}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
