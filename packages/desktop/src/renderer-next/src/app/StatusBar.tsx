import { useEffect, useState } from 'react'
import { agentDescriptor, tightestWindow, type AgentUsage, type AppEnvironment, type ProjectHead } from '@antumi/protocol'
import { useCore } from '../core/core'

function nameOf(path: string | undefined): string {
  if (!path) return ''
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

const permissionLabels: Record<string, string> = {
  ask: '逐项确认',
  acceptEdits: '自动接受编辑',
  plan: '规划',
  auto: '自动判断',
  readOnly: '只读',
  bypass: '全部放行'
}

export function StatusBar() {
  const rpc = useCore((state) => state.rpc)
  const status = useCore((state) => state.status)
  const conversations = useCore((state) => state.conversations)
  const activeId = useCore((state) => state.activeId)
  const active = conversations.find((conversation) => conversation.id === activeId)
  const [branches, setBranches] = useState<ProjectHead[]>([])
  const [environment, setEnvironment] = useState<AppEnvironment | null>(null)
  const [usage, setUsage] = useState<AgentUsage | null>(null)

  useEffect(() => {
    if (!rpc || !activeId) {
      setBranches([])
      setEnvironment(null)
      return
    }
    let disposed = false
    void rpc.call('conversations.branches', { id: activeId }).then((next) => {
      if (!disposed) setBranches(next)
    }).catch(() => {})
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

  useEffect(() => {
    if (!rpc || !active) {
      setUsage(null)
      return
    }
    let disposed = false
    const load = () => {
      void rpc.call('usage.list', {}).then((list) => {
        if (!disposed) setUsage(list.find((each) => each.agent === active.agent) ?? null)
      }).catch(() => {})
    }
    load()
    const timer = setInterval(load, 60_000)
    const off = rpc.on('usage.changed', ({ usage: next }) => {
      if (!disposed && next.agent === active.agent) setUsage(next)
    })
    return () => {
      disposed = true
      clearInterval(timer)
      off()
    }
  }, [rpc, active?.agent])

  const project = active ? nameOf(active.projectGroupPath ?? active.projectPaths[0] ?? active.workspacePath) : ''
  const branch = branches[0]?.branch ?? null
  const usageWindow = usage ? tightestWindow(usage.windows) : null
  const permission = active?.chatOptions?.permissionMode ?? null
  const model = active?.chatOptions?.model ?? null

  return (
    <footer className="status-bar" aria-label="状态栏">
      <div className="status-left">
        {status !== 'connected' ? (
          <>
            <span className={`state-dot ${status === 'error' ? 'bad' : ''}`} aria-hidden="true" />
            <span className="status-item">
              {status === 'connecting' ? '正在连接…' : status === 'error' ? '连接失败' : '演示模式'}
            </span>
          </>
        ) : null}
        {project ? (
          <>
            {status !== 'connected' ? <span className="status-sep">/</span> : null}
            <span className="status-item">{project}</span>
          </>
        ) : null}
        {branch ? (
          <>
            <span className="status-sep">·</span>
            <span className="status-item mono">{branch}</span>
          </>
        ) : null}
        {environment?.status === 'running' ? (
          <>
            <span className="status-sep">·</span>
            <span className="status-item status-env" title={environment.url ?? undefined}>
              项目运行中{environment.port ? ` :${environment.port}` : ''}
            </span>
          </>
        ) : environment?.status === 'starting' ? (
          <>
            <span className="status-sep">·</span>
            <span className="status-item">项目启动中…</span>
          </>
        ) : environment?.status === 'failed' ? (
          <>
            <span className="status-sep">·</span>
            <span className="status-item status-bad">项目启动失败</span>
          </>
        ) : null}
      </div>

      <div className="status-right">
        {usageWindow ? (
          <span className="status-item status-usage" title={`${usageWindow.usedPercent}% 已用`}>
            <span className="status-meter" aria-hidden="true">
              <i style={{ width: `${usageWindow.usedPercent}%` }} />
            </span>
            {usage?.status === 'signed-out' ? '未登录' : `${Math.round(usageWindow.usedPercent)}%`}
          </span>
        ) : null}
        {active ? <span className="status-item">{agentDescriptor(active.agent).label}</span> : null}
        {model ? <span className="status-item mono">{model}</span> : active ? <span className="status-item">默认模型</span> : null}
        {permission ? <span className="status-item">{permissionLabels[permission] ?? permission}</span> : null}
        <span className="status-version">Assay</span>
      </div>
    </footer>
  )
}
