import { useState } from 'react'
import type { ChatItem } from '@antumi/protocol'
import { AttachmentImage } from '../ui/AttachmentImage'
import { toolIcon, toolLabel, toolStatusLabel } from '../ui/tool-label'
import { Icon } from '../ui/Icon'

function time(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function TracePanel({ items }: { items: ChatItem[] }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const stages = [...new Map(items.map((item) => [item.stageId, item.at])).entries()]
    .map(([id, at]) => ({ id, at }))
    .sort((left, right) => left.at - right.at)
  const latest = stages.at(-1)?.id ?? null
  const stageId = chosen && stages.some((stage) => stage.id === chosen) ? chosen : latest
  const current = stageId ? items.filter((item) => item.stageId === stageId) : items
  const tools = current.filter((item): item is Extract<ChatItem, { kind: 'tool' }> => item.kind === 'tool')
  const images = tools.flatMap((item) => item.images ?? [])
  const failed = tools.filter((item) => item.status === 'failed').length
  const turn = [...current].reverse().find((item) => item.kind === 'turn')
  const first = current[0]?.at
  const last = current.at(-1)?.at
  const duration = first && last ? Math.max(1, Math.round((last - first) / 1000)) : null

  return (
    <div className="real-trace">
      {stages.length > 1 ? (
        <label className="trace-stage">
          <span>回合</span>
          <select
            value={stageId ?? ''}
            onChange={(event) => setChosen(event.target.value)}
            aria-label="选择回合"
          >
            {stages.map((stage, index) => (
              <option key={stage.id} value={stage.id}>
                第 {index + 1} 轮 · {time(stage.at)}
                {stage.id === latest ? '（当前）' : ''}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="real-stat-row">
        <div className="real-stat">
          <b>{tools.length}</b>
          <span>工具调用</span>
        </div>
        <div className="real-stat">
          <b>{images.length}</b>
          <span>截图证据</span>
        </div>
        <div className="real-stat">
          <b className={failed ? 'real-error' : undefined}>{failed}</b>
          <span>失败步骤</span>
        </div>
      </div>

      <div className="trace-summary">
        {turn ? <span className={`status ${turn.state === 'failed' ? 'bad' : turn.state === 'interrupted' ? 'warn' : 'ok'}`}>{turn.state}</span> : null}
        {duration ? <span>{duration}s</span> : null}
        <span>{images.length ? '截图已进入会话，可直接查看' : '还没有截图证据'}</span>
      </div>

      {tools.length === 0 ? (
        <div className="note">这一轮还没有工具调用。让 Agent 启动项目、打开浏览器或运行命令后，过程会出现在这里。</div>
      ) : (
        <div className="trace-list">
          {tools.map((tool) => (
            <div className={`trace-row${tool.status === 'failed' ? ' failed' : ''}`} key={`${tool.stageId}:${tool.id}`}>
              <span className="trace-time mono">{time(tool.at)}</span>
              <span className="trace-tool" title={tool.name}>
                <Icon name={toolIcon(tool.name)} size={11} />
                {toolLabel(tool.name)}
              </span>
              <span className="trace-title">{tool.title || tool.description || ''}</span>
              <span className={`status ${tool.status === 'failed' ? 'bad' : tool.status === 'running' ? 'warn' : 'ok'}`}>{toolStatusLabel(tool.status)}</span>
              {tool.images?.length ? (
                <div className="trace-shots">
                  {tool.images.map((image) => (
                    <AttachmentImage key={image.id} id={image.id} alt={tool.title} className="trace-shot" />
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
