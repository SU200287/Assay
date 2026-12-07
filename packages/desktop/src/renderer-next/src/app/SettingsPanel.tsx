import { useEffect, useState } from 'react'
import { AGENT_KINDS, agentDescriptor, type AgentCliStatus } from '@antumi/protocol'
import type { RpcConnection } from '@antumi/protocol'
import { useShell } from './store'
import './settings.css'

const availabilityLabel: Record<string, string> = {
  current: '已安装',
  available: '可安装',
  managed: '由工作台管理',
  unknown: '未知',
  missing: '未安装'
}

export function SettingsPanel({ rpc, onClose }: { rpc: RpcConnection; onClose: () => void }) {
  const theme = useShell((state) => state.theme)
  const toggleTheme = useShell((state) => state.toggleTheme)
  const notify = useShell((state) => state.notify)
  const [statuses, setStatuses] = useState<AgentCliStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [installing, setInstalling] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)

  const load = async (refresh = false) => {
    setLoading(true)
    setError(null)
    try {
      const list = await rpc.call('system.agentCliStatus', refresh ? { refresh: true } : {})
      setStatuses(list)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(true)
    // Load once when the panel opens; a refresh button asks again.
  }, [])

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])

  const install = async (agent: (typeof AGENT_KINDS)[number]) => {
    setInstalling(agent)
    try {
      await rpc.call('system.installAgentCli', { agent })
      notify(`已在终端启动 ${agentDescriptor(agent).label} 的安装`)
      await load(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setInstalling(null)
    }
  }

  const openTerminal = async (agent: (typeof AGENT_KINDS)[number]) => {
    setOpening(agent)
    try {
      await rpc.call('terminals.open', {
        command: agentDescriptor(agent).cli,
        title: `${agentDescriptor(agent).label} 登录`
      })
      notify(`已在终端打开 ${agentDescriptor(agent).label}；在终端里完成登录`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setOpening(null)
    }
  }

  return (
    <div className="settings-overlay" role="dialog" aria-modal="true" aria-label="设置" onClick={onClose}>
      <div className="settings-card" onClick={(event) => event.stopPropagation()}>
        <div className="settings-head">
          <div>
            <strong>设置</strong>
            <span>智能体与外观</span>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭设置" onClick={onClose}>
            ×
          </button>
        </div>

        <section className="settings-section">
          <div className="settings-label">
            <span>外观</span>
            <button type="button" className="select-chip" onClick={() => toggleTheme()}>
              {theme === 'dark' ? '深色' : theme === 'light' ? '浅色' : '跟随系统'}
            </button>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-label">
            <span>智能体 CLI</span>
            <button type="button" className="tool-btn" disabled={loading} onClick={() => void load(true)}>
              刷新
            </button>
          </div>
          {loading ? <div className="note">正在检查本机智能体…</div> : null}
          {error ? <div className="note real-error">{error}</div> : null}
          <div className="settings-agents">
            {AGENT_KINDS.map((agent) => {
              const status = statuses.find((each) => each.agent === agent)
              return (
                <div className="settings-agent" key={agent}>
                  <div className="settings-agent-name">
                    <strong>{agentDescriptor(agent).label}</strong>
                    <span className="mono">{agent}</span>
                  </div>
                  <div className="settings-agent-status">
                    {status ? (
                      <>
                        <span className={`status ${status.availability === 'missing' ? 'bad' : status.availability === 'unknown' ? 'warn' : 'ok'}`}>
                          {availabilityLabel[status.availability] ?? status.availability}
                        </span>
                        {status.currentVersion ? <span className="mono">v{status.currentVersion}</span> : null}
                        {status.path ? <span className="settings-agent-path" title={status.path}>{status.path}</span> : null}
                      </>
                    ) : (
                      <span className="status neutral">未检测</span>
                    )}
                    {status?.availability === 'missing' ? (
                      <button type="button" className="btn small" disabled={installing !== null} onClick={() => void install(agent)}>
                        {installing === agent ? '启动中…' : '安装'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn ghost small"
                        disabled={opening !== null}
                        title="在终端里运行 CLI，完成登录或检查"
                        onClick={() => void openTerminal(agent)}
                      >
                        {opening === agent ? '打开中…' : '终端'}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        <div className="settings-foot">
          <span>Agent 的安装命令在终端中运行；登录方式以各 Agent 自己的 CLI 为准。</span>
        </div>
      </div>
    </div>
  )
}
