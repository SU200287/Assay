import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AGENT_KINDS, agentDescriptor, CHAT_PERMISSION_MODES, isBrowserTool, isPreviewImage, isPreviewPage, isPreviewTool, previewRequest, providerEndpoint, type AppEnvironment, type ChatDiff, type ChatItem, type ChatModel, type ChatCommand, type ModelProvider, type ProjectFileMatch } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import { AgentMark } from '../ui/AgentMark'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Markdown } from '../ui/Markdown'
import { SelectChip } from '../ui/SelectChip'
import { toolIcon, toolLabel, toolStatusLabel } from '../ui/tool-label'
import { useShell } from '../app/store'
import { RunConfigEditor } from './RunConfigEditor'
import { ComposerImages, IMAGE_ACCEPT, imageFilesOf, uploadImages, useComposerImages } from './ComposerImages'
import { RealDelegation } from './RealDelegation'
import { readDraft, writeDraft } from './composer-draft'
import '../app/provider-picker.css'
import './composer.css'
import './message-actions.css'

/** 输入框里由 / 或 @ 打开的菜单：触发符位置和到光标为止的过滤词。 */
type ComposerTrigger = {
  kind: 'file' | 'command'
  /** 触发符在草稿中的下标；插入选项时从这里替换整个 token。 */
  start: number
  /** 触发符之后、光标之前的过滤词，不含空白。 */
  query: string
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

function readRecentCommands(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENT_COMMANDS_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((each): each is string => typeof each === 'string').slice(0, RECENT_COMMAND_LIMIT)
  } catch {
    return []
  }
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

// Provider 必须已有密钥，且其接口类型能服务这个 Agent。
function servingProvidersOf(providers: readonly ModelProvider[], agent: string): ModelProvider[] {
  const kind = AGENT_KINDS.find((each) => each === agent)
  if (!kind) return []
  return providers.filter((provider) => provider.hasKey && providerEndpoint(provider, kind) !== null)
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

const decisionLabel: Record<string, string> = {
  allow: '允许一次',
  allowForSession: '本会话允许',
  deny: '拒绝'
}

type ApprovalItem = Extract<ChatItem, { kind: 'approval' }>
type QuestionItem = Extract<ChatItem, { kind: 'question' }>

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
  failedLabel = '复制失败'
}: {
  /** 要写入剪贴板的内容。 */
  text: string
  /** 默认按钮文字。 */
  label: string
  className?: string
  title?: string
  copiedLabel?: string
  failedLabel?: string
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
      {state === 'copied' ? copiedLabel : state === 'failed' ? failedLabel : label}
    </button>
  )
}

/**
 * 一条消息的操作条：复制 Markdown、复制纯文本、重试失败轮、分叉、改写。
 * 只渲染当前消息适用的按钮；隐藏与显示由 message-actions.css 的 hover/focus-within 控制，
 * 触屏设备（没有 hover）上常驻显示。
 */
function MessageActions({
  markdown = '',
  plain = '',
  showMarkdownCopy = false,
  plainLabel = '复制文本',
  showCopy = true,
  onRetry,
  retryLabel = '重试本轮',
  onFork,
  onRewrite
}: {
  markdown?: string
  plain?: string
  showMarkdownCopy?: boolean
  plainLabel?: string
  showCopy?: boolean
  onRetry?: () => void
  retryLabel?: string
  onFork?: () => void
  onRewrite?: () => void
}) {
  return (
    <div className="msg-actions message-action-bar">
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
    </div>
  )
}

function planTitle(detail: string, fallback: string): string {
  const heading = detail
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /^#{1,3}\s+\S/.test(line))
  return heading ? heading.replace(/^#{1,3}\s+/, '') : fallback
}

function planSteps(detail: string): string[] {
  return detail
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(\d+\.|[-*])\s+\S/.test(line))
    .map((line) => line.replace(/^(\d+\.|[-*])\s+/, '').replace(/\*\*/g, ''))
    .slice(0, 6)
}

const planActionLabel: Record<string, string> = {
  allow: '开始执行',
  allowForSession: '本会话允许',
  deny: '继续讨论'
}

function PlanApprovalCard({ item }: { item: ApprovalItem }) {
  const respond = useCore((state) => state.respond)
  const detail = item.detail ?? ''
  if (item.resolution !== null) {
    const denied = item.resolution === 'denied' || item.resolution === 'cancelled'
    return (
      <div className="real-line">
        <span className={`status ${denied ? 'neutral' : 'ok'}`}>
          {denied ? '已退回讨论' : '已批准执行'}
        </span>
        <span className="real-text">{planTitle(detail, item.title)}</span>
      </div>
    )
  }
  const steps = planSteps(detail)
  return (
    <div className="ask-card plan-approval">
      <div className="ask-head">
        <span className="ask-badge">规划模式</span>
        <span className="ask-from mono">等待你确认</span>
      </div>
      <h3 className="plan-approval-title">{planTitle(detail, item.title)}</h3>
      {steps.length ? (
        <ol className="plan-approval-steps">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      {detail ? (
        <details className="plan-detail">
          <summary>完整计划</summary>
          <pre>{detail}</pre>
        </details>
      ) : null}
      <div className="plan-actions">
        {item.decisions.map((decision) => (
          <button
            key={decision}
            type="button"
            className={`btn${decision === 'allow' ? ' primary' : ''}`}
            onClick={() => void respond(item.requestId, decision)}
          >
            {planActionLabel[decision] ?? decisionLabel[decision] ?? decision}
          </button>
        ))}
      </div>
    </div>
  )
}

function ApprovalCard({ item }: { item: ApprovalItem }) {
  const respond = useCore((state) => state.respond)
  if (item.resolution !== null) {
    return (
      <div className="real-line">
        <span className="status neutral">已处理</span>
        <span className="real-text">{item.title}</span>
      </div>
    )
  }
  return (
    <div className="ask-card">
      <div className="ask-head">
        <span className="ask-badge">需要你批准</span>
        <span className="ask-from mono">{item.tool}</span>
      </div>
      <p className="ask-q">{item.title}</p>
      {item.detail ? <div className="real-detail">{item.detail}</div> : null}
      <div className="ask-options">
        {item.decisions.map((decision) => (
          <button
            key={decision}
            type="button"
            className="ask-option"
            onClick={() => void respond(item.requestId, decision)}
          >
            <Icon name={decision === 'deny' ? 'stop' : 'check'} size={12} />
            <span>
              <strong>{decisionLabel[decision] ?? decision}</strong>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

function QuestionCards({ item }: { item: QuestionItem }) {
  const respond = useCore((state) => state.respond)
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [step, setStep] = useState(0)
  const advancing = useRef(false)

  if (item.resolution !== null) {
    return (
      <div className="real-line">
        <span className="status ok">已回答</span>
        <span className="real-text">{item.questions[0]?.question ?? ''}</span>
      </div>
    )
  }

  const answerOf = (question: (typeof item.questions)[number]): string[] => {
    const selected = picked[question.id] ?? []
    const text = typed[question.id]?.trim()
    if (!text) return selected
    // Typed text is an answer of its own; multi-select may combine it with picked options.
    return question.multiSelect ? [...selected, text] : selected.length ? selected : [text]
  }
  const answered = (question: (typeof item.questions)[number]) => answerOf(question).length > 0
  const allAnswered = item.questions.every(answered)

  const submit = () => {
    const answers = Object.fromEntries(
      item.questions.map((question) => {
        const answer = answerOf(question)
        if (typeof question.freeTextField === 'string') {
          return [question.freeTextField, answer]
        }
        return [question.id, answer]
      })
    )
    void respond(item.requestId, 'allow', { answers })
  }

  const question = item.questions[step]
  if (!question) return null
  const selected = picked[question.id] ?? []
  const last = step === item.questions.length - 1
  const needsNext = question.multiSelect || Boolean(typed[question.id]?.trim())
  const chooseOption = (value: string) => {
    setPicked((current) => {
      const had = current[question.id] ?? []
      const next = question.multiSelect
        ? had.includes(value)
          ? had.filter((each) => each !== value)
          : [...had, value]
        : [value]
      return { ...current, [question.id]: next }
    })
    // A picked option replaces typed text on a single-select question.
    if (!question.multiSelect) setTyped((current) => ({ ...current, [question.id]: '' }))
    if (!question.multiSelect && !last && !advancing.current) {
      advancing.current = true
      window.setTimeout(() => {
        advancing.current = false
        setStep((value) => value + 1)
      }, 180)
    }
  }
  return (
    <div className="ask-flow">
      <div
        key={question.id}
        className="ask-card ask-step ask-first"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          const target = event.target instanceof HTMLElement ? event.target : null
          if (target?.tagName === 'BUTTON') return
          const editing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA'
          if (editing && event.key !== 'Enter') return
          if (/^[1-9]$/.test(event.key)) {
            const option = question.options[Number(event.key) - 1]
            if (option) {
              event.preventDefault()
              chooseOption(option.id ?? option.label)
            }
            return
          }
          if (event.key === 'Enter' && answered(question)) {
            event.preventDefault()
            if (last) submit()
            else setStep((value) => value + 1)
            return
          }
          if (event.key === 'ArrowLeft' && step > 0) {
            event.preventDefault()
            setStep((value) => value - 1)
          } else if (event.key === 'ArrowRight' && !last && answered(question)) {
            event.preventDefault()
            setStep((value) => value + 1)
          }
        }}
      >
        <div className="ask-head">
          <span className="ask-step-num">{step + 1}</span>
          <span className="ask-q-title">{question.header}</span>
          <div className="ask-steps" aria-label={`第 ${step + 1} / ${item.questions.length} 题`}>
            {item.questions.map((each, index) => (
              <button
                key={each.id}
                type="button"
                className={`ask-step-dot${index === step ? ' current' : ''}${answered(each) ? ' answered' : ''}`}
                aria-current={index === step ? 'step' : undefined}
                aria-label={`第 ${index + 1} 题${answered(each) ? '，已回答' : ''}`}
                onClick={() => setStep(index)}
              >
                {index + 1}
              </button>
            ))}
          </div>
        </div>
        <p className="ask-q">{question.question}</p>
        <div className="ask-options" role="group" aria-label={question.header}>
          {question.options.map((option) => {
            const value = option.id ?? option.label
            const chosen = selected.includes(value)
            return (
              <button
                key={value}
                type="button"
                role={question.multiSelect ? 'checkbox' : 'radio'}
                className="ask-option"
                aria-checked={chosen}
                onClick={() => chooseOption(value)}
              >
                <span className="opt-key">{question.options.indexOf(option) + 1}</span>
                <span>
                  <strong>{option.label}</strong>
                  {option.description ? <small>{option.description}</small> : null}
                </span>
                <span className="opt-check">
                  <Icon name="check" size={11} />
                </span>
              </button>
            )
          })}
        </div>
        {question.freeTextField !== false ? (
          <div className="ask-other">
            <input
              value={typed[question.id] ?? ''}
              onChange={(event) => {
                const value = event.target.value
                setTyped((current) => ({ ...current, [question.id]: value }))
                if (!question.multiSelect && value.trim()) {
                  setPicked((current) => ({ ...current, [question.id]: [] }))
                }
              }}
              aria-label={`${question.header}的自定义回答`}
              placeholder="或者自己写一个回答…"
            />
          </div>
        ) : null}
        <div className="ask-submit">
          {step > 0 ? (
            <button type="button" className="btn ghost" onClick={() => setStep((value) => value - 1)}>
              上一题
            </button>
          ) : null}
          <span className="ask-submit-hint">
            {last
              ? allAnswered
                ? '全部已回答，可以提交'
                : '还有问题未回答'
              : needsNext
                ? answered(question)
                  ? '已答，可以继续'
                  : '回答后才能继续'
                : '选择一项后自动进入下一题'}
          </span>
          {last ? (
            <button type="button" className="btn primary" disabled={!allAnswered} onClick={submit}>
              提交回答
            </button>
          ) : needsNext ? (
            <button
              type="button"
              className="btn primary"
              disabled={!answered(question)}
              onClick={() => setStep((value) => value + 1)}
            >
              下一题
            </button>
          ) : null}
        </div>
      </div>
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
  nextAt
}: {
  item: ActivityItem
  agent: string | undefined
  connected: boolean
  nextAt: number | undefined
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
        <ItemView item={item} agent={agent} duration={duration ?? undefined} />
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

function ActivityGroupView({ items, agent, endAt }: { items: ActivityItem[]; agent: string | undefined; endAt?: number }) {
  const tools = items.filter((item): item is ToolItem => item.kind === 'tool')
  const live =
    tools.some((tool) => tool.status === 'running') ||
    items.some((item) => item.kind === 'reasoning' && item.streaming)
  const failed = tools.some((tool) => tool.status === 'failed')
  const running = tools.find((tool) => tool.status === 'running')
  const [manual, setManual] = useState<boolean | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  const open = manual ?? live
  // A step's time is the whole segment (thoughts and calls), as Antumi's per-turn seconds are.
  const start = items[0]?.at ?? 0
  const end = live ? now : (items.at(-1)?.at ?? start)
  // Running: say what the call under way does. Settled: like Antumi, just N steps and how long.
  const headline = live ? (running?.description || runSummary(tools)) : null
  return (
    <div className={`activity-group${live ? ' live' : ''}`}>
      <button type="button" className="activity-group-head" aria-expanded={open} onClick={() => setManual(!open)}>
        <Icon name="chevron" size={11} className="activity-group-chevron" />
        {live && tools.length ? <Icon name={toolIcon((running ?? tools[0])!.name, (running ?? tools[0])!.display)} size={11} /> : null}
        {headline ? (
          <>
            <span className="activity-group-summary">{headline}</span>
            <span className="activity-group-sep">·</span>
          </>
        ) : null}
        <span>{tools.length} 步</span>
        <span className="activity-group-sep">·</span>
        <span className="mono">{secondsLabel(end - start)}</span>
        {failed ? <span className="activity-group-failed">失败</span> : null}
      </button>
      {open ? (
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
    previous.items.length === next.items.length &&
    previous.items.every((item, index) => item === next.items[index])
)

function renderItems(items: ChatItem[], agent: string | undefined): ReactNode[] {
  const blocks: ReactNode[] = []
  let group: ActivityItem[] = []
  const flush = (endAt?: number) => {
    if (!group.length) return
    const tools = group.filter((item) => item.kind === 'tool')
    if (tools.length) {
      blocks.push(
        <ActivityGroup
          key={'activity:' + group[0]?.stageId + ':' + group[0]?.id}
          items={group}
          agent={agent}
          endAt={endAt}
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
          />
        )
      }
    }
    group = []
  }
  for (const item of items) {
    if (item.kind === 'tool' || item.kind === 'reasoning') {
      group.push(item)
      continue
    }
    flush(item.at)
    blocks.push(<ItemView key={item.stageId + ':' + item.id + ':' + item.revision} item={item} agent={agent} />)
  }
  flush(items.at(-1)?.at)
  return blocks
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

// 工具输出默认折叠；正文只在用户打开时渲染，展开后仍保留原来的复制按钮和完整文本。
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
  const [open, setOpen] = useState(false)
  return (
    <details className={`tool-output tool-output-${kind}`} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <span>{label}</span>
        <span className="tool-output-lines mono">{lines} 行</span>
      </summary>
      {open ? (
        <>
          {long ? (
            <div className="tool-output-tools">
              <CopyButton text={output} label="复制输出" className="tool-action" />
            </div>
          ) : null}
          <pre>{output}</pre>
        </>
      ) : null}
    </details>
  )
}

function TodosCard({ item }: { item: Extract<ChatItem, { kind: 'todos' }> }) {
  const total = item.todos.length
  if (!total) return null
  const done = item.todos.filter((todo) => todo.status === 'completed').length
  const current = item.todos.find((todo) => todo.status === 'in_progress')
  const complete = done === total
  // 全部完成时摘要固定为“全部完成”，不再叠加最近一项，避免和进度条重复。
  const lastDone = complete ? null : [...item.todos].reverse().find((todo) => todo.status === 'completed')
  const summary = current
    ? `当前步骤：${current.activeForm ?? current.content}`
    : complete
      ? '全部完成'
      : lastDone
        ? `已完成：${lastDone.content}`
        : '尚未开始'
  return (
    <div className="todos-card">
      <div className="todos-head">
        <Icon name="list" size={12} />
        <span>任务清单 · {summary}</span>
        <span className="todos-count">{done}/{total}</span>
      </div>
      <div className="todos-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ width: `${(done / total) * 100}%` }} />
      </div>
      <ul>
        {item.todos.map((todo, index) => (
          <li key={`${todo.content}:${index}`} className={todo.status}>
            <span className="todos-mark" aria-hidden="true">{todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '•' : '○'}</span>
            <span>{todo.status === 'in_progress' ? todo.activeForm ?? todo.content : todo.content}</span>
          </li>
        ))}
      </ul>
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
  return (
    <div className={`notice-card ${item.level}`}>
      <span>{item.text}</span>
      {action?.kind === 'retryTurn' ? (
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
    <div className="usage-limit-card">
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

const ItemView = memo(function ItemView({
  item,
  agent,
  duration
}: {
  item: ChatItem
  agent: string | undefined
  duration?: string
}) {
  const [thinkingOpen, setThinkingOpen] = useState<boolean | null>(null)
  const activeId = useCore((state) => state.activeId)
  const rpc = useCore((state) => state.rpc)
  const [editing, setEditing] = useState(false)
  const [editText, setEditText] = useState(item.kind === 'user' ? item.text : '')
  const [restoreFiles, setRestoreFiles] = useState(false)
  const forkConversation = useCore((state) => state.forkConversation)
  const retryTurn = useCore((state) => state.retryTurn)
  const openChat = useShell((state) => state.openChat)
  const notify = useShell((state) => state.notify)
  const insertComposer = useShell((state) => state.insertComposer)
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
      <div className="msg-user-wrap">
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
            <div className="msg-user">{item.text}</div>
            <MessageActions
              plain={item.text}
              plainLabel="复制"
              onFork={() => void forkHere()}
              onRewrite={() => setEditing(true)}
            />
          </>
        )}
      </div>
    )
  }
  if (item.kind === 'assistant') {
    return (
      <div className="assistant-block">
        <div className="assistant-head">
          <span className="agent-avatar tiny" data-agent={agent ?? 'claude'} aria-hidden="true">
            <AgentMark agent={agent} size={10} />
          </span>
          <span>{agent === 'codex' ? 'Codex' : agent === 'claude' ? 'Claude' : 'Agent'}</span>
        </div>
        <div className="reply real-reply markdown">
          <Markdown text={item.text} segmented />
        </div>
        <MessageActions
          markdown={item.text}
          plain={markdownToPlain(item.text)}
          showMarkdownCopy
          onFork={() => void forkHere()}
        />
      </div>
    )
  }
  if (item.kind === 'reasoning') {
    const open = thinkingOpen ?? item.streaming
    return (
      <details
        className="real-reasoning"
        open={open}
        onToggle={(event) => setThinkingOpen(event.currentTarget.open)}
      >
        <summary>{item.streaming ? '正在思考…' : duration ? `思考了 ${duration}` : '思考'}</summary>
        <div>{item.text}</div>
      </details>
    )
  }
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
    return (
      <div className={`real-tool-wrap tool-kind-${kind}${failed ? ' tool-failed' : ''}`}>
        <div className="real-tool" title={item.description ?? item.title}>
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
            ) : item.status !== 'done' ? (
              <span className={`status ${item.status === 'failed' || item.status === 'denied' ? 'bad' : 'warn'}`}>
                {toolStatusLabel(item.status)}
              </span>
            ) : null}
            {!running && duration ? <span className="tool-duration mono">{duration}</span> : null}
          </span>
        </div>
        <ToolDiffs diffs={diffs} />
        {images.length ? (
          <div className="tool-shots">
            {images.map((image) => (
              <AttachmentImage key={image.id} id={image.id} alt={item.title} />
            ))}
          </div>
        ) : null}
        {output && !running ? (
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
  if (item.kind === 'approval') {
    return item.tool === 'ExitPlanMode' ? <PlanApprovalCard item={item} /> : <ApprovalCard item={item} />
  }
  if (item.kind === 'question') return <QuestionCards item={item} />
  if (item.kind === 'todos') return <TodosCard item={item} />
  if (item.kind === 'notice') return <NoticeCard item={item} />
  if (item.kind === 'usageLimit') return <UsageLimitCard item={item} />
  if (item.kind === 'turn') {
    const failed = item.state === 'failed'
    return (
      <div className={`real-turn${failed ? ' real-turn-failed' : ''}`}>
        <span className="mono">
          {item.state === 'completed' ? '本轮完成' : item.state === 'failed' ? '本轮失败' : '本轮中断'}
        </span>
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
    )
  }
  return null
})

export function RealThread() {
  const status = useCore((state) => state.status)
  const itemsByConversation = useCore((state) => state.itemsByConversation)
  const pages = useCore((state) => state.pages)
  const loadEarlier = useCore((state) => state.loadEarlier)
  const activeId = useCore((state) => state.activeId)
  const conversations = useCore((state) => state.conversations)
  const stop = useCore((state) => state.stop)
  const rpc = useCore((state) => state.rpc)
  const setOption = useCore((state) => state.setOption)
  const handoffToAgent = useCore((state) => state.handoffToAgent)
  const retryTurn = useCore((state) => state.retryTurn)
  const notify = useShell((state) => state.notify)
  const [environment, setEnvironment] = useState<AppEnvironment | null>(null)
  const [trustHash, setTrustHash] = useState<string | null>(null)
  const [suggestion, setSuggestion] = useState<{ dev: string; url: string | null } | null>(null)
  const [editingConfig, setEditingConfig] = useState(false)
  const [models, setModels] = useState<ChatModel[]>([])
  const { providers } = useModelProviders()
  const [switchingProvider, setSwitchingProvider] = useState(false)
  const [text, setTextState] = useState(() => readDraft(activeId))
  // A send finishing after a chat switch must clear the chat it was sent from, not the new one.
  const draftId = useRef(activeId)
  const setText = useCallback((next: string | ((current: string) => string)) => {
    setTextState((current) => {
      const value = typeof next === 'function' ? next(current) : next
      writeDraft(draftId.current, value)
      return value
    })
  }, [])
  const [sending, setSending] = useState(false)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  // 菜单由草稿里的 / 或 @ 推导，不再是一个独立的搜索输入框。
  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [steerNext, setSteerNext] = useState(false)
  const [fileMatches, setFileMatches] = useState<ProjectFileMatch[]>([])
  const [fileLoading, setFileLoading] = useState(false)
  const [commands, setCommands] = useState<ChatCommand[]>([])
  const [commandsLoading, setCommandsLoading] = useState(false)
  const [recentCommands, setRecentCommands] = useState<string[]>(readRecentCommands)
  const [sendError, setSendError] = useState<string | null>(null)
  // IME 组字期间不识别触发符，也不让菜单抢走方向键和 Enter。
  const composing = useRef(false)
  // Esc 关闭后，光标移动不应立刻把菜单重新打开；下一次输入再恢复。
  const triggerDismissed = useRef(false)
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
  // 与 sending 同步的同步闸门：连按 Enter 时在 re-render 前也能挡住第二次发送。
  const sendingRef = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const attachInput = useRef<HTMLInputElement>(null)
  const { images, addFiles, remove: removeImage, clear: clearImages } = useComposerImages(notify)
  const scroll = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const lastHeight = useRef(0)
  const pendingScroll = useRef<number | null>(null)
  const scrollSave = useRef<ReturnType<typeof setTimeout> | null>(null)
  const items = activeId ? (itemsByConversation[activeId] ?? []) : []
  const hasEarlier = Boolean(activeId && pages[activeId]?.before)
  const conversation = conversations.find((each) => each.id === activeId)
  // 输入、滚动等本组件状态变化不重建消息元素；只有消息数组或 Agent 真正变化时才重新分组。
  const renderedItems = useMemo(() => renderItems(items, conversation?.agent), [items, conversation?.agent])
  const projectName = conversation
    ? ((conversation.projectGroupPath ?? conversation.projectPaths[0] ?? conversation.workspacePath).split(/[\\/]/).filter(Boolean).at(-1) ?? '项目')
    : ''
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
    draftId.current = activeId
    setTextState(readDraft(activeId))
    // 命令与文件菜单都属于上一个聊天，切换后清空，避免旧结果闪一下。
    setTrigger(null)
    setCommands([])
    setFileMatches([])
    setFileLoading(false)
    commandsLoadedFor.current = null
    setSendError(null)
  }, [activeId])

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
    const confirmed = window.confirm(
      `将写入并信任这个项目的运行配置：\n\n${suggestion.dev}\n${suggestion.url ?? '自动检测端口'}`
    )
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
    ? models.map((each) => ({ value: each.id, label: each.label, description: each.description ?? undefined }))
    : conversation?.chatOptions?.model
      ? [{ value: conversation.chatOptions.model, label: conversation.chatOptions.model }]
      : [{ value: '', label: '默认模型' }]
  const permissionValue = conversation?.chatOptions?.permissionMode ?? 'ask'
  const permissionOptions = CHAT_PERMISSION_MODES.filter((mode) =>
    agentDescriptor(conversation?.agent ?? 'claude').modes[mode]
  ).map((mode) => ({
    value: mode,
    label: agentDescriptor(conversation?.agent ?? 'claude').modes[mode]?.label ?? mode,
    description: agentDescriptor(conversation?.agent ?? 'claude').modes[mode]?.description
  }))

  const busy =
    Boolean(conversation?.starting) ||
    items.some((item) => (item.kind === 'assistant' || item.kind === 'reasoning') && item.streaming)

  const agentKind = conversation?.agent ?? 'claude'
  const providerId = conversation?.modelProvider ?? null
  const providerCapable = agentDescriptor(agentKind).capabilities.modelProviders.length > 0
  const servingProviders = servingProvidersOf(providers, agentKind)
  const currentProvider = providerId ? providers.find((each) => each.id === providerId) : undefined
  const providerName = providerId ? currentProvider?.name ?? conversation?.route?.name ?? providerId : '本机账号'
  // 与旧壳一致：继承上级配置的会话不能单独换 Provider；运行中的回合要等结束。
  const providerInherited = Boolean(
    conversation &&
      (conversation.profile ||
        conversation.squadRunId ||
        conversation.parentConversationId ||
        conversation.discussionId ||
        conversation.workspaceReadOnly ||
        conversation.helperOf != null)
  )
  const providerBlockReason = conversation
    ? !rpc?.features.includes('provider-selection-v2')
      ? '当前 core 不支持切换 Provider'
      : !providerCapable
        ? '该 Agent 不支持第三方 Provider'
        : providerInherited
          ? '此会话沿用上级配置，不能单独切换 Provider'
          : busy || conversation.chat?.turn === 'running'
            ? '请在当前回合结束后再切换 Provider'
            : null
    : null
  const providerOptions = [
    { value: '', label: '本机账号', description: `${agentDescriptor(agentKind).label} 自己的账号` },
    ...(providerId && !servingProviders.some((each) => each.id === providerId)
      ? [{ value: providerId, label: providerName, description: '当前不可用或没有密钥' }]
      : []),
    ...servingProviders.map((provider) => ({
      value: provider.id,
      label: provider.name,
      description: `默认 ${provider.defaultModel}`
    }))
  ]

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
      notify(
        next
          ? `已切换到 ${updated.route?.name ?? providers.find((each) => each.id === next)?.name ?? next}`
          : '已切换回本机账号'
      )
    } catch (error) {
      notify(`切换 Provider 失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setSwitchingProvider(false)
    }
  }

  const stateItem = [...items].reverse().find((item) => item.kind === 'state')
  const steerable = busy && stateItem?.kind === 'state' && stateItem.steerable
  const queued = stateItem?.kind === 'state' ? stateItem.queue : []

  const agentOptions = AGENT_KINDS.map((kind) => ({
    value: kind,
    label: agentDescriptor(kind).label,
    description: kind === conversation?.agent ? '当前 Agent' : `交给 ${agentDescriptor(kind).label}`
  }))

  // 会话中途换 Agent 走 core 的 handoff：保留聊天记录，新 Agent 从当前上下文继续。
  const switchAgent = async (value: string) => {
    if (!conversation || !activeId || value === conversation.agent) return
    const next = AGENT_KINDS.find((kind) => kind === value)
    if (!next) return
    const untouched = items.length === 0 && !conversation.lastTurn && !conversation.sessionId
    let note = ''
    if (!untouched) {
      if (busy) {
        notify('当前 Agent 还在执行，请先停止再切换')
        return
      }
      const answer = window.prompt(`把当前会话交给 ${agentDescriptor(next).label}。给它的交接说明（可留空）：`, '')
      if (answer === null) return
      note = answer.trim()
    }
    try {
      await handoffToAgent(conversation.id, next, note)
      setModels([])
      notify(`已交给 ${agentDescriptor(next).label}`)
    } catch (error) {
      notify(`切换 Agent 失败：${error instanceof Error ? error.message : String(error)}`)
    }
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

  useEffect(() => {
    if (trigger?.kind !== 'command' || !rpc || !activeId) return
    // 同一个聊天里命令列表不会变；只在打开菜单或换聊天后读取一次。
    if (commandsLoadedFor.current === activeId) return
    let disposed = false
    setCommandsLoading(true)
    void rpc
      .call('conversations.chatCommands', { id: activeId })
      .then((found) => {
        if (disposed) return
        setCommands(found ?? [])
        commandsLoadedFor.current = activeId
        setCommandsLoading(false)
      })
      .catch(() => {
        if (disposed) return
        setCommands([])
        commandsLoadedFor.current = activeId
        setCommandsLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [trigger?.kind, rpc, activeId])

  const insertAtCaret = (value: string) => {
    const element = textareaRef.current
    const start = element?.selectionStart ?? text.length
    const end = element?.selectionEnd ?? start
    const next = `${text.slice(0, start)}${value}${text.slice(end)}`
    setText(next)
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
    setText(`${text.slice(0, start)}${value}${text.slice(end)}`)
    setTrigger(null)
    triggerDismissed.current = false
    requestAnimationFrame(() => {
      element?.focus()
      const caretAt = start + value.length
      element?.setSelectionRange(caretAt, caretAt)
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
    insertTriggerToken(`/${command.name} `)
  }

  const chooseFile = (file: ProjectFileMatch) => {
    insertTriggerToken(`@${file.relative} `)
  }

  const attachPaths = async (paths: string[]) => {
    if (!rpc || !activeId || !paths.length) return
    const mentions: string[] = []
    for (const source of paths) {
      try {
        const attached = await rpc.call('files.attach', { conversationId: activeId, path: source })
        mentions.push(`@${attached.relative}`)
      } catch (error) {
        notify(`添加附件失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (mentions.length) insertAtCaret(`${mentions.join(' ')} `)
  }

  const attachFiles = async (files: File[]) => {
    const paths: string[] = []
    for (const file of files) {
      const source = window.antumi?.pathForFile?.(file)
      if (source) paths.push(source)
      else notify(`无法读取文件路径：${file.name}`)
    }
    await attachPaths(paths)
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
  const matchingCommands = commands
    .filter((command) => {
      if (!commandQuery) return true
      return (
        command.name.toLowerCase().includes(commandQuery) ||
        command.description.toLowerCase().includes(commandQuery)
      )
    })
    .sort((left, right) => left.name.localeCompare(right.name))
  // 没有过滤词时把最近用过的命令单独置顶；有过滤词时只按匹配结果分组。
  const recentItems = commandQuery
    ? []
    : recentCommands
        .map((name) => commands.find((command) => command.name === name))
        .filter((command): command is ChatCommand => command !== undefined)
  const recentNames = new Set(recentItems.map((command) => command.name))
  const remainingCommands = commandQuery
    ? matchingCommands
    : matchingCommands.filter((command) => !recentNames.has(command.name))
  const commandGroups: Array<{ title: string; items: ChatCommand[] }> = []
  if (recentItems.length) commandGroups.push({ title: '最近使用', items: recentItems })
  const plainCommands = remainingCommands.filter((command) => command.kind !== 'skill')
  const skillCommands = remainingCommands.filter((command) => command.kind === 'skill')
  if (plainCommands.length) commandGroups.push({ title: '命令', items: plainCommands })
  if (skillCommands.length) commandGroups.push({ title: '技能', items: skillCommands })
  const menuCommands = commandGroups.flatMap((group) => group.items)
  const menuCount =
    trigger?.kind === 'file' ? fileMatches.length : trigger?.kind === 'command' ? menuCommands.length : 0
  const activeCommand = trigger?.kind === 'command' ? menuCommands[activeIndex] : undefined
  const activeFile = trigger?.kind === 'file' ? fileMatches[activeIndex] : undefined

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
    pinToBottom(true)
  }
  // 新会话以 deferStart 创建，第一条消息前必须先启动 Agent；启动中 core 会拒绝发送。
  const ensureAgentStarted = async (id: string): Promise<void> => {
    if (!rpc) return
    let current = await rpc.call('conversations.get', { id })
    if (current.sessionId && !current.starting) return
    if (!current.starting) {
      notify('正在启动 Agent…')
      current = await rpc.call('conversations.continue', { id, allowBypass: false })
    }
    for (let attempt = 0; attempt < 80; attempt++) {
      current = await rpc.call('conversations.get', { id })
      if (current.sessionId && !current.starting) return
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error('Agent 启动超时，请检查 Agent CLI 是否已安装并登录')
  }

  const take = () => {
    if (sendingRef.current) return
    const draft = text
    const body = draft.trim()
    // 只有图片也能发送；core 接受不带文字的图片消息。
    if ((!body && !images.length) || !rpc || !activeId) return
    const conversationId = activeId
    sendingRef.current = true
    setSending(true)
    setSendError(null)
    void (async () => {
      try {
        // 发送时才上传，上传期间发送按钮禁用；成功后附件 id 随消息一起提交。
        const imageIds = images.length ? await uploadImages(rpc, images) : []
        await ensureAgentStarted(conversationId)
        const steer = steerNext && steerable
        // core 比界面更清楚 agent 是否还在跑；总是带 queue，空闲时会立即发送，忙时等待而不是报错。
        await rpc.call('conversations.send', {
          id: conversationId,
          text: body,
          ...(imageIds.length ? { images: imageIds } : {}),
          ...(steer ? { steer: true } : { queue: true })
        })
        if (steer) notify('已插入当前一轮')
        else if (busy || conversation?.chat?.turn === 'running') notify('已排队，当前一轮结束后发送')
        setSteerNext(false)
        // 上传期间用户可能已经输入了新草稿；只在内容未变时清空，避免误删新输入。
        setTextState((current) => {
          if (current !== draft) return current
          writeDraft(conversationId, '')
          return ''
        })
        clearImages()
      } catch (error) {
        // 失败时保留文字和图片供重试；已上传但未引用的附件由 core 定期清理。
        const message = error instanceof Error ? error.message : String(error)
        setSendError(message)
        notify(`发送失败：${message}`)
      } finally {
        sendingRef.current = false
        setSending(false)
      }
    })()
  }

  useEffect(() => () => {
    if (scrollSave.current) clearTimeout(scrollSave.current)
  }, [])

  useEffect(() => {
    let saved = 0
    try {
      saved = Number(localStorage.getItem(`assay.scroll.${activeId ?? ''}`) ?? 0)
    } catch {
      saved = 0
    }
    pendingScroll.current = Number.isFinite(saved) && saved > 0 ? saved : null
    stickToBottom.current = pendingScroll.current === null
    if (pendingScroll.current === null) pinToBottom()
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
    const element = scroll.current
    if (pendingScroll.current !== null && element && items.length > 0) {
      const saved = pendingScroll.current
      pendingScroll.current = null
      requestAnimationFrame(() => {
        element.scrollTop = saved
        const away = element.scrollHeight - element.scrollTop - element.clientHeight > 120
        stickToBottom.current = !away
        setAwayFromBottom(away)
      })
      return
    }
    if (stickToBottom.current) pinToBottom()
  }, [items.length, activeId])

  return (
    <>
      <div
        className="thread-scroll"
        ref={scroll}
        onWheel={(event) => {
          const element = scroll.current
          if (!element) return
          const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80
          // Wheel up means the user wants to read older content; wheel back down near the end re-pins.
          if (event.deltaY < 0) stickToBottom.current = false
          else if (nearBottom) stickToBottom.current = true
        }}
        onScroll={() => {
          const element = scroll.current
          if (!element) return
          const away = element.scrollHeight - element.scrollTop - element.clientHeight > 120
          stickToBottom.current = !away
          setAwayFromBottom(away && items.length > 0)
          if (activeId) {
            if (scrollSave.current) clearTimeout(scrollSave.current)
            const top = element.scrollTop
            scrollSave.current = setTimeout(() => {
              try {
                localStorage.setItem(`assay.scroll.${activeId}`, String(top))
              } catch {
                // A blocked store only forgets where the user was.
              }
            }, 150)
          }
        }}
        onTouchMove={() => {
          const element = scroll.current
          if (element) stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }}
      >
        <div className="column" ref={column}>
          {hasEarlier ? (
            <button type="button" className="load-earlier" onClick={() => void loadEarlier()}>
              加载更早的消息
            </button>
          ) : null}
          {status === 'error' ? <div className="empty-thread">core 连接失败：请检查后端是否启动</div> : null}
          {status === 'connected' && items.length === 0 ? (
            <div className="thread-empty">
              <div className="thread-empty-mark" data-agent={conversation?.agent ?? 'claude'}>
                <AgentMark agent={conversation?.agent} size={22} />
              </div>
              <div className="thread-empty-context">{projectName}</div>
              <h2>开始这一轮</h2>
              <p>描述目标，或从下面的起步指令改一改。Agent 会在项目里读代码、跑命令，并在浏览器里验证。</p>
              <div className="thread-empty-actions">
                {[
                  '先读取这个项目的结构，用三句话说明它是什么、怎么运行。',
                  '启动项目，打开本地页面，确认首页能正常加载并截图。',
                  '运行项目的测试和类型检查；有失败就定位并修复。'
                ].map((prompt) => (
                  <button key={prompt} type="button" className="thread-empty-prompt" onClick={() => setText(prompt)}>
                    <span>{prompt}</span>
                    <Icon name="chevron" size={11} />
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {renderedItems}
          {rpc && activeId ? (
            <RealDelegation rpc={rpc} conversationId={activeId} parentAgent={conversation?.agent ?? 'claude'} />
          ) : null}
          {conversation?.lastTurn?.state === 'failed' && !busy ? (
            <div className="turn-recover">
              <span>这一轮失败了。可以保留原消息重试。</span>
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

      {queued.length ? (
        <div className="queued-bar" aria-label="等待发送的消息">
          <div className="queued-head">
            <Icon name="list" size={12} />
            排队 {queued.length}
          </div>
          {queued.map((message, index) => (
            <div className="queued-row" key={message.ref}>
              <span className="queued-text" title={message.text}>
                {message.held ? '暂缓 · ' : ''}
                {message.text || '图片消息'}
              </span>
              <button
                type="button"
                className="icon-btn tiny"
                aria-label="上移"
                title="上移"
                disabled={index === 0 || !rpc || !activeId}
                onClick={() => {
                  if (rpc && activeId) void rpc.call('conversations.moveQueued', { id: activeId, ref: message.ref, direction: 'up' })
                }}
              >
                <Icon name="chevron" size={11} className="queued-up" />
              </button>
              <button
                type="button"
                className="icon-btn tiny"
                aria-label="下移"
                title="下移"
                disabled={index === queued.length - 1 || !rpc || !activeId}
                onClick={() => {
                  if (rpc && activeId) void rpc.call('conversations.moveQueued', { id: activeId, ref: message.ref, direction: 'down' })
                }}
              >
                <Icon name="chevron" size={11} className="queued-down" />
              </button>
              <button
                type="button"
                className="icon-btn tiny"
                aria-label="取消这条排队消息"
                title="取消"
                disabled={!rpc || !activeId}
                onClick={() => {
                  if (rpc && activeId) void rpc.call('conversations.cancelQueued', { id: activeId, ref: message.ref })
                }}
              >
                ×
              </button>
            </div>
          ))}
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
            <button type="button" className="tool-btn" onClick={() => void stopEnvironment()}>
              停止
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
        <div
          className={`composer${dragging ? ' dragging' : ''}`}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return
            // 即使正在发送也要拦下默认行为，避免把文件拖进窗口后发生页面跳转。
            event.preventDefault()
            if (sending) return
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
            if (sending) return
            pasteFiles(event.dataTransfer)
          }}
        >
          <ComposerImages images={images} disabled={sending} onRemove={removeImage} />
          <div className="composer-input">
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              onChange={(event) => changeText(event.target.value, event.target.selectionStart)}
              onSelect={syncTriggerFromCaret}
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
                    else if (trigger.kind === 'file' && activeFile) chooseFile(activeFile)
                    else dismissTrigger()
                    return
                  }
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    dismissTrigger()
                    return
                  }
                  // 退格交给浏览器；触发符被删掉后 onChange 会自然关闭菜单。
                }
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  take()
                }
              }}
              onPaste={(event) => {
                if (sending) return
                if (pasteFiles(event.clipboardData)) event.preventDefault()
              }}
              placeholder="描述改动，/ 命令、@ 文件，Enter 发送"
              aria-label="继续这个聊天"
              aria-autocomplete={trigger ? 'list' : 'none'}
            />
            {sendError ? (
              <div className="composer-error" role="alert">
                <span className="composer-error-text" title={sendError}>
                  {sendError}
                </span>
                <button
                  type="button"
                  className="composer-error-retry"
                  disabled={sending || (!text.trim() && !images.length)}
                  onClick={take}
                >
                  {sending ? '重试中…' : '重试'}
                </button>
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
                <span>{trigger.kind === 'file' ? '提及文件' : '斜杠命令'}</span>
                <span className="composer-menu-count">
                  {trigger.kind === 'file'
                    ? fileLoading
                      ? '搜索中…'
                      : `${fileMatches.length} 个文件`
                    : commandsLoading
                      ? '读取中…'
                      : `${menuCommands.length} 项`}
                </span>
              </div>
              <div className="composer-menu-list" ref={menuList}>
                {trigger.kind === 'file' ? (
                  fileLoading && !fileMatches.length ? (
                    <div className="composer-menu-state">
                      <span className="step-spinner" aria-hidden="true" />
                      正在搜索项目文件…
                    </div>
                  ) : fileMatches.length ? (
                    fileMatches.map((match, index) => (
                      <button
                        key={match.path}
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        className={`composer-menu-item${index === activeIndex ? ' is-active' : ''}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => chooseFile(match)}
                        title={match.path}
                      >
                        <Icon name={match.kind === 'directory' ? 'folder' : 'file'} size={12} />
                        <span className="composer-menu-main">
                          <span className="composer-menu-name">
                            <span className="composer-menu-label">
                              <HighlightMatch text={match.relative} query={trigger.query} />
                            </span>
                          </span>
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="composer-menu-state">
                      没有匹配的文件{trigger.query.trim() ? `：${trigger.query.trim()}` : ''}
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
              className={`tool-btn icon-only composer-at${trigger?.kind === 'file' ? ' active' : ''}`}
              title="提及文件"
              aria-label="提及文件"
              aria-pressed={trigger?.kind === 'file'}
              onClick={() => startTrigger('file')}
            >
              @
            </button>
            <button
              type="button"
              className={`tool-btn icon-only composer-at${trigger?.kind === 'command' ? ' active' : ''}`}
              title="斜杠命令"
              aria-label="斜杠命令"
              aria-pressed={trigger?.kind === 'command'}
              onClick={() => startTrigger('command')}
            >
              /
            </button>
            <button
              type="button"
              className="tool-btn icon-only"
              title="添加图片"
              aria-label="添加图片"
              onClick={() => fileInput.current?.click()}
              disabled={sending}
            >
              <Icon name="image" size={14} />
            </button>
            <input
              ref={fileInput}
              type="file"
              hidden
              multiple
              accept={IMAGE_ACCEPT}
              disabled={sending}
              onChange={(event) => {
                addFiles([...(event.target.files ?? [])])
                // 清空 value，重复选择同一个文件时仍会触发 change。
                event.target.value = ''
              }}
            />
            <button
              type="button"
              className="tool-btn icon-only"
              title="添加文件附件"
              aria-label="添加文件附件"
              onClick={() => attachInput.current?.click()}
              disabled={sending}
            >
              <Icon name="file" size={13} />
            </button>
            <input
              ref={attachInput}
              type="file"
              hidden
              multiple
              onChange={(event) => {
                const files = [...(event.target.files ?? [])]
                event.target.value = ''
                void attachFiles(files)
              }}
            />
            {steerable ? (
              <button
                type="button"
                className={`tool-btn steer-toggle${steerNext ? ' active' : ''}`}
                aria-pressed={steerNext}
                title="下一条消息直接插入 Agent 正在执行的这一轮，而不是排队"
                onClick={() => setSteerNext((value) => !value)}
              >
                插入当前轮
              </button>
            ) : null}
            <span className="grow" />
            <div className="composer-actions">
              <SelectChip
                value={conversation?.agent ?? 'claude'}
                options={agentOptions}
                onChange={(value) => void switchAgent(value)}
                ariaLabel="选择 Agent"
                icon="spark"
              />
              {conversation && (providerCapable || providerId) ? (
                <span
                  className="provider-chip-wrap"
                  title={providerBlockReason ?? '切换这个会话使用的模型 Provider'}
                >
                  <SelectChip
                    value={providerId ?? ''}
                    options={providerOptions}
                    onChange={(value) => void switchProvider(value)}
                    ariaLabel="选择模型 Provider"
                    icon="globe"
                    disabled={providerBlockReason !== null || switchingProvider}
                  />
                </span>
              ) : null}
              <SelectChip
                value={modelValue}
                options={modelOptions}
                onChange={(value) => {
                  if (value && value !== conversation?.chatOptions?.model) void setOption('model', value)
                }}
                ariaLabel="选择模型"
                icon="spark"
                disabled={!models.length && !conversation?.chatOptions?.model}
              />
              <SelectChip
                value={permissionValue}
                options={permissionOptions}
                onChange={(value) => {
                  const mode = CHAT_PERMISSION_MODES.find((each) => each === value)
                  if (mode) void setOption('permissionMode', mode)
                }}
                ariaLabel="选择权限模式"
                icon="check"
              />
              {busy ? (
                <button type="button" className="send stop" aria-label="停止" onClick={() => void stop()}>
                  <Icon name="stop" size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  // 空、可发送、发送中三态各有明确外观，避免只靠 disabled 的透明度表达。
                  className={`send ${sending ? 'is-sending' : text.trim() || images.length ? 'is-ready' : 'is-empty'}`}
                  aria-label={sending ? '正在发送' : '发送'}
                  onClick={take}
                  disabled={sending || (!text.trim() && !images.length)}
                >
                  {sending ? (
                    <span className="step-spinner send-spinner" aria-hidden="true" />
                  ) : (
                    <Icon name="send" size={14} />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
