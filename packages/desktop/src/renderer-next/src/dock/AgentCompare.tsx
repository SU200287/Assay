import { useEffect, useMemo, useState } from 'react'
import { agentDescriptor, type AgentCall } from '@antumi/protocol'
import { useShell } from '../app/store'
import './agent-compare.css'

// 对比视图独立展示状态文案，避免与 AgentPanel 互相引用形成循环依赖。
const stateLabel: Record<AgentCall['state'], string> = {
  queued: '排队',
  starting: '启动中',
  running: '执行中',
  awaiting: '等待回答',
  completed: '完成',
  failed: '失败',
  cancelled: '已取消'
}

const waitingLabel: Record<string, string> = {
  parent: '等主 Agent 本轮结束',
  writer: '等同一目录的写入结束',
  capacity: '等空闲名额'
}

// 这些状态仍会继续推进，耗时按当前时间实时计算。
const LIVE_STATES: ReadonlySet<AgentCall['state']> = new Set(['queued', 'starting', 'running', 'awaiting'])

// 采用结果时限制插入长度，避免超长结果占满输入框；全文仍保留在对比面板。
const ADOPT_LIMIT = 4000

// 对比只展示委派实际返回的模型结果；这里不生成、不补全，也不把排队/失败状态伪装成结果。
export function compareOutput(call: AgentCall): string | null {
  return call.result && call.result.trim() !== '' ? call.result : null
}

export type AgentCompareGroup = { instruction: string; calls: AgentCall[] }

export function groupAgentCalls(calls: readonly AgentCall[]): AgentCompareGroup[] {
  const byInstruction = new Map<string, AgentCall[]>()
  for (const call of calls) {
    const group = byInstruction.get(call.instruction)
    if (group) group.push(call)
    else byInstruction.set(call.instruction, [call])
  }
  return Array.from(byInstruction, ([instruction, group]) => ({ instruction, calls: group }))
}

// 委派记录里的实际模型；没有显式模型时说明使用 Agent 默认，而不是编造一个名字。
export function compareModel(call: AgentCall): string {
  return call.profile.model ?? '默认模型'
}

function stateTone(state: AgentCall['state']): 'run' | 'wait' | 'bad' | 'ok' {
  if (state === 'running' || state === 'starting') return 'run'
  if (state === 'awaiting') return 'wait'
  if (state === 'failed') return 'bad'
  return 'ok'
}

// 把毫秒时长格式化成便于扫读的短文本；异常值直接显示占位符。
function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest ? `${minutes}m ${rest}s` : `${minutes}m`
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function callDuration(call: AgentCall, now: number): string {
  const live = call.endedAt === null && LIVE_STATES.has(call.state)
  // endedAt 由新版本 core 落库；旧数据或仍在执行的调用退回到当前时间 / updatedAt。
  const end = call.endedAt ?? (live ? now : call.updatedAt)
  return formatDuration(end - call.createdAt)
}

export function AgentCompare({ calls }: { calls: AgentCall[] }) {
  const insertComposer = useShell((state) => state.insertComposer)
  const [now, setNow] = useState(() => Date.now())
  const [adopted, setAdopted] = useState<string | null>(null)
  const hasLive = calls.some((call) => call.endedAt === null && LIVE_STATES.has(call.state))

  // 有调用仍在执行时每秒刷新一次，让耗时不至于停在打开面板的那一刻。
  useEffect(() => {
    if (!hasLive) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasLive])

  // 同一 instruction 的调用归到一组，广播出去的多个 Agent 结果自然并排。
  const groups = useMemo(() => groupAgentCalls(calls), [calls])

  if (calls.length === 0) {
    return <div className="note">还没有可对比的委派记录。勾选「同一指令同时发给全部可用 Agent」后委派，结果会在这里并排显示。</div>
  }

  // 只把结果文本放进输入框，不触发发送；@ 之类的用户输入仍可自行补充。
  const adopt = (call: AgentCall) => {
    const output = compareOutput(call)
    if (!output) return
    const label = `${call.profile.name} · ${agentDescriptor(call.profile.agent).label} · ${compareModel(call)}`
    const body =
      output.length > ADOPT_LIMIT
        ? `${output.slice(0, ADOPT_LIMIT)}\n…（结果已截断，可在对比面板查看全文）`
        : output
    insertComposer(`来自 ${label} 的委派结果：\n${body}`)
    setAdopted(call.id)
  }

  return (
    <div className="agent-compare">
      {groups.map((group) => (
        <section className="agent-compare-group" key={group.instruction}>
          <div className="agent-compare-group-head">
            <p className="agent-compare-instruction">{group.instruction}</p>
            <span className="agent-compare-count">{group.calls.length} 个结果</span>
          </div>
          <div className="agent-compare-grid">
            {group.calls.map((call) => {
              const live = call.endedAt === null && LIVE_STATES.has(call.state)
              return (
                <article className="agent-compare-col" key={call.id}>
                  <header className="agent-compare-col-head">
                    <span className={`state-dot ${stateTone(call.state)}`} aria-hidden="true" />
                    <strong className="agent-compare-name">{call.profile.name}</strong>
                    <span className="agent-compare-agent">{agentDescriptor(call.profile.agent).label}</span>
                    <span className="agent-compare-model">{compareModel(call)}</span>
                  </header>
                  <div className="agent-compare-meta">
                    <span className="agent-compare-state">{stateLabel[call.state]}</span>
                    <span className="agent-compare-permission">{call.readOnly ? '只读' : '可修改'} · {call.permissionMode || '默认'}</span>
                    <span className="agent-compare-duration" title="从委派到结束的耗时">
                      {callDuration(call, now)}
                    </span>
                  </div>
                  {call.waiting ? <div className="note">{waitingLabel[call.waiting] ?? call.waiting}</div> : null}
                  <div className="agent-compare-body">
                    {compareOutput(call) ? <pre className="agent-compare-result">{compareOutput(call)}</pre> : null}
                    {call.error ? <div className="note real-error">{call.error}</div> : null}
                    {!compareOutput(call) && !call.error ? (
                      <div className="note">{live ? '等待模型输出…' : '模型没有返回结果'}</div>
                    ) : null}
                  </div>
                  <footer className="agent-compare-actions">
                    <button
                      type="button"
                      className="btn small"
                      disabled={!compareOutput(call)}
                      onClick={() => adopt(call)}
                    >
                      采用这个结果
                    </button>
                    {adopted === call.id ? <span className="agent-compare-adopted">已插入输入框</span> : null}
                  </footer>
                </article>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}
