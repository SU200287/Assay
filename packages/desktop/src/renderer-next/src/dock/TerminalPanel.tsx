import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as Xterm } from '@xterm/xterm'
import { useCore } from '../core/core'

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function TerminalPanel({ cwd }: { cwd: string }) {
  const rpc = useCore((state) => state.rpc)
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const rpcNow = rpc
    const element = host.current
    if (!rpcNow || !element) return

    const terminal = new Xterm({
      fontSize: 11,
      fontFamily: token('--mono', 'monospace'),
      cursorBlink: true,
      convertEol: true,
      scrollback: 4000,
      theme: {
        background: token('--bg', '#f8f8f8'),
        foreground: token('--text', '#1f1f1f'),
        cursor: token('--accent', '#c2542d'),
        selectionBackground: token('--accent-bg', 'rgba(194,84,45,0.15)')
      }
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(element)
    fit.fit()

    let sessionId = ''
    let disposed = false
    const offData = rpcNow.on('sessions.data', (payload) => {
      if (payload.sessionId === sessionId) terminal.write(payload.data)
    })
    const offExit = rpcNow.on('sessions.exit', (payload) => {
      if (payload.sessionId === sessionId) terminal.write(`\r\n[进程退出 ${payload.exitCode}]\r\n`)
    })
    const input = terminal.onData((data) => {
      if (sessionId) void rpcNow.call('sessions.write', { sessionId, data }).catch(() => {})
    })
    const resize = terminal.onResize(({ cols, rows }) => {
      if (sessionId) void rpcNow.call('sessions.resize', { sessionId, cols, rows }).catch(() => {})
    })
    const observer = new ResizeObserver(() => {
      try {
        fit.fit()
      } catch {
        // The host can be hidden while the tab switches; the next visible resize fits again.
      }
    })
    observer.observe(element)

    void (async () => {
      const terminals = await rpcNow.call('terminals.list', {})
      const existing = terminals.find((each) => each.cwd === cwd && !each.exited)
      const opened = existing ?? (await rpcNow.call('terminals.open', { cwd: cwd || undefined, title: '终端' }))
      if (disposed) return
      sessionId = opened.sessionId
      const attached = await rpcNow.call('sessions.attach', { sessionId })
      terminal.write(attached.buffer)
      if (attached.exited) terminal.write('\r\n[进程已退出]\r\n')
      fit.fit()
      void rpcNow.call('sessions.resize', { sessionId, cols: terminal.cols, rows: terminal.rows }).catch(() => {})
    })().catch((error) => {
      terminal.write(`\r\n无法打开终端：${error instanceof Error ? error.message : String(error)}\r\n`)
    })

    return () => {
      disposed = true
      observer.disconnect()
      offData()
      offExit()
      input.dispose()
      resize.dispose()
      if (sessionId) void rpcNow.call('sessions.detach', { sessionId }).catch(() => {})
      terminal.dispose()
    }
  }, [rpc, cwd])

  return <div className="real-terminal" ref={host} />
}
