import { useEffect, useRef, useState, type ReactNode } from 'react'
import { agentDescriptor, CHAT_PERMISSION_MODES, type AppEnvironment, type ChatItem, type ChatModel } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Markdown } from '../ui/Markdown'
import { SelectChip } from '../ui/SelectChip'
import { toolIcon, toolLabel, toolStatusLabel } from '../ui/tool-label'
import { useShell } from '../app/store'
import { RunConfigEditor } from './RunConfigEditor'
import { ComposerImages, IMAGE_ACCEPT, imageFilesOf, uploadImages, useComposerImages } from './ComposerImages'

const decisionLabel: Record<string, string> = {
  allow: '允许一次',
  allowForSession: '本会话允许',
  deny: '拒绝'
}

type ApprovalItem = Extract<ChatItem, { kind: 'approval' }>
type QuestionItem = Extract<ChatItem, { kind: 'question' }>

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
    if (question.freeTextField && text) {
      return selected.length ? [...selected, text] : [text]
    }
    return text ? [...selected, text] : selected
  }
  const answered = (question: (typeof item.questions)[number]) => answerOf(question).length > 0
  const allAnswered = item.questions.every(answered)

  const submit = () => {
    const answers = Object.fromEntries(
      item.questions.map((question) => {
        const text = typed[question.id]?.trim()
        const selected = picked[question.id] ?? []
        if (typeof question.freeTextField === 'string' && text) {
          return [question.freeTextField, selected.length ? [...selected, text] : [text]]
        }
        return [question.id, answerOf(question)]
      })
    )
    void respond(item.requestId, 'allow', { answers })
  }

  return (
    <div className="ask-flow">
      {item.questions.map((question, index) => {
        const selected = picked[question.id] ?? []
        const last = index === item.questions.length - 1
        return (
          <div key={question.id} className={`ask-card ask-step${index === 0 ? ' ask-first' : ''}`}>
            <div className="ask-head">
              <span className="ask-step-num">{index + 1}</span>
              <span className="ask-q-title">{question.header}</span>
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
                    onClick={() =>
                      setPicked((current) => {
                        const had = current[question.id] ?? []
                        const next = question.multiSelect
                          ? had.includes(value)
                            ? had.filter((each) => each !== value)
                            : [...had, value]
                          : [value]
                        return { ...current, [question.id]: next }
                      })
                    }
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
                  onChange={(event) => setTyped((current) => ({ ...current, [question.id]: event.target.value }))}
                  aria-label={`${question.header}的自定义回答`}
                  placeholder="或者自己写一个回答…"
                />
              </div>
            ) : null}
            {last ? (
              <div className="ask-submit">
                <span className="ask-submit-hint">{allAnswered ? '全部已回答，可以提交' : '还有问题未回答'}</span>
                <button type="button" className="btn primary" disabled={!allAnswered} onClick={submit}>
                  提交回答
                </button>
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

function ToolRun({ items }: { items: ToolItem[] }) {
  if (items.length <= 2) return <>{items.map((item) => <ItemView key={item.stageId + ':' + item.id} item={item} />)}</>
  const failed = items.filter((item) => item.status === 'failed').length
  const running = items.some((item) => item.status === 'running')
  return (
    <details className="tool-run">
      <summary>
        <span className="tool-run-label">过程</span>
        <span>{items.length} 个步骤</span>
        {running ? <span className="status warn">运行中</span> : null}
        {failed ? <span className="status bad">{failed} 个失败</span> : null}
      </summary>
      <div className="tool-run-list">
        {items.map((item) => <ItemView key={item.stageId + ':' + item.id} item={item} />)}
      </div>
    </details>
  )
}

function renderItems(items: ChatItem[]): ReactNode[] {
  const blocks: ReactNode[] = []
  let tools: ToolItem[] = []
  const flush = () => {
    if (!tools.length) return
    blocks.push(<ToolRun key={'run:' + tools[0]?.stageId + ':' + tools[0]?.id} items={tools} />)
    tools = []
  }
  for (const item of items) {
    if (item.kind === 'tool') tools.push(item)
    else {
      flush()
      blocks.push(<ItemView key={item.stageId + ':' + item.id + ':' + item.revision} item={item} />)
    }
  }
  flush()
  return blocks
}

function ItemView({ item }: { item: ChatItem }) {
  if (item.kind === 'user') return <div className="msg-user">{item.text}</div>
  if (item.kind === 'assistant') return <div className="reply real-reply markdown"><Markdown text={item.text} /></div>
  if (item.kind === 'reasoning') {
    return (
      <details className="real-reasoning">
        <summary>{item.streaming ? '正在思考…' : '思考'}</summary>
        <div>{item.text}</div>
      </details>
    )
  }
  if (item.kind === 'tool') {
    return (
      <div className="real-tool-wrap">
        <div className="real-tool" title={item.name}>
          <Icon name={toolIcon(item.name)} size={12} />
          <span className="tool-name">{toolLabel(item.name)}</span>
          <span className="real-text">{item.title}</span>
          <span className={`status ${item.status === 'failed' ? 'bad' : item.status === 'running' ? 'warn' : 'ok'}`}>
            {toolStatusLabel(item.status)}
          </span>
        </div>
        {item.output && item.status !== 'running' ? (
          <details className="tool-output">
            <summary>输出</summary>
            <pre>{item.output}</pre>
          </details>
        ) : null}
        {item.images?.map((image) => (
          <AttachmentImage key={image.id} id={image.id} alt={item.title} />
        ))}
      </div>
    )
  }
  if (item.kind === 'approval') {
    return item.tool === 'ExitPlanMode' ? <PlanApprovalCard item={item} /> : <ApprovalCard item={item} />
  }
  if (item.kind === 'question') return <QuestionCards item={item} />
  if (item.kind === 'turn') {
    return (
      <div className="real-turn">
        <span className="mono">
          {item.state === 'completed' ? '本轮完成' : item.state === 'failed' ? '本轮失败' : '本轮中断'}
        </span>
      </div>
    )
  }
  return null
}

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
  const notify = useShell((state) => state.notify)
  const [environment, setEnvironment] = useState<AppEnvironment | null>(null)
  const [trustHash, setTrustHash] = useState<string | null>(null)
  const [suggestion, setSuggestion] = useState<{ dev: string; url: string | null } | null>(null)
  const [editingConfig, setEditingConfig] = useState(false)
  const [models, setModels] = useState<ChatModel[]>([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [dragging, setDragging] = useState(false)
  // 与 sending 同步的同步闸门：连按 Enter 时在 re-render 前也能挡住第二次发送。
  const sendingRef = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const { images, addFiles, remove: removeImage, clear: clearImages } = useComposerImages(notify)
  const scroll = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const lastHeight = useRef(0)
  const items = activeId ? (itemsByConversation[activeId] ?? []) : []
  const hasEarlier = Boolean(activeId && pages[activeId]?.before)
  const conversation = conversations.find((each) => each.id === activeId)
  useEffect(() => {
    if (!rpc || !conversation) return
    let disposed = false
    void rpc
      .call('conversations.chatCatalog', { agent: conversation.agent })
      .then((catalog) => {
        if (!disposed) setModels(catalog?.models ?? [])
      })
      .catch(() => {
        if (!disposed) setModels([])
      })
    return () => {
      disposed = true
    }
  }, [rpc, conversation?.agent])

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

  // 切换聊天时关闭编辑器，避免把上一个项目的配置显示在当前项目下。
  useEffect(() => {
    setEditingConfig(false)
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

  const pinToBottom = (smooth = false) => {
    const element = scroll.current
    if (!element) return
    element.scrollTo({ top: element.scrollHeight, ...(smooth ? { behavior: 'smooth' as const } : {}) })
    lastHeight.current = element.scrollHeight
  }

  const toBottom = () => {
    stickToBottom.current = true
    pinToBottom(true)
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
    void (async () => {
      try {
        // 发送时才上传，上传期间发送按钮禁用；成功后附件 id 随消息一起提交。
        const imageIds = images.length ? await uploadImages(rpc, images) : []
        await rpc.call('conversations.send', {
          id: conversationId,
          text: body,
          ...(imageIds.length ? { images: imageIds } : {})
        })
        // 上传期间用户可能已经输入了新草稿；只在内容未变时清空，避免误删新输入。
        setText((current) => (current === draft ? '' : current))
        clearImages()
      } catch (error) {
        // 失败时保留文字和图片供重试；已上传但未引用的附件由 core 定期清理。
        notify(`发送失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        sendingRef.current = false
        setSending(false)
      }
    })()
  }

  useEffect(() => {
    stickToBottom.current = true
    pinToBottom()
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
              <div className="thread-empty-mark"><Icon name="spark" size={16} /></div>
              <h2>让 Agent 开始</h2>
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
          {renderItems(items)}
        </div>
      </div>

      <button type="button" className="back-to-latest" onClick={toBottom}>
        <Icon name="down" size={12} />
        回到最新
      </button>

      <div className="env-bar">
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
            const files = [...(event.dataTransfer?.files ?? [])]
            if (!files.length) return
            event.preventDefault()
            if (sending) return
            addFiles(files)
          }}
        >
          <ComposerImages images={images} disabled={sending} onRemove={removeImage} />
          <textarea
            rows={2}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                take()
              }
            }}
            onPaste={(event) => {
              if (sending) return
              const files = imageFilesOf(event.clipboardData)
              if (!files.length) return
              event.preventDefault()
              addFiles(files)
            }}
            placeholder="继续让 Agent 改，或输入 / 查看命令"
            aria-label="继续这个聊天"
          />
          <div className="composer-bar">
            <button type="button" className="tool-btn" onClick={() => setText((value) => `${value}@`)}>
              @ 提及
            </button>
            <button type="button" className="tool-btn" onClick={() => setText((value) => `${value}/`)}>
              / 命令
            </button>
            <button
              type="button"
              className="tool-btn"
              title="添加图片"
              onClick={() => fileInput.current?.click()}
              disabled={sending}
            >
              <Icon name="plus" size={11} />
              图片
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
            <span className="composer-hint">Enter 发送 · Shift+Enter 换行</span>
            <span className="grow" />
            <span className="select-chip">{agentDescriptor(conversation?.agent ?? 'claude').label}</span>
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
                className="send"
                aria-label={sending ? '正在发送' : '发送'}
                onClick={take}
                disabled={sending || (!text.trim() && !images.length)}
              >
                <Icon name="send" size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
