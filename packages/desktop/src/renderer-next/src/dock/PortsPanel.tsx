import { useCallback, useEffect, useState } from 'react'
import type { ListeningPort } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import { openBrowserTab } from './browser-focus'

// Listening processes the daemon can still identify, with the port to open and the stop that
// checks the process is still the one it saw.
export function PortsPanel({ conversationId }: { conversationId: string }) {
  const rpc = useCore((state) => state.rpc)
  const [ports, setPorts] = useState<ListeningPort[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [allFor, setAllFor] = useState<string | null>(null)
  // 只按 core 确认的归属筛选，同目录的其他会话和无归属进程留在全部列表。
  const scoped = Boolean(conversationId) && allFor !== conversationId
  const visible = scoped ? ports.filter((port) => port.conversationId === conversationId) : ports

  const load = useCallback(async () => {
    if (!rpc) return
    setBusy(true)
    try {
      const list = await rpc.call('ports.list', {})
      setPorts(list.ports)
      setProblem(list.problem)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [rpc])

  useEffect(() => {
    void load()
  }, [load])

  const open = async (port: ListeningPort) => {
    if (!rpc) return
    try {
      const tab = await rpc.call('browser.newTab', {
        conversationId,
        url: `http://${port.address}:${port.port}`
      })
      openBrowserTab(tab.id)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  const stop = async (port: ListeningPort) => {
    if (!rpc) return
    setBusy(true)
    try {
      await rpc.call('ports.stop', {
        sessionId: port.sessionId,
        pid: port.pid,
        startedAt: port.startedAt,
        port: port.port,
        address: port.address
      })
      await load()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel" data-active="true">
      <div className="section-label">
        {scoped ? '本会话端口' : '全部端口'} · {visible.length}
        {conversationId ? (
          <button type="button" className="btn small ghost" onClick={() => setAllFor(scoped ? conversationId : null)}>
            {scoped ? '查看全部' : '仅本会话'}
          </button>
        ) : null}
        <button type="button" className="btn small ghost right" disabled={busy} onClick={() => void load()}>
          刷新
        </button>
      </div>
      {problem ? <div className="note real-error">{problem}</div> : null}
      {visible.length ? (
        <div className="real-stack">
          {visible.map((port) => (
            <div className="port-row" key={`${port.sessionId}:${port.pid}:${port.port}`}>
              <span className="port-number mono">:{port.port}</span>
              <span className="port-main">
                <strong>{port.label ?? port.command}</strong>
                <small className="mono">{port.address}{port.cwd ? ` · ${port.cwd}` : ''}</small>
              </span>
              <button type="button" className="btn small" onClick={() => void open(port)}>
                打开
              </button>
              {port.canStop ? (
                <button type="button" className="btn small ghost" disabled={busy} onClick={() => void stop(port)}>
                  停止
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="note dock-empty">
          {busy ? '正在读取端口…' : scoped ? '本会话暂无监听端口，可查看全部端口。' : '没有检测到监听端口。'}
        </div>
      )}
      <div className="note">端口来自 Agent 的会话、终端或受管进程；端口号本身不足以停止进程，core 会核对 PID 和启动时间。</div>
    </div>
  )
}
