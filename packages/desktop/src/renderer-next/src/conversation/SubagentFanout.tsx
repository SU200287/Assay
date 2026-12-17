import { useEffect, useState } from 'react'
import { AGENT_KINDS, agentDescriptor, type ChatItem } from '@antumi/protocol'
import { AgentMark } from '../ui/AgentMark'
import { Icon } from '../ui/Icon'
import { SubagentDetailSheet } from './DelegationDetail'
import { selectedSubagent } from './delegation-detail'
import { durationLabel } from './duration-text'
import './subagent-fanout.css'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>

type CardState = 'done' | 'live' | 'failed' | 'interrupted' | 'idle'

function cardState(tool: ToolItem): CardState {
  if (tool.status === 'running') return 'live'
  if (tool.status === 'interrupted') return 'interrupted'
  if (tool.status === 'failed') return 'failed'
  if (tool.status === 'done') return 'done'
  return 'idle'
}

function seconds(tool: ToolItem, nextAt: number | undefined, endAt: number | undefined, now: number): string {
  const end = tool.status === 'running'
    ? now
    : tool.durationMs !== undefined
      ? tool.at + tool.durationMs
      : nextAt ?? endAt ?? tool.at
  return durationLabel(end - tool.at)
}

// Native subagent calls (Claude's Task, Codex's spawn_agent) have no AgentCall record. Draw them the
// way Antumi draws delegated work: one caller card, a line to every child, and the child's state.
export function SubagentFanout({
  tools,
  agent,
  endAt,
  turnLive = false,
  onStopTurn,
  onStopSubagent
}: {
  tools: readonly ToolItem[]
  agent: string | undefined
  endAt?: number
  /** 父会话是否仍在运行；原生子 Agent 没有单独停止接口时用来说明父回合停止的语义。 */
  turnLive?: boolean
  /** 停止父回合；会停止全部子 Agent。 */
  onStopTurn?: () => Promise<void>
  /** 单独停止这个子 Agent；仅在 core 标记 stoppable 时由父组件传入。 */
  onStopSubagent?: (itemId: string) => Promise<void>
}) {
  const [now, setNow] = useState(Date.now())
  // 选中的工具 id；工具项随新 revision 替换时会取到最新记录，消失时详情自动关闭。
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const selected = selectedSubagent(tools, selectedId)
  const live = tools.some((tool) => tool.status === 'running')
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])

  const known = AGENT_KINDS.find((each) => each === agent)
  const label = known ? agentDescriptor(known).label : '主 Agent'
  const selectedIndex = selected ? tools.findIndex((tool) => tool.id === selected.id) : -1
  const selectedElapsed = selected ? seconds(selected, tools[selectedIndex + 1]?.at, endAt, now) : ''
  return (
    <>
      <div className="delegation subagent-fanout" aria-label={`${label} 派出的 ${tools.length} 个子 Agent`}>
        <svg className="delegation-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {tools.map((tool, index) => {
            const y = ((index + 0.5) / tools.length) * 100
            return <path key={tool.id} d={`M 15 50 C 21 50, 21 ${y}, 27 ${y}`} />
          })}
        </svg>
        <div className="delegation-main">
          <span className="agent-avatar" data-agent={agent ?? 'claude'} aria-hidden="true">
            <AgentMark agent={known} size={12} />
          </span>
          <div>
            <strong>主 Agent</strong>
            <small>派出 {tools.length} 个</small>
          </div>
        </div>
        <div className="delegation-children">
          {tools.map((tool, index) => {
            const state = cardState(tool)
            return (
              <button
                key={tool.id}
                type="button"
                className={`agent-card ${state}`}
                data-state={state}
                aria-haspopup="dialog"
                aria-label={`查看子 Agent 详情：${tool.description ?? tool.title}`}
                title={`查看子 Agent 详情：${tool.description ?? tool.title}`}
                onClick={() => setSelectedId(tool.id)}
              >
                <span className={`fanout-state ${state}`} aria-hidden="true">
                  {state === 'done' ? <Icon name="check" size={9} /> : state === 'failed' ? '!' : state === 'interrupted' ? <Icon name="stop" size={8} /> : state === 'live' ? <span className="live-dot" /> : '·'}
                </span>
                <span className="agent-name">子 Agent</span>
                <span className="agent-task" title={tool.description ?? tool.title}>
                  {tool.description ?? tool.title}
                </span>
                <span className="agent-time">{seconds(tool, tools[index + 1]?.at, endAt, now)}</span>
                <Icon name="chevron" size={10} className="delegation-card-chevron" />
              </button>
            )
          })}
        </div>
      </div>
      {selected ? (
        <SubagentDetailSheet
          tool={selected}
          elapsed={selectedElapsed}
          turnLive={turnLive}
          onStopTurn={onStopTurn}
          onStopSubagent={onStopSubagent}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </>
  )
}
