import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
  ALLOW_SITE_ALWAYS,
  CHAT_PERMISSION_MODES,
  agentDescriptor,
  isHostApproval,
  isPlanApproval,
  type AgentKind,
  type ApprovalChoice,
  type ChatDecision,
  type ChatItem,
  type ChatPermissionMode,
  type ChatQuestion,
  type RpcConnection
} from '@antumi/protocol'
import { Icon } from '../ui/Icon'
import { CopyButton } from '../ui/CopyButton'
import { SelectChip } from '../ui/SelectChip'
import { toolLabel } from '../ui/tool-label'
import { matchesKeybindingAction, useKeybindingLabel } from '../app/keybindings-store'
import { RequestContextViewer } from './RequestContextViewer'
import { TranslateButton, useTranslated } from './TranslationButton'
import { Markdown } from '../ui/Markdown'
import { exportMarkdown } from './local-export'
import { answerKey, clearAnswer, readAnswer, saveAnswer } from './request-draft'
import type { RequestContext } from './request-context'
import './request-dock.css'

export type ApprovalItem = Extract<ChatItem, { kind: 'approval' }>
export type QuestionItem = Extract<ChatItem, { kind: 'question' }>
export type RequestItem = ApprovalItem | QuestionItem

/** 一次回答附带的字段：选择、计划执行模式、拒绝原因或表单答案。 */
type RespondExtra = {
  choice?: string
  mode?: ChatPermissionMode
  message?: string
  answers?: Record<string, string[]>
}

const DECISION_LABEL: Record<ChatDecision, string> = {
  allow: '允许一次',
  allowForSession: '本会话允许',
  deny: '拒绝'
}

// 浏览器站点询问有两个 allowForSession 作用域；只按 decision 取文案会让两个选项都显示成“本会话允许”。
const HOST_CHOICE_LABEL: Record<string, string> = {
  [ALLOW_SITE_ALWAYS]: '始终允许这个网站'
}

function choiceLabel(item: ApprovalItem, choice: NonNullable<ApprovalItem['choices']>[number]): string {
  if (choice.label) return choice.label
  if (isHostApproval(item)) {
    const hostLabel = HOST_CHOICE_LABEL[choice.id]
    if (hostLabel) return hostLabel
  }
  return DECISION_LABEL[choice.decision]
}

function isChatPermissionMode(value: string): value is ChatPermissionMode {
  return CHAT_PERMISSION_MODES.some((mode) => mode === value)
}

/** 权限模式的显示名取自 Agent 描述，未知模式原样显示，避免把 Agent 自己的名字吞掉。 */
export function modeLabel(agent: AgentKind, mode: string | null | undefined): string | null {
  if (!mode) return null
  if (!isChatPermissionMode(mode)) return mode
  return agentDescriptor(agent).modes[mode]?.label ?? mode
}

// 与旧界面一致：只把“纯拒绝”放在最后一排，并让它承载拒绝原因。
function isPlainDeny(choice: ApprovalChoice): boolean {
  return choice.decision === 'deny' && choice.grants.length === 0
}

export type ApprovalOption = {
  key: string
  decision: ChatDecision
  choiceId: string | null
  label: string
  denies: boolean
}

/** 审批的可选项：Agent 给了 choices 就用它，否则退回协议里的 decisions。 */
export function approvalOptions(item: ApprovalItem): ApprovalOption[] {
  const choices = item.choices
  if (choices?.length) {
    const ordered = [...choices.filter((choice) => !isPlainDeny(choice)), ...choices.filter(isPlainDeny)]
    return ordered.map((choice) => ({
      key: choice.id,
      decision: choice.decision,
      choiceId: choice.id,
      label: choiceLabel(item, choice),
      denies: isPlainDeny(choice)
    }))
  }
  const order: readonly ChatDecision[] = ['allow', 'allowForSession', 'deny']
  return order
    .filter((decision) => item.decisions.includes(decision))
    .map((decision) => ({
      key: decision,
      decision,
      choiceId: null,
      label: DECISION_LABEL[decision],
      denies: decision === 'deny'
    }))
}

export type ReceiptState = { tone: 'ok' | 'neutral' | 'bad'; label: string }

/** 审批回执：优先说清 Agent 提供的 chosen 选项，而不是只写“已处理”。 */
export function approvalReceipt(item: ApprovalItem): ReceiptState | null {
  if (item.resolution === null) return null
  const choice = item.chosen ? item.choices?.find((each) => each.id === item.chosen) : undefined
  if (choice) {
    const denied = choice.decision === 'deny'
    const label = denied ? choice.label : choice.label ?? (isHostApproval(item) ? HOST_CHOICE_LABEL[choice.id] : undefined)
    return {
      tone: denied ? 'bad' : 'ok',
      label: `${denied ? '已拒绝' : '已允许'}${label ? ` · ${label}` : ''}`
    }
  }
  switch (item.resolution) {
    case 'allowed':
      return { tone: 'ok', label: '已允许' }
    case 'allowedForSession':
      return { tone: 'ok', label: '本会话允许' }
    case 'denied':
      return { tone: 'bad', label: '已拒绝' }
    default:
      return { tone: 'neutral', label: '未处理 · 已中断' }
  }
}

/** 计划回执：批准时带上实际执行模式，退回和中断分开说。 */
export function planReceipt(item: ApprovalItem, agent: AgentKind): ReceiptState | null {
  if (item.resolution === null) return null
  if (item.resolution === 'allowed' || item.resolution === 'allowedForSession') {
    const mode = modeLabel(agent, item.mode)
    return { tone: 'ok', label: mode ? `已批准执行 · ${mode}` : '已批准执行' }
  }
  if (item.resolution === 'denied') return { tone: 'neutral', label: '已退回讨论' }
  return { tone: 'neutral', label: '计划未执行' }
}

export type ReceiptAnswer = { text: string; typed: boolean }
export type QuestionReceiptRow = {
  id: string
  header: string
  question: string
  answers: ReceiptAnswer[]
}

function optionLabel(question: ChatQuestion, answer: string): string | null {
  const option = question.options.find((each) => (each.id ?? each.label) === answer || each.label === answer)
  return option?.label ?? null
}

/** 问题回执逐题列出选项与自填答案，答案取自协议的 answers 映射。 */
export function questionReceiptRows(item: QuestionItem): QuestionReceiptRow[] {
  return item.questions.map((question) => {
    const answers: ReceiptAnswer[] = []
    for (const answer of item.answers?.[question.id] ?? []) {
      const label = optionLabel(question, answer)
      answers.push(label !== null ? { text: label, typed: false } : { text: answer, typed: true })
    }
    if (typeof question.freeTextField === 'string') {
      for (const text of item.answers?.[question.freeTextField] ?? []) {
        answers.push({ text, typed: true })
      }
    }
    return { id: question.id, header: question.header, question: question.question, answers }
  })
}

/** 计划标题取正文的一级标题，退化为 Agent 给请求的标题。 */
function planTitle(detail: string, fallback: string): string {
  const heading = detail
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /^#{1,3}\s+\S/.test(line))
  return heading ? heading.replace(/^#{1,3}\s+/, '') : fallback
}

/** 计划正文里的编号或列表项，最多六条，作为卡片摘要。 */
function planSteps(detail: string): string[] {
  return detail
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(\d+\.|[-*])\s+\S/.test(line))
    .map((line) => line.replace(/^(\d+\.|[-*])\s+/, '').replace(/\*\*/g, ''))
    .slice(0, 6)
}

const RECOMMENDED = /\s*\(recommended\)\s*$/i

/** 把焦点在卡片的选项和输入框之间移动，返回是否移动成功。 */
function moveFocus(card: RefObject<HTMLElement | null>, delta: number): boolean {
  const stops = [
    ...(card.current?.querySelectorAll<HTMLElement>('[data-request-option], [data-request-input]') ?? [])
  ]
  if (!stops.length) return false
  const current = stops.findIndex((node) => node === document.activeElement)
  const at = current === -1 ? (delta > 0 ? -1 : 0) : current
  stops[(at + delta + stops.length) % stops.length]?.focus()
  return true
}

/** 每个等待卡片交给工具栏的键盘入口：数字选择、方向键移动、Esc 退出。 */
type RequestKeyHandlers = {
  digit: (index: number) => boolean
  /** 0 在问题卡片里打开“自己填写”。 */
  zero?: () => boolean
  move: (delta: 1 | -1) => boolean
  escape: () => boolean
}

function OptionLabel({ label }: { label: string }) {
  const recommended = RECOMMENDED.test(label)
  return (
    <span className="request-option-label">
      {recommended ? label.replace(RECOMMENDED, '') : label}
      {recommended ? <span className="request-recommended">推荐</span> : null}
    </span>
  )
}

type QuestionCardProps = {
  draftKey: string
  item: QuestionItem
  busy: boolean
  disabled: boolean
  /** 提问前 Agent 写的上文；有内容时卡片上提供重新打开阅读窗口的入口。 */
  context: RequestContext | null
  onViewContext: () => void
  onRespond: (item: RequestItem, decision: ChatDecision, extra?: RespondExtra) => void
  keys: RefObject<RequestKeyHandlers | null>
}

// 题干为空时整张卡片不出现；用外层组件挡住，保证内层组件的 Hook 顺序稳定。
function QuestionRequestCard(props: QuestionCardProps) {
  if (props.item.questions.length === 0) return null
  return <QuestionRequestCardBody {...props} />
}

function QuestionRequestCardBody({ item, draftKey, busy, disabled, context, onViewContext, onRespond, keys }: QuestionCardProps) {
  const { questions } = item
  const card = useRef<HTMLDivElement>(null)
  const [saved] = useState(() => readAnswer(draftKey))
  const [step, setStep] = useState(Math.min(saved.step, questions.length - 1))
  const [picked, setPicked] = useState(saved.picked)
  const [typed, setTyped] = useState(saved.typed)
  const [typing, setTyping] = useState(saved.typing)
  const [unsaved, setUnsaved] = useState(false)
  useLayoutEffect(() => {
    setUnsaved(!saveAnswer(draftKey, { step, picked, typed, typing, note: '' }))
  }, [draftKey, step, picked, typed, typing])
  const advancing = useRef<number | null>(null)

  const cancelAdvance = () => {
    if (advancing.current === null) return
    window.clearTimeout(advancing.current)
    advancing.current = null
  }
  useEffect(() => () => cancelAdvance(), [])

  const question = questions[Math.min(step, Math.max(0, questions.length - 1))]
  if (!question) return null
  const last = step === questions.length - 1
  const selected = picked[question.id] ?? []
  const free = question.freeTextField !== false
  const textOnly = free && question.options.length === 0
  // 自填答案作为该题的答案；单选时已选选项优先，多选时与选项并存。
  const answerOf = (each: ChatQuestion): string[] => {
    const chosen = picked[each.id] ?? []
    const text = typed[each.id]?.trim()
    if (each.freeTextField === false || !text) return chosen
    return each.multiSelect ? [...chosen, text] : chosen.length ? chosen : [text]
  }
  const answered = (each: ChatQuestion) => answerOf(each).length > 0
  const allAnswered = questions.every(answered)
  const showTyping = question.freeTextField !== false && (typing[question.id] === true || textOnly)

  const submit = () => {
    const answers: Record<string, string[]> = {}
    for (const each of questions) {
      const text = typed[each.id]?.trim()
      if (typeof each.freeTextField === 'string' && text) {
        const chosen = picked[each.id] ?? []
        if (chosen.length) answers[each.id] = chosen
        answers[each.freeTextField] = [text]
      } else {
        answers[each.id] = answerOf(each)
      }
    }
    onRespond(item, 'allow', { answers })
  }
  const skip = () => {
    cancelAdvance()
    onRespond(item, 'deny')
  }
  const goOn = () => {
    if (busy || disabled || !answered(question)) return
    cancelAdvance()
    if (!last) {
      setStep(step + 1)
      return
    }
    if (allAnswered) submit()
  }
  const choose = (value: string) => {
    if (busy || disabled) return
    cancelAdvance()
    if (question.multiSelect) {
      setPicked((current) => {
        const had = current[question.id] ?? []
        return {
          ...current,
          [question.id]: had.includes(value) ? had.filter((each) => each !== value) : [...had, value]
        }
      })
      return
    }
    setPicked((current) => ({ ...current, [question.id]: [value] }))
    setTyped((current) => ({ ...current, [question.id]: '' }))
    if (last) return
    // 单选选中后短暂停一下再进入下一题，让用户看见自己选了什么，和旧界面一致。
    advancing.current = window.setTimeout(() => {
      advancing.current = null
      setStep((current) => Math.min(current + 1, questions.length - 1))
    }, 180)
  }
  const toggleTyping = () => {
    if (question.freeTextField === false || textOnly || busy || disabled) return
    cancelAdvance()
    const open = typing[question.id] !== true
    setTyping((current) => ({ ...current, [question.id]: open }))
    // 单选打开自填时清掉选项，保证答案只有一个。
    if (open && !question.multiSelect) setPicked((current) => ({ ...current, [question.id]: [] }))
    if (open) {
      requestAnimationFrame(() => card.current?.querySelector<HTMLInputElement>('[data-request-input]')?.focus())
    }
  }

  useLayoutEffect(() => {
    keys.current = {
      digit: (index) => {
        if (disabled) return false
        const option = question.options[index]
        if (!option) return false
        choose(option.id ?? option.label)
        return true
      },
      zero: () => {
        if (disabled || !free) return false
        toggleTyping()
        return true
      },
      move: (delta) => moveFocus(card, delta),
      escape: () => {
        if (!disabled) skip()
        return true
      }
    }
    return () => {
      keys.current = null
    }
  })

  // 进入下一题时把焦点带回选项；用户在其他输入框里写字时不抢焦点。
  useEffect(() => {
    const active = document.activeElement
    const inComposer = active instanceof Element && active.closest('.composer') !== null
    if (active !== null && active !== document.body && !card.current?.contains(active) && !inComposer) return
    const frame = requestAnimationFrame(() => {
      card.current?.querySelector<HTMLElement>('[data-request-option], [data-request-input]')?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [step])

  return (
    <div
      ref={card}
      className="request-card"
      data-request-card
      tabIndex={-1}
      role="group"
      aria-label={question.header || '需要你回答'}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          skip()
          return
        }
        // 配置的提交组合优先；默认 Ctrl/Cmd+Enter，和原来的隐式行为一致。
        if (matchesKeybindingAction('submit-form', event)) {
          event.preventDefault()
          goOn()
          return
        }
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
          // 普通 Enter 继续；带修饰键的 Enter 交给上面的注册表，重绑后不会误提交。
          if (
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey
          ) {
            event.preventDefault()
            goOn()
          }
          return
        }
        // 按钮自己处理 Enter（点选选项）；卡片只在空白处继续/提交。
        if (event.target instanceof HTMLElement && event.target.tagName === 'BUTTON') return
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault()
          goOn()
        }
      }}
    >
      {unsaved ? <span role="status">回答未保存，请在离开前复制。</span> : null}
      <div className="request-card-head">
        <span className="request-card-badge">需要你回答</span>
        {context ? (
          <button
            type="button"
            className="request-context-open"
            title={context.title ? `查看上文：${context.title}` : '查看 Agent 在这之前写的说明'}
            onClick={onViewContext}
          >
            查看全文
          </button>
        ) : null}
        {questions.length > 1 ? (
          <div className="request-question-tabs" role="tablist" aria-label="问题">
            {questions.map((each, index) => (
              <button
                key={each.id}
                type="button"
                role="tab"
                aria-selected={index === step}
                className="request-question-tab"
                onClick={() => {
                  cancelAdvance()
                  setStep(index)
                }}
              >
                {answered(each) ? <Icon name="check" size={9} /> : null}
                {each.header || `Q${index + 1}`}
              </button>
            ))}
          </div>
        ) : null}
        <span className="request-card-spacer" />
        {item.async ? <span className="request-card-note">Agent 仍在工作，稍后读取你的回答</span> : null}
        {questions.length > 1 ? (
          <span className="request-card-count">
            {step + 1} / {questions.length}
          </span>
        ) : null}
      </div>
      <p className="request-card-question">{question.question}</p>
      {question.multiSelect ? <span className="request-card-note">可多选</span> : null}
      <div className="request-options" role={question.multiSelect ? 'group' : 'radiogroup'}>
        {question.options.map((option, index) => {
          const value = option.id ?? option.label
          const on = selected.includes(value)
          return (
            <button
              key={value}
              type="button"
              data-request-option
              role={question.multiSelect ? 'checkbox' : 'radio'}
              aria-checked={on}
              className="request-option"
              disabled={busy || disabled}
              onClick={() => choose(value)}
            >
              <span className="request-option-key">{index + 1}</span>
              <span className="request-option-text">
                <OptionLabel label={option.label} />
                {option.description ? <small>{option.description}</small> : null}
              </span>
              <span className="request-option-check" aria-hidden="true">
                {on ? <Icon name="check" size={11} /> : null}
              </span>
            </button>
          )
        })}
        {free && !textOnly ? (
          <div className="request-other" data-open={showTyping || undefined}>
            <button
              type="button"
              data-request-option
              className="request-option"
              aria-expanded={showTyping}
              disabled={busy || disabled}
              onClick={toggleTyping}
            >
              <span className="request-option-key">0</span>
              <span className="request-option-text">
                <span className="request-option-label">其他，自己填写</span>
              </span>
              <span className="request-option-check" aria-hidden="true">
                {typing[question.id] === true ? <Icon name="check" size={11} /> : null}
              </span>
            </button>
            {showTyping ? (
              <input
                data-request-input
                className="request-answer-input"
                value={typed[question.id] ?? ''}
                aria-label={`${question.header || '问题'}的自定义回答`}
                placeholder="写下你的回答，Enter 继续"
                disabled={busy || disabled}
                onChange={(event) => {
                  const value = event.target.value
                  setTyped((current) => ({ ...current, [question.id]: value }))
                  if (!question.multiSelect && value.trim()) {
                    setPicked((current) => ({ ...current, [question.id]: [] }))
                  }
                }}
              />
            ) : null}
          </div>
        ) : null}
        {textOnly ? (
          <input
            data-request-input
            className="request-answer-input"
            value={typed[question.id] ?? ''}
            aria-label={question.question}
            placeholder="写下你的回答，Enter 继续"
            disabled={busy || disabled}
            onChange={(event) => setTyped((current) => ({ ...current, [question.id]: event.target.value }))}
            autoFocus
          />
        ) : null}
      </div>
      <div className="request-card-foot">
        <button type="button" className="btn ghost request-skip" disabled={busy || disabled} onClick={skip}>
          跳过 <kbd>Esc</kbd>
        </button>
        <span className="request-card-spacer" />
        <span className="request-card-hint">
          <kbd>1-9</kbd> 选择 · <kbd>↑↓</kbd> 移动 · <kbd>Enter</kbd> 继续
        </span>
        {step > 0 ? (
          <button
            type="button"
            className="btn ghost"
            disabled={busy || disabled}
            onClick={() => {
              cancelAdvance()
              setStep(step - 1)
            }}
          >
            上一题
          </button>
        ) : null}
        {last ? (
          <button
            type="button"
            className="btn primary"
            disabled={busy || disabled || !allAnswered}
            title={allAnswered ? '提交回答' : '还有问题未回答'}
            onClick={submit}
          >
            提交回答 <kbd>↵</kbd>
          </button>
        ) : question.multiSelect || typing[question.id] === true ? (
          <button type="button" className="btn primary" disabled={busy || disabled || !answered(question)} onClick={goOn}>
            下一题
          </button>
        ) : null}
      </div>
    </div>
  )
}

function ApprovalRequestCard({
  item,
  busy,
  disabled,
  onRespond,
  onStop,
  keys
}: {
  item: ApprovalItem
  busy: boolean
  disabled: boolean
  onRespond: (item: RequestItem, decision: ChatDecision, extra?: RespondExtra) => void
  onStop: () => void
  keys: RefObject<RequestKeyHandlers | null>
}) {
  const options = approvalOptions(item)
  const [pickedKey, setPickedKey] = useState(options[0]?.key ?? '')
  const [reason, setReason] = useState('')
  // 提交组合来自统一注册表；按钮提示和键盘入口共用同一份覆盖值。
  const submitShortcut = useKeybindingLabel('submit-form')
  const card = useRef<HTMLDivElement>(null)
  const reasonInput = useRef<HTMLInputElement>(null)
  const current = options.find((option) => option.key === pickedKey) ?? options[0]
  const submit = () => {
    if (!current || busy || disabled) return
    onRespond(item, current.decision, {
      ...(current.choiceId ? { choice: current.choiceId } : {}),
      ...(current.denies && reason.trim() ? { message: reason.trim() } : {})
    })
  }
  const pick = (option: ApprovalOption) => {
    setPickedKey(option.key)
    // 拒绝那一排带原因输入；选中后直接把焦点放进去。
    if (option.denies) requestAnimationFrame(() => reasonInput.current?.focus())
    else requestAnimationFrame(() => card.current?.focus({ preventScroll: true }))
  }

  useLayoutEffect(() => {
    keys.current = {
      digit: (index) => {
        if (disabled) return false
        const option = options[index]
        if (!option) return false
        pick(option)
        return true
      },
      move: (delta) => moveFocus(card, delta),
      escape: () => {
        if (!disabled) onStop()
        return true
      }
    }
    return () => {
      keys.current = null
    }
  })

  return (
    <div
      ref={card}
      className="request-card"
      data-request-card
      tabIndex={-1}
      role="group"
      aria-label={`需要你批准：${item.title}`}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onStop()
          return
        }
        // 配置的提交组合优先；普通 Enter 仍保持原来的提交行为。
        if (matchesKeybindingAction('submit-form', event)) {
          event.preventDefault()
          submit()
          return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault()
          submit()
        }
      }}
    >
      <div className="request-card-head">
        <span className="request-card-badge">需要你批准</span>
        <span className="request-card-tool mono">{toolLabel(item.tool)}</span>
        <span className="request-card-spacer" />
      </div>
      <p className="request-card-title">{item.title}</p>
      {item.detail ? <pre className="request-card-detail">{item.detail}</pre> : null}
      {item.reason ? <p className="request-card-note">原因：{item.reason}</p> : null}
      <div className="request-options" role="radiogroup" aria-label="如何处理这个请求">
        {options.map((option, index) => (
          <div
            key={option.key}
            data-request-option
            role="radio"
            aria-checked={current?.key === option.key}
            tabIndex={option.denies ? -1 : 0}
            className="request-option"
            onClick={() => pick(option)}
            onFocus={() => setPickedKey(option.key)}
          >
            <span className="request-option-key">{index + 1}</span>
            {option.denies ? (
              <input
                ref={reasonInput}
                data-request-input
                className="request-answer-input request-deny-reason"
                aria-label="拒绝并说明原因"
                placeholder="拒绝并说明原因（可选）"
                value={reason}
                disabled={busy || disabled}
                onFocus={() => setPickedKey(option.key)}
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => setReason(event.target.value)}
              />
            ) : (
              <span className="request-option-text">
                <span className="request-option-label">{option.label}</span>
              </span>
            )}
            <span className="request-option-check" aria-hidden="true">
              {current?.key === option.key ? <Icon name="check" size={11} /> : null}
            </span>
          </div>
        ))}
      </div>
      <div className="request-card-foot">
        <span className="request-card-hint">
          <kbd>1-9</kbd> 选择 · <kbd>↑↓</kbd> 移动 · <kbd>Enter</kbd> 提交 · <kbd>Esc</kbd> 停止
        </span>
        <span className="request-card-spacer" />
        <button
          type="button"
          className="btn primary"
          title={submitShortcut ? `${current?.label ?? '提交'}（${submitShortcut}）` : undefined}
          disabled={busy || disabled || !current}
          onClick={submit}
        >
          {current?.label ?? '拒绝'} <kbd>↵</kbd>
        </button>
      </div>
    </div>
  )
}

function PlanRequestCard({
  conversationId,
  draftKey,
  notify,
  item,
  agent,
  modes,
  busy,
  disabled,
  onRespond,
  onStop,
  keys
}: {
  conversationId: string
  draftKey: string
  notify: (message: string) => void
  item: ApprovalItem
  agent: AgentKind
  modes: readonly string[]
  busy: boolean
  disabled: boolean
  onRespond: (item: RequestItem, decision: ChatDecision, extra?: RespondExtra) => void
  onStop: () => void
  keys: RefObject<RequestKeyHandlers | null>
}) {
  const card = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState(() => readAnswer(draftKey).note)
  const [unsaved, setUnsaved] = useState(false)
  useLayoutEffect(() => {
    setUnsaved(!saveAnswer(draftKey, { step: 0, picked: {}, typed: {}, typing: {}, note }))
  }, [draftKey, note])
  // 提交组合来自统一注册表；普通 Enter 仍用于批准执行。
  const submitShortcut = useKeybindingLabel('submit-form')
  const descriptor = agentDescriptor(agent)
  // 计划可以指定执行模式时优先用它；旧 core 没有 runModes 时退回阶段/描述符提供的模式。
  const offered = (item.runModes ?? modes).filter((mode) => isChatPermissionMode(mode))
  const runModes = offered
    .filter((mode) => descriptor.modes[mode] !== undefined)
    .map((mode) => ({
      value: mode,
      label: modeLabel(agent, mode) ?? mode,
      description: descriptor.modes[mode]?.description
    }))
  const [mode, setMode] = useState(runModes.find((each) => each.value === 'auto')?.value ?? runModes[0]?.value ?? '')
  const allow = item.decisions.includes('allow')
    ? 'allow'
    : item.decisions.includes('allowForSession')
      ? 'allowForSession'
      : null
  const detail = item.detail ?? ''
  // 计划正文、标题与步骤摘要都展示当前语言；复制和导出仍取原文，避免把译文当成计划本身。
  const translated = useTranslated(conversationId, `plan:${item.id}`, detail, detail !== '', card)
  const shownDetail = translated.shown
  const steps = planSteps(shownDetail)
  const run = () => {
    if (!allow || busy || disabled) return
    const pickedMode = isChatPermissionMode(mode) ? mode : undefined
    onRespond(item, allow, pickedMode ? { mode: pickedMode } : {})
  }
  const revise = () => {
    if (busy || disabled) return
    onRespond(item, 'deny', note.trim() ? { message: note.trim() } : {})
  }

  useLayoutEffect(() => {
    keys.current = {
      digit: () => false,
      move: (delta) => moveFocus(card, delta),
      escape: () => {
        if (!disabled) onStop()
        return true
      }
    }
    return () => {
      keys.current = null
    }
  })

  return (
    <div
      ref={card}
      className="request-card request-plan"
      data-request-card
      tabIndex={-1}
      role="group"
      aria-label="计划等待确认"
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing) return
        // 在计划正文内展开、复制和打开链接的回车不代表同意执行。
        if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('details')) return
        if (event.key === 'Escape') {
          // 执行方式的菜单打开时，Esc 先关菜单，不要顺手停掉这一轮。
          if (document.querySelector('.select-menu, .agent-picker-menu')) return
          event.preventDefault()
          event.stopPropagation()
          onStop()
          return
        }
        if (matchesKeybindingAction('submit-form', event)) {
          event.preventDefault()
          run()
          return
        }
        if (
          event.key === 'Enter' &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !(event.target instanceof HTMLButtonElement) &&
          // 在退回意见等输入控件里按回车只编辑文字，不能把计划当成已批准执行。
          !(event.target instanceof Element && event.target.closest('input, textarea, select'))
        ) {
          event.preventDefault()
          run()
        }
      }}
    >
      <div className="request-card-head">
        <span className="request-card-badge plan">规划模式</span>
        <span className="request-card-spacer" />
        {translated.foreign ? (
          <TranslateButton translated={translated} what="这份计划" className="btn small ghost translate-action" />
        ) : null}
        {runModes.length ? (
          <SelectChip
            value={mode}
            options={runModes}
            onChange={setMode}
            ariaLabel="计划执行方式"
            disabled={busy || disabled}
          />
        ) : null}
      </div>
      {unsaved ? <span role="status">修改意见未保存，请在离开前复制。</span> : null}
      <h3 className="request-plan-title">{planTitle(shownDetail, item.title)}</h3>
      {steps.length ? (
        <ol className="request-plan-steps">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
      {detail ? (
        <details className="request-plan-detail">
          <summary>完整计划</summary>
          <CopyButton text={detail} label="复制全文" className="btn small ghost" />
          <button type="button" className="btn small ghost" onClick={() => exportMarkdown('plan.md', detail)}>
            导出计划
          </button>
          <div className="request-plan-body">
            <Markdown text={shownDetail} fold={false} />
          </div>
        </details>
      ) : null}
      <input
        data-request-input
        className="request-answer-input"
        value={note}
        aria-label="退回时告诉 Agent 怎么改"
        placeholder="退回时告诉 Agent 怎么改（可选）"
        disabled={busy || disabled}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className="request-card-foot">
        <button type="button" className="btn ghost" disabled={busy || disabled} onClick={onStop}>
          停止 <kbd>Esc</kbd>
        </button>
        <span className="request-card-spacer" />
        <button type="button" className="btn ghost" disabled={busy || disabled || !item.decisions.includes('deny')} onClick={revise}>
          继续讨论
        </button>
        <button
          type="button"
          className="btn primary"
          title={submitShortcut ? `${runModes.length ? '开始执行' : '批准执行'}（${submitShortcut}）` : undefined}
          disabled={busy || disabled || !allow}
          onClick={run}
        >
          {runModes.length ? '开始执行' : '批准执行'} <kbd>↵</kbd>
        </button>
      </div>
    </div>
  )
}

function requestTabLabel(item: RequestItem): string {
  if (item.kind === 'question') {
    const header = item.questions[0]?.header
    return header ? `提问 · ${header}` : '提问'
  }
  if (isPlanApproval(item)) return '计划确认'
  return item.title ? `${toolLabel(item.tool)} · ${item.title}` : toolLabel(item.tool)
}

/**
 * 等待用户处理的请求，停在输入框上方：同一时刻只显示一个，多个请求用标签页和计数切换。
 * 输入框仍然可用：审批可以直接用一条消息拒绝并改变方向，问题仍需在这里回答。
 * 键盘由文档监听统一接管，焦点离开卡片也能按数字回答。
 */
export function RequestDock({
  conversationId,
  items,
  agent,
  rpc,
  modes,
  activeKey,
  onActiveKey,
  onStop,
  notify,
  contexts,
  enabled = true
}: {
  conversationId: string
  items: readonly RequestItem[]
  agent: AgentKind
  rpc: RpcConnection | null
  modes: readonly string[]
  activeKey: string | null
  onActiveKey: (key: string) => void
  onStop: () => void
  notify: (message: string) => void
  /** 每个待处理请求前 Agent 写的上文，按请求条目 id 索引。 */
  contexts?: ReadonlyMap<string, RequestContext>
  enabled?: boolean
}) {
  const dock = useRef<HTMLDivElement>(null)
  const keys = useRef<RequestKeyHandlers | null>(null)
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [viewerItemId, setViewerItemId] = useState<string | null>(null)
  // 同一个请求只自动展开一次阅读窗口；用户关掉后仍可从卡片上的“查看全文”再打开。
  const autoOpened = useRef<Set<string>>(new Set())
  const shown = items.find((item) => item.id === activeKey) ?? items[0]
  const at = shown ? items.indexOf(shown) : 0
  const shownContext = shown?.kind === 'question' ? (contexts?.get(shown.id) ?? null) : null
  const viewerOpen = viewerItemId !== null && shown?.id === viewerItemId && shownContext !== null

  const closeViewer = useCallback(() => {
    setViewerItemId(null)
    // 读完回到问题卡片，焦点直接落在卡片上。
    requestAnimationFrame(() => {
      dock.current?.querySelector<HTMLElement>('[data-request-card]')?.focus({ preventScroll: true })
    })
  }, [])

  // 问题到来且前面有一份设计/说明时，先把全文窗口摆出来，而不是只给确认卡片。
  // 查找、交接等占着界面时不弹；等它们关闭后补开一次。
  useEffect(() => {
    if (!shown) return
    if (viewerItemId !== null && viewerItemId !== shown.id) setViewerItemId(null)
    if (!enabled) return
    if (shown.kind !== 'question' || !shownContext?.substantial) return
    if (autoOpened.current.has(shown.requestId)) return
    autoOpened.current.add(shown.requestId)
    setViewerItemId(shown.id)
  }, [shown?.id, shown?.requestId, shown?.kind, shownContext, viewerItemId, enabled])

  const respond = async (item: RequestItem, decision: ChatDecision, extra: RespondExtra = {}) => {
    if (!rpc || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await rpc.call('conversations.respond', {
        id: conversationId,
        requestId: item.requestId,
        decision,
        ...extra
      })
      clearAnswer(answerKey(conversationId, item))
    } catch (error) {
      notify(`回答失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // 请求出现或切换时把焦点交给卡片；输入框可见时也让卡片先获得焦点，
  // 但用户正在输入框或别处写字时不打断。
  useEffect(() => {
    // 阅读窗口打开时焦点归它，卡片不要抢回去。
    if (viewerOpen) return
    const active = document.activeElement
    const inComposer = active instanceof Element && active.closest('.composer') !== null
    const writing =
      (active instanceof HTMLTextAreaElement && active.value !== '') ||
      (active instanceof HTMLElement && active.isContentEditable && active.textContent !== '')
    // 用户正在输入框或别处写字时不要把焦点抢到卡片；输入框可见后这条尤其重要。
    if (writing) return
    if (active !== null && active !== document.body && !inComposer && !dock.current?.contains(active)) return
    const frame = requestAnimationFrame(() => {
      dock.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      const card = dock.current?.querySelector<HTMLElement>('[data-request-card]')
      // 问题卡片可能已经把焦点放到第一个选项，不要再抢回卡片本身。
      if (card && !card.contains(document.activeElement)) card.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [activeKey, items.length, viewerOpen])

  // 文档级键盘：数字在焦点离开卡片时仍能作答，方向键移动选项，左右切换请求。
  useEffect(() => {
    if (!enabled || !shown || viewerOpen) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[role="dialog"], [role="menu"], [role="listbox"], .select-menu, .agent-picker-menu, .composer-menu, .explorer-editor-host, .xterm, .real-terminal-manager')) return
      if (event.key === 'Escape') {
        // 卡片自己处理的 Esc 已阻止冒泡；到这里说明焦点在卡片外，仍按当前请求处理。
        if (document.querySelector('.select-menu, .agent-picker-menu')) return
        event.preventDefault()
        if (!keys.current?.escape()) onStop()
        return
      }
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return
      if (event.key === '0') {
        if (keys.current?.zero?.()) event.preventDefault()
        return
      }
      if (/^[1-9]$/.test(event.key)) {
        if (keys.current?.digit(Number(event.key) - 1)) event.preventDefault()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (keys.current?.move(event.key === 'ArrowDown' ? 1 : -1)) event.preventDefault()
        return
      }
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && items.length > 1) {
        const next = items[(at + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length]
        if (next) {
          event.preventDefault()
          onActiveKey(next.id)
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [enabled, shown, at, items, onActiveKey, onStop, viewerOpen])

  if (!shown) return null

  return (
    <>
      <div className="request-dock" ref={dock} aria-label="等待你处理的请求">
        {items.length > 1 ? (
          <div className="request-dock-tabs" role="tablist" aria-label="等待你处理的请求">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item === shown}
                className="request-dock-tab"
                onClick={() => onActiveKey(item.id)}
              >
                {requestTabLabel(item)}
              </button>
            ))}
            <span className="request-dock-count">
              {at + 1} / {items.length}
            </span>
          </div>
        ) : null}
        {shown.kind === 'question' ? (
          <QuestionRequestCard
            key={answerKey(conversationId, shown)}
            draftKey={answerKey(conversationId, shown)}
            item={shown}
            busy={busy}
            disabled={!rpc}
            context={shownContext}
            onViewContext={() => setViewerItemId(shown.id)}
            onRespond={(item, decision, extra) => void respond(item, decision, extra)}
            keys={keys}
          />
        ) : isPlanApproval(shown) ? (
          <PlanRequestCard
            key={answerKey(conversationId, shown)}
            conversationId={conversationId}
            draftKey={answerKey(conversationId, shown)}
            notify={notify}
            item={shown}
            agent={agent}
            modes={modes}
            busy={busy}
            disabled={!rpc}
            onRespond={(item, decision, extra) => void respond(item, decision, extra)}
            onStop={onStop}
            keys={keys}
          />
        ) : (
          <ApprovalRequestCard
            key={shown.id}
            item={shown}
            busy={busy}
            disabled={!rpc}
            onRespond={(item, decision, extra) => void respond(item, decision, extra)}
            onStop={onStop}
            keys={keys}
          />
        )}
      </div>
      {viewerOpen && shownContext && shown.kind === 'question' ? (
        <RequestContextViewer
          context={shownContext}
          question={shown.questions[0]?.question}
          onClose={closeViewer}
        />
      ) : null}
    </>
  )
}

/** 对话记录里仍等待的那一行，指向下方输入框上方的请求卡片。 */
export function RequestWaitingLine({ item, onOpen }: { item: RequestItem; onOpen?: (id: string) => void }) {
  const what = item.kind === 'question'
    ? '等待你回答'
    : isPlanApproval(item)
      ? '计划等待确认'
      : '等待你批准'
  const text = item.kind === 'question'
    ? item.questions[0]?.question ?? ''
    : isPlanApproval(item)
      ? planTitle(item.detail ?? '', item.title)
      : `${toolLabel(item.tool)} ${item.title}`
  const content = (
    <>
      <span className="status warn">{what}</span>
      <span className="real-text">{text}</span>
      <span className="request-waiting-hint">在下方处理</span>
    </>
  )
  return onOpen ? (
    <button type="button" className="real-line request-waiting" data-find-id={item.id} onClick={() => onOpen(item.id)}>
      {content}
    </button>
  ) : (
    <div className="real-line request-waiting" data-find-id={item.id}>
      {content}
    </div>
  )
}

/** 已处理的请求留在对话里，写清当时选了什么、答了什么，而不是只写“已处理”。 */
export function RequestReceipt({ item, agent }: { item: RequestItem; agent: AgentKind }) {
  if (item.kind === 'question') {
    const settled = item.resolution === 'answered'
    const rows = questionReceiptRows(item)
    const summary = rows.length === 1 ? rows[0]?.answers.map((answer) => answer.text).join(' / ') : ''
    const label = settled ? '已回答' : '已跳过'
    return (
      <details className="request-receipt request-ask-receipt" data-find-id={item.id}>
        <summary className="request-receipt-summary">
          <span className={`status ${settled ? 'ok' : 'neutral'}`}>{label}</span>
          {summary ? <span className="real-text">{summary}</span> : null}
          {rows.length > 1 ? <span className="request-receipt-count">{rows.length} 个问题</span> : null}
        </summary>
        <div className="request-receipt-rows">
          {rows.map((row) => (
            <div className="request-receipt-row" key={row.id}>
              <div className="request-receipt-question">
                {row.header ? <span className="request-receipt-chip">{row.header}</span> : null}
                {row.question}
              </div>
              {row.answers.length ? (
                <div className="request-receipt-answers">
                  {row.answers.map((answer, index) => (
                    <span className="request-receipt-answer" data-typed={answer.typed || undefined} key={`${answer.typed}:${answer.text}:${index}`}>
                      {answer.text}
                      {answer.typed ? <span className="request-receipt-typed">自定义</span> : null}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="request-receipt-none">未选择选项</span>
              )}
            </div>
          ))}
        </div>
      </details>
    )
  }
  if (isPlanApproval(item)) {
    const state = planReceipt(item, agent) ?? { tone: 'neutral' as const, label: '已处理' }
    const title = planTitle(item.detail ?? '', item.title)
    return (
      <div className="request-receipt request-plan-receipt" data-find-id={item.id}>
        <div className="real-line">
          <span className={`status ${state.tone}`}>{state.label}</span>
          <span className="real-text">{title}</span>
        </div>
        {item.detail ? (
          <details className="request-plan-detail">
            <summary>计划</summary>
            <pre>{item.detail}</pre>
          </details>
        ) : null}
      </div>
    )
  }
  const state = approvalReceipt(item) ?? { tone: 'neutral' as const, label: '已处理' }
  return (
    <div className="real-line" data-find-id={item.id}>
      <span className={`status ${state.tone}`}>{state.label}</span>
      <span className="real-text">
        {toolLabel(item.tool)} {item.title}
      </span>
    </div>
  )
}
