import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  AGENT_CALL_NOT_STARTED,
  agentDescriptor,
  formatTokens,
  subagentBrief,
  type AgentCall,
  type AgentCallResumeCheck,
  type ChatItem,
  type RpcConnection
} from '@antumi/protocol'
import { AgentMark } from '../ui/AgentMark'
import { AttachmentImage } from '../ui/AttachmentImage'
import { Icon } from '../ui/Icon'
import {
  callElapsed,
  callStateLabel,
  callTone,
  cancelGate,
  childConversationOpenable,
  formatDuration,
  resumeBlockerReason,
  resumeGate,
  timestampLabel,
  waitingReason
} from './delegation-detail'
import './delegation-detail.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

// 与确认框、图片查看器同一套焦点规则：Tab 在面板内循环，Esc 关闭，关闭后焦点回到触发卡片。
const FOCUSABLE = 'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex="0"]'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 原生子 Agent 的停止入口：单独停止、随父回合停止，或没有可用入口。 */
export type SubagentStopControl =
  | { kind: 'subagent'; label: string; detail: string }
  | { kind: 'parent'; label: string; detail: string }
  | { kind: 'none'; reason: string }

/**
 * 原生子 Agent 能提供哪种停止入口，只看 core 给出的记录，不按 Agent 名字猜。
 *
 * - `stoppable` 由 core 在确知能单独停止时写入：Claude 的后台 Task/Agent 对应
 *   `stop_task`（task_started 提供 task_id），走 conversations.stopBackground；
 * - 其余仍在运行的子 Agent 只能随父回合停止（Claude 的 interrupt / Codex 的
 *   turn/interrupt）：Codex app-server 没有面向客户端的单子 Agent 停止请求，
 *   即使是运行中的 spawnAgent 也只有 `closeAgent` 这个模型工具，Antumi 不能代发；
 * - Claude 的后台子 Agent 不会随父回合停止（initialize 的 perTaskStopAffordance 让它们
 *   继续运行），没有 stoppable 时只能如实说明无法从这里停止；
 * - 父回合已结束时没有可用的单独接口，面板如实说明，不放一个点不动的假按钮。
 */
export function subagentStopControl(
  tool: Pick<ToolItem, 'status' | 'stoppable' | 'background'>,
  turnLive: boolean
): SubagentStopControl {
  if (tool.status !== 'running') {
    return { kind: 'none', reason: '这个子 Agent 已经结束，不能停止。' }
  }
  if (tool.stoppable === true) {
    return {
      kind: 'subagent',
      label: '停止这个子 Agent',
      detail: '只停止这个子 Agent；父回合和其他子 Agent 会继续。'
    }
  }
  // 后台子 Agent 会跨过父回合继续跑；停止父回合不是它的停止入口，不能给假承诺。
  if (tool.background === true) {
    return {
      kind: 'none',
      reason: '这个子 Agent 在后台运行；当前 core 没有单独停止接口，停止父回合也不会结束它。'
    }
  }
  if (turnLive) {
    return {
      kind: 'parent',
      label: '停止父回合',
      detail: '停止父回合会停止全部子 Agent（包括这个）。已经在后台运行的子 Agent 可能继续；当前 Agent 没有提供单独停止接口。'
    }
  }
  return {
    kind: 'none',
    reason: '这个子 Agent 仍在运行，但当前 core 没有提供单独停止接口；父回合已结束，无法从这里停止它。'
  }
}

/**
 * 委派详情的共用弹层。
 * 只负责遮罩、键盘和排版；具体是 AgentCall 还是原生子 Agent，由调用方决定正文。
 */
export function DetailSheet({
  kicker,
  title,
  subtitle,
  onClose,
  children,
  footer
}: {
  /** 面板顶部的小标题，说明这是哪一类记录。 */
  kicker: string
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  const titleId = useId()
  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const trigger = document.activeElement
    panel.current?.focus()
    // 关闭时若触发卡片还在，把键盘焦点还回去；会话被切走时卡片已卸载，留在原处即可。
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [])

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const dialog = panel.current
    if (!dialog) return
    const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (element) => element.getClientRects().length > 0
    )
    const first = items[0]
    const last = items.at(-1)
    if (!first || !last) {
      event.preventDefault()
      dialog.focus()
      return
    }
    const active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === dialog) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === dialog) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      className="delegation-sheet-backdrop"
      onMouseDown={(event) => {
        // 只在遮罩本身按下时关闭；在正文里拖选文字不会误关。
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panel}
        className="delegation-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="delegation-sheet-head">
          <div className="delegation-sheet-heading">
            <span className="delegation-sheet-kicker">{kicker}</span>
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button type="button" className="delegation-sheet-close" aria-label="关闭详情" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="delegation-sheet-body">{children}</div>
        {footer ? <footer className="delegation-sheet-footer">{footer}</footer> : null}
      </div>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

/**
 * 一次 AgentCall 的完整记录。
 * 数据全部来自 core 的 AgentCall：指令、结果、错误、时间、工作区、尝试和子会话；
 * 取消由 agentCalls.cancel 完成，继续先向 agentCalls.resumeCheck 确认条件。
 */
export function DelegationDetailSheet({
  call,
  features,
  rpc,
  now,
  onClose,
  onOpenConversation
}: {
  call: AgentCall
  features: readonly string[]
  rpc: RpcConnection
  /** 每秒推进一次，只用于进行中调用的用时。 */
  now: number
  onClose: () => void
  /** 打开 core 记录的子会话；失败时由本面板显示原因。 */
  onOpenConversation: (call: AgentCall) => Promise<void>
}) {
  const [actionError, setActionError] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const [opening, setOpening] = useState(false)
  const [check, setCheck] = useState<AgentCallResumeCheck | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [resuming, setResuming] = useState(false)

  const gate = resumeGate(call, features)
  const cancel = cancelGate(call)
  const childOpenable = childConversationOpenable(call)
  const wantsResume = call.state === 'failed' || call.state === 'cancelled'
  const waiting = waitingReason(call.waiting)

  // core 的二次检查包含额度、子会话是否还在等本机无法可靠判断的条件。
  // 只在协议层允许继续时请求，状态或尝试次数变化后重新检查。
  useEffect(() => {
    if (gate.kind !== 'ready') {
      setCheck(null)
      setCheckError(null)
      return
    }
    let disposed = false
    setCheck(null)
    setCheckError(null)
    void rpc
      .call('agentCalls.resumeCheck', { id: call.parentId, callId: call.id })
      .then((next) => {
        if (!disposed) setCheck(next)
      })
      .catch((error) => {
        if (!disposed) setCheckError(`无法确认继续条件：${errorText(error)}`)
      })
    return () => {
      disposed = true
    }
  }, [rpc, call.parentId, call.id, call.state, call.attempt, call.endedAt, gate.kind])

  const cancelCall = async () => {
    if (cancelling) return
    setCancelling(true)
    setActionError(null)
    try {
      // 成功后 core 会推送 agentCalls.changed，父组件用最新记录重绘本面板。
      await rpc.call('agentCalls.cancel', { id: call.parentId, callId: call.id })
    } catch (error) {
      setActionError(`取消失败：${errorText(error)}`)
    } finally {
      setCancelling(false)
    }
  }

  const openChild = async () => {
    if (opening) return
    setOpening(true)
    setActionError(null)
    try {
      await onOpenConversation(call)
      onClose()
    } catch (error) {
      setActionError(`打开子会话失败：${errorText(error)}`)
    } finally {
      setOpening(false)
    }
  }

  const resumeCall = async () => {
    if (resuming || !check || check.blocker) return
    setResuming(true)
    setActionError(null)
    try {
      await rpc.call('agentCalls.resume', {
        id: call.parentId,
        callId: call.id,
        ...(note.trim() ? { note: note.trim() } : {})
      })
      setNote('')
    } catch (error) {
      setActionError(`继续失败：${errorText(error)}`)
    } finally {
      setResuming(false)
    }
  }

  const tone = callTone(call.state)
  const childNote =
    call.state === 'queued' || call.state === 'starting'
      ? '成员启动后才能打开子会话。'
      : call.error === AGENT_CALL_NOT_STARTED
        ? '成员启动中断，没有创建子会话。'
        : '子会话记录不可用。'

  return (
    <DetailSheet
      kicker="委派执行"
      title={call.profile.name}
      subtitle={`${agentDescriptor(call.profile.agent).label} · ${callStateLabel(call.state)}`}
      onClose={onClose}
      footer={
        <>
          {actionError ? (
            <div className="delegation-detail-error delegation-sheet-error" role="alert">
              {actionError}
            </div>
          ) : null}
          <button type="button" className="btn small ghost" onClick={onClose}>
            关闭
          </button>
          {cancel.kind === 'ready' ? (
            <button
              type="button"
              className="btn small delegation-danger"
              disabled={cancelling}
              onClick={() => void cancelCall()}
            >
              {cancelling ? '正在停止…' : '停止委派'}
            </button>
          ) : null}
        </>
      }
    >
      <dl className="delegation-detail-facts">
        <Fact label="状态">
          <span className={`delegation-detail-pill tone-${tone}`}>{callStateLabel(call.state)}</span>
        </Fact>
        <Fact label="执行者">
          <span className="delegation-detail-agent">
            <AgentMark agent={call.profile.agent} size={11} />
            {agentDescriptor(call.profile.agent).label}
          </span>
        </Fact>
        <Fact label="尝试">第 {call.attempt + 1} 次</Fact>
        <Fact label="派发时间">{timestampLabel(call.createdAt)}</Fact>
        <Fact label="用时">
          <span className="mono">{callElapsed(call, now)}</span>
        </Fact>
        {call.endedAt ? <Fact label="结束时间">{timestampLabel(call.endedAt)}</Fact> : null}
        <Fact label="权限">
          {call.permissionMode}
          {call.readOnly ? ' · 只读' : ''}
        </Fact>
        {call.ref ? <Fact label="引用">{call.ref}</Fact> : null}
      </dl>

      {waiting ? <p className="delegation-detail-note">排队原因：{waiting}</p> : null}

      <section className="delegation-detail-section">
        <h3>指令</h3>
        <p className="delegation-detail-instruction">{call.instruction}</p>
      </section>

      {call.error ? (
        <section className="delegation-detail-section">
          <h3>错误</h3>
          <p className="delegation-detail-error" role="status">
            {call.error}
          </p>
        </section>
      ) : null}

      {call.result ? (
        <section className="delegation-detail-section">
          <h3>结果</h3>
          <pre className="delegation-detail-result">{call.result}</pre>
        </section>
      ) : call.state !== 'completed' && call.state !== 'failed' ? (
        <p className="delegation-detail-note">
          {call.state === 'awaiting' ? '成员正在等待你的回答。' : '成员还没有返回结果。'}
        </p>
      ) : null}

      <section className="delegation-detail-section">
        <h3>工作区</h3>
        {call.workspace === 'worktree' && call.worktree ? (
          <dl className="delegation-detail-facts">
            <Fact label="类型">独立 worktree</Fact>
            <Fact label="分支">
              <span className="mono">{call.worktree.branch}</span>
            </Fact>
            <Fact label="目录">
              <span className="mono">{call.worktree.dir}</span>
            </Fact>
            <Fact label="阶段">{call.worktree.stage === 'setup' ? '准备中' : '就绪'}</Fact>
            {call.worktree.outcome ? (
              <>
                <Fact label="提交">
                  {call.worktree.outcome.commits === null ? '未知' : `${call.worktree.outcome.commits} 个`}
                </Fact>
                <Fact label="未提交变更">
                  {call.worktree.outcome.changes === null ? '未知' : `${call.worktree.outcome.changes} 个文件`}
                </Fact>
              </>
            ) : null}
          </dl>
        ) : (
          <dl className="delegation-detail-facts">
            <Fact label="类型">与主会话共享目录</Fact>
          </dl>
        )}
        {call.worktree?.removed ? (
          <p className="delegation-detail-note">用户已清理这个 worktree；分支和提交仍然保留。</p>
        ) : null}
        {call.worktree?.setupFailures.length ? (
          <p className="delegation-detail-warn">初始化失败：{call.worktree.setupFailures.join('；')}</p>
        ) : null}
        {call.worktree?.outcome?.error ? (
          <p className="delegation-detail-warn">读取 worktree 结果失败：{call.worktree.outcome.error}</p>
        ) : null}
        {call.scope?.length ? (
          <div className="delegation-detail-scope">
            <span className="delegation-detail-label">可编辑范围</span>
            <ul>
              {call.scope.map((dir) => (
                <li key={dir} className="mono">
                  {dir}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {call.attempt > 0 || call.resumedFrom ? (
        <section className="delegation-detail-section">
          <h3>尝试历史</h3>
          <p className="delegation-detail-note">当前是第 {call.attempt + 1} 次尝试。</p>
          {call.resumedFrom ? (
            <div className="delegation-detail-history">
              <p>
                上次于 {call.resumedFrom.endedAt ? timestampLabel(call.resumedFrom.endedAt) : '未知时间'}
                {call.resumedFrom.state === 'failed' ? '失败' : '取消'}
                {call.resumedFrom.error ? `：${call.resumedFrom.error}` : '。'}
              </p>
              {call.resumedFrom.redirected ? <p>这次停止来自用户改向，不计入继续次数。</p> : null}
              {call.resumedFrom.turnsSince > 0 ? (
                <p>主会话在这之后又进行了 {call.resumedFrom.turnsSince} 轮。</p>
              ) : null}
              {call.resumedFrom.note ? <p>继续时补充：{call.resumedFrom.note}</p> : null}
            </div>
          ) : null}
          {call.redirects ? <p className="delegation-detail-note">其中 {call.redirects} 次由用户改向。</p> : null}
        </section>
      ) : null}

      <section className="delegation-detail-section">
        <h3>子会话</h3>
        {childOpenable ? (
          <button type="button" className="btn small" disabled={opening} onClick={() => void openChild()}>
            {opening ? '正在打开…' : '打开子会话'}
          </button>
        ) : (
          <p className="delegation-detail-note">{childNote}</p>
        )}
      </section>

      {gate.kind === 'ready' ? (
        <section className="delegation-detail-section delegation-detail-resume">
          <h3>继续执行</h3>
          {checkError ? (
            <p className="delegation-detail-error">{checkError}</p>
          ) : check === null ? (
            <p className="delegation-detail-note">正在检查继续条件…</p>
          ) : check.blocker ? (
            <p className="delegation-detail-warn">{resumeBlockerReason(check.blocker)}</p>
          ) : (
            <>
              {check.turnsSince > 0 ? (
                <p className="delegation-detail-warn">
                  主会话在这之后又进行了 {check.turnsSince} 轮，继续前请确认上下文仍然适用。
                </p>
              ) : null}
              {check.redoneBy ? (
                <p className="delegation-detail-warn">之后已有一次相同指令的委派完成，继续原委派可能重复工作。</p>
              ) : null}
              <label className="delegation-detail-note-label">
                继续时给成员的说明（可选）
                <AutoGrowTextarea
                  value={note}
                  rows={3}
                  maxLength={4000}
                  disabled={resuming}
                  placeholder="例如：沿用上次的进度，先补上失败的测试"
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <div className="delegation-detail-actions">
                <button type="button" className="btn small primary" disabled={resuming} onClick={() => void resumeCall()}>
                  {resuming ? '正在继续…' : '继续执行'}
                </button>
              </div>
            </>
          )}
        </section>
      ) : wantsResume ? (
        <p className="delegation-detail-note">{gate.reason}</p>
      ) : null}
    </DetailSheet>
  )
}

const SUBAGENT_STATUS: Record<ToolItem['status'], string> = {
  running: '运行中',
  done: '已完成',
  failed: '失败',
  denied: '已拒绝',
  interrupted: '已中断'
}

function prettyInput(input: string | null): string | null {
  if (!input) return null
  try {
    return JSON.stringify(JSON.parse(input), null, 2)
  } catch {
    // 输入被截断或不是 JSON 时保持原样，不丢掉 Agent 真正给出的内容。
    return input
  }
}

/**
 * 原生子 Agent（Claude 的 Task/Agent、Codex 的 spawnAgent）只是父会话里的工具项。
 *
 * 单独停止只在 core 标记 `stoppable` 时提供（Claude 的后台子 Agent）；其余仍在运行的
 * 子 Agent 只能停止父回合，且必须明确告诉用户这会停掉全部子 Agent。继续和独立子会话
 * 目前没有协议接口，所以只展示事实，不放点不动的假按钮。
 */
export function SubagentDetailSheet({
  tool,
  elapsed,
  turnLive = false,
  onStopSubagent,
  onStopTurn,
  onClose
}: {
  tool: ToolItem
  /** 由扇形卡片算出的耗时，与卡片上显示的一致。 */
  elapsed: string
  /** 父会话当前是否仍在运行；决定能否提供“停止父回合”。 */
  turnLive?: boolean
  /** 单独停止这个子 Agent；仅在 core 标记 stoppable 时由父组件传入。 */
  onStopSubagent?: (itemId: string) => Promise<void>
  /** 停止父回合；会停止全部子 Agent。 */
  onStopTurn?: () => Promise<void>
  onClose: () => void
}) {
  const [stopping, setStopping] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const control = subagentStopControl(tool, turnLive)
  const brief = subagentBrief(tool.input)
  const rawInput = prettyInput(tool.input)
  const output = tool.output ?? ''
  const seen = new Set<string>()
  const images = (tool.images ?? []).filter((image) => {
    if (seen.has(image.id)) return false
    seen.add(image.id)
    return true
  })
  const status = SUBAGENT_STATUS[tool.status]

  const stop = async () => {
    if (stopping || control.kind === 'none') return
    setStopping(true)
    setActionError(null)
    try {
      if (control.kind === 'subagent') {
        if (!onStopSubagent) throw new Error('当前界面没有连接 core')
        await onStopSubagent(tool.id)
      } else {
        if (!onStopTurn) throw new Error('当前界面没有连接 core')
        await onStopTurn()
      }
    } catch (error) {
      setActionError(`停止失败：${errorText(error)}`)
    } finally {
      setStopping(false)
    }
  }

  return (
    <DetailSheet
      kicker="原生子 Agent"
      title={tool.title}
      subtitle={`${status} · ${elapsed}`}
      onClose={onClose}
      footer={
        <>
          {actionError ? (
            <div className="delegation-detail-error delegation-sheet-error" role="alert">
              {actionError}
            </div>
          ) : null}
          <button type="button" className="btn small ghost" onClick={onClose}>
            关闭
          </button>
          {control.kind === 'subagent' && onStopSubagent ? (
            <button type="button" className="btn small delegation-danger" disabled={stopping} onClick={() => void stop()}>
              {stopping ? '正在停止…' : control.label}
            </button>
          ) : null}
          {control.kind === 'parent' && onStopTurn ? (
            <button type="button" className="btn small delegation-danger" disabled={stopping} onClick={() => void stop()}>
              {stopping ? '正在停止…' : control.label}
            </button>
          ) : null}
        </>
      }
    >
      <dl className="delegation-detail-facts">
        <Fact label="状态">
          <span className="delegation-detail-pill tone-subagent">{status}</span>
        </Fact>
        {brief.kind ? <Fact label="类型">{brief.kind}</Fact> : null}
        <Fact label="开始时间">{timestampLabel(tool.at)}</Fact>
        <Fact label="用时">
          <span className="mono">{elapsed}</span>
        </Fact>
        {tool.metrics ? <Fact label="规模">{tool.metrics.tools} 次工具调用</Fact> : null}
        {tool.metrics ? <Fact label="用量">{formatTokens(tool.metrics.tokens)} tokens</Fact> : null}
      </dl>

      <section className="delegation-detail-section">
        <h3>控制</h3>
        {control.kind === 'none' ? (
          <p className="delegation-detail-note">{control.reason}</p>
        ) : (
          <p className={control.kind === 'parent' ? 'delegation-detail-warn' : 'delegation-detail-note'}>
            {control.detail}
          </p>
        )}
        <p className="delegation-detail-note">
          原生子 Agent 没有单条继续接口；需要继续时，请在主会话里重新委派。
        </p>
      </section>

      <section className="delegation-detail-section">
        <h3>指令</h3>
        {brief.prompt ? (
          <p className="delegation-detail-instruction">{brief.prompt}</p>
        ) : rawInput ? (
          <pre className="delegation-detail-result">{rawInput}</pre>
        ) : (
          <p className="delegation-detail-note">这条调用没有记录输入。</p>
        )}
      </section>

      {rawInput && brief.prompt && brief.prompt !== rawInput ? (
        <details className="delegation-detail-section delegation-detail-raw">
          <summary>原始输入</summary>
          <pre className="delegation-detail-result">{rawInput}</pre>
        </details>
      ) : null}

      <section className="delegation-detail-section">
        <h3>结果</h3>
        {output ? (
          <pre className="delegation-detail-result">{output}</pre>
        ) : (
          <p className="delegation-detail-note">
            {tool.status === 'running' ? '仍在运行；结果会写回父会话的同一处记录。' : '这条调用没有返回结果。'}
          </p>
        )}
      </section>

      {images.length ? (
        <section className="delegation-detail-section">
          <h3>图片</h3>
          <div className="delegation-detail-images">
            {images.map((image) => (
              <AttachmentImage key={image.id} id={image.id} alt={tool.title} />
            ))}
          </div>
        </section>
      ) : null}

      <p className="delegation-detail-note">
        原生子 Agent 由 Agent 进程内部管理，core 记录的是父会话里的输入、输出与状态。
        当前协议没有提供可打开的子会话或独立转写，这里只读展示；Claude 的 output_file
        和 Codex 的子线程 ID 都没有进入会话记录。
      </p>
    </DetailSheet>
  )
}
