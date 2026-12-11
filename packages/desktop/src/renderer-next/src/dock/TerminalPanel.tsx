import { useCallback, useEffect, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as Xterm } from '@xterm/xterm'
import type { RpcConnection, Terminal } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import { promptAction } from '../ui/prompt'
import { subscribeTerminalFocus, takePendingTerminal } from './terminal-focus'
import './terminal.css'

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type Output = { offset: number; data: string }

// attach 快照与 attach 之后到达的实时输出会重叠；按 offset 去重，保证每个字符只写一次。
function bufferedOutput(term: Pick<Xterm, 'write'>) {
  let attached = false
  let cursor = 0
  const queued: Output[] = []
  const writeAt = ({ offset, data }: Output) => {
    const skip = Math.max(0, cursor - offset)
    if (skip >= data.length) return
    term.write(data.slice(skip))
    cursor = offset + data.length
  }
  return {
    data: (event: Output) => {
      if (attached) writeAt(event)
      else queued.push(event)
    },
    attach: (buffer: Output) => {
      writeAt(buffer)
      queued.sort((left, right) => left.offset - right.offset).forEach(writeAt)
      queued.length = 0
      attached = true
    }
  }
}

// 这个面板只展示两类终端：属于当前会话的（Agent 命令、Dev Server），以及用户自己开在
// 当前目录的交互终端。其他会话的终端不能被这里误关，所以直接过滤掉。
// keep 是面板自己刚打开的终端：core 可能把无效 cwd 回退到主目录，仍应显示在这里。
function relevantTerminals(
  all: Terminal[],
  cwd: string,
  conversationId: string,
  keep?: ReadonlySet<string>
): Terminal[] {
  return all
    .filter((terminal) => {
      if (keep?.has(terminal.id)) return true
      if (conversationId && terminal.conversationId === conversationId) return true
      if (terminal.conversationId) return false
      return Boolean(cwd) && terminal.cwd === cwd
    })
    .sort((left, right) => left.createdAt - right.createdAt)
}

// 初始选中顺序：运行中的 Dev Server（用户打开面板通常就是来看它的）→ 当前会话最近的
// 运行中终端 → 当前目录里已开的交互终端。全部没有时由调用方新开一个。
function preferredTerminal(list: Terminal[], cwd: string, conversationId: string): Terminal | null {
  const running = list.filter((terminal) => !terminal.exited)
  const devServer = running.find((terminal) => terminal.title === 'Dev Server')
  if (devServer) return devServer
  const owned = running
    .filter((terminal) => conversationId && terminal.conversationId === conversationId)
    .sort((left, right) => right.createdAt - left.createdAt)
  if (owned[0]) return owned[0]
  const shell = running
    .filter((terminal) => !terminal.conversationId && terminal.cwd === cwd)
    .sort((left, right) => right.createdAt - left.createdAt)
  return shell[0] ?? null
}

function TerminalView({ rpc, terminal }: { rpc: RpcConnection; terminal: Terminal }) {
  const host = useRef<HTMLDivElement>(null)
  const sessionId = terminal.sessionId
  // 终端仍在显示时列表可能先拿到退出码；用 ref 保存最新值，避免因此重建 xterm。
  const exitCode = useRef(terminal.exitCode)
  exitCode.current = terminal.exitCode

  useEffect(() => {
    const element = host.current
    if (!element) return

    // xterm paints its own background; keep it in step with the app's light/dark tokens.
    let disposed = false
    const terminalTheme = () => ({
      background: token('--bg', '#f8f8f8'),
      foreground: token('--text', '#1f1f1f'),
      cursor: token('--accent', '#c2542d'),
      selectionBackground: token('--accent-bg', 'rgba(194,84,45,0.15)')
    })
    const xterm = new Xterm({
      fontSize: 11,
      fontFamily: token('--mono', 'monospace'),
      cursorBlink: true,
      convertEol: true,
      scrollback: 4000,
      theme: terminalTheme()
    })
    const paintSurface = (background: string) => {
      // xterm's DOM renderer paints these two layers itself; writing the color inline is what
      // makes Chromium repaint them after a theme switch instead of keeping the old white layer.
      for (const layer of element.querySelectorAll<HTMLElement>('.xterm-rows, .xterm-scrollable-element')) {
        layer.style.setProperty('background-color', background, 'important')
      }
    }
    let themeTimer = 0
    const applyTheme = () => {
      // Let the document's data-theme or the media query settle before reading the tokens: a
      // MutationObserver runs before that frame's style recalculation.
      window.clearTimeout(themeTimer)
      themeTimer = window.setTimeout(() => {
        if (disposed) return
        const theme = terminalTheme()
        xterm.options.theme = theme
        paintSurface(theme.background)
        xterm.refresh(0, Math.max(0, xterm.rows - 1))
      }, 60)
    }
    const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
    darkQuery.addEventListener('change', applyTheme)
    const themeObserver = new MutationObserver(applyTheme)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    const fit = new FitAddon()
    const safeFit = () => {
      try {
        fit.fit()
      } catch {
        // 切换 Dock 标签时宿主可能被隐藏；下次尺寸变化时会重新适配。
      }
    }
    xterm.loadAddon(fit)
    xterm.open(element)
    safeFit()
    paintSurface(terminalTheme().background)

    const output = bufferedOutput(xterm)
    let ready = false
    let exitShown = false
    const showExit = (code: number | null) => {
      if (disposed || exitShown) return
      exitShown = true
      xterm.write(`\r\n[进程退出 ${code ?? '?'}]\r\n`)
    }

    const offData = rpc.on('sessions.data', (payload) => {
      if (payload.sessionId === sessionId) output.data(payload)
    })
    const offExit = rpc.on('sessions.exit', (payload) => {
      if (payload.sessionId === sessionId) showExit(payload.exitCode)
    })
    // 只有 attach 完成后才转发输入，避免首屏缓存尚未写入时按键先到。
    const input = xterm.onData((data) => {
      if (ready && !disposed) void rpc.call('sessions.write', { sessionId, data }).catch(() => {})
    })
    const resize = xterm.onResize(({ cols, rows }) => {
      if (ready && !disposed) void rpc.call('sessions.resize', { sessionId, cols, rows }).catch(() => {})
    })
    const observer = new ResizeObserver(safeFit)
    observer.observe(element)

    void (async () => {
      try {
        const attached = await rpc.call('sessions.attach', { sessionId })
        if (disposed) {
          // attach 已生效但组件先卸载了，补一次 detach，避免会话一直被标记为已订阅。
          void rpc.call('sessions.detach', { sessionId }).catch(() => {})
          return
        }
        output.attach({ offset: attached.bufferStart, data: attached.buffer })
        ready = true
        if (attached.exited) showExit(exitCode.current ?? null)
        safeFit()
        void rpc.call('sessions.resize', { sessionId, cols: xterm.cols, rows: xterm.rows }).catch(() => {})
      } catch (error) {
        if (!disposed) xterm.write(`\r\n无法打开终端：${failureText(error)}\r\n`)
      }
    })()

    return () => {
      disposed = true
      ready = false
      observer.disconnect()
      offData()
      offExit()
      input.dispose()
      resize.dispose()
      // 卸载只解除订阅，不关闭终端：用户切走或切回时进程应当继续运行。
      void rpc.call('sessions.detach', { sessionId }).catch(() => {})
      window.clearTimeout(themeTimer)
      darkQuery.removeEventListener('change', applyTheme)
      themeObserver.disconnect()
      xterm.dispose()
    }
  }, [rpc, sessionId])

  return <div className="real-terminal" ref={host} />
}

export function TerminalPanel({ cwd, conversationId = '' }: { cwd: string; conversationId?: string }) {
  const rpc = useCore((state) => state.rpc)
  const [terminals, setTerminals] = useState<Terminal[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const terminalsRef = useRef<Terminal[]>([])
  const selectedRef = useRef<string | null>(null)
  const openedIdsRef = useRef<Set<string>>(new Set())
  const openingRef = useRef(false)
  const generationRef = useRef(0)
  const focusRequest = useRef<string | null>(null)
  const activeCwd = cwd.trim()

  // 所有列表都从这里提交：terminals.changed 与 terminals.open 的返回值可能同时到达，
  // 同一个终端被两个来源各写一次时，这里按 id 合并，标签页不会出现重复。
  const commit = useCallback((list: Terminal[], nextId: string | null) => {
    const byId = new Map<string, Terminal>()
    for (const terminal of list) byId.set(terminal.id, terminal)
    const unique = [...byId.values()].sort((left, right) => left.createdAt - right.createdAt)
    terminalsRef.current = unique
    selectedRef.current = nextId
    setTerminals(unique)
    setSelectedId(nextId)
  }, [])

  const select = useCallback((id: string) => {
    selectedRef.current = id
    setSelectedId(id)
  }, [])

  // 面板挂载前代码块已经运行过：取走待处理 id；StrictMode 的第二次挂载不会再覆盖它。
  useEffect(() => {
    const pending = takePendingTerminal()
    if (pending) focusRequest.current = pending
  }, [])

  // 代码块运行后指定要看的终端；列表还没到就等下一次 terminals.changed。
  useEffect(() => subscribeTerminalFocus((id) => {
    if (terminalsRef.current.some((terminal) => terminal.id === id)) {
      focusRequest.current = null
      select(id)
    } else {
      focusRequest.current = id
    }
  }), [select])

  const openNew = useCallback(async () => {
    if (!rpc || openingRef.current) return
    openingRef.current = true
    const generation = generationRef.current
    setError(null)
    setBusy(true)
    try {
      const opened = await rpc.call('terminals.open', {
        ...(activeCwd ? { cwd: activeCwd } : {}),
        title: '终端'
      })
      if (generation !== generationRef.current) return
      openedIdsRef.current.add(opened.id)
      // terminals.changed 可能已先一步把新终端放进列表，这里按 id 去重。
      const merged = [...terminalsRef.current.filter((terminal) => terminal.id !== opened.id), opened]
      const next = relevantTerminals(merged, activeCwd, conversationId, openedIdsRef.current)
      commit(next, opened.id)
    } catch (error) {
      if (generation === generationRef.current) setError(`无法打开终端：${failureText(error)}`)
    } finally {
      openingRef.current = false
      if (generation === generationRef.current) setBusy(false)
    }
  }, [rpc, activeCwd, conversationId, commit])

  const renameTerminal = async (terminal: Terminal) => {
    if (!rpc) return
    const answer = await promptAction({
      title: '重命名终端',
      label: '终端名称',
      initial: terminal.title,
      maxLength: 200,
      confirmLabel: '保存'
    })
    if (answer === null) return
    const title = answer.trim()
    if (!title || title === terminal.title) return
    setError(null)
    try {
      const next = await rpc.call('terminals.rename', { id: terminal.id, title })
      setTerminals((current) => current.map((each) => (each.id === next.id ? next : each)))
    } catch (error) {
      setError(`重命名失败：${failureText(error)}`)
    }
  }

  const closeSelected = useCallback(async () => {
    if (!rpc) return
    const target = terminalsRef.current.find((terminal) => terminal.id === selectedRef.current)
    if (!target) return
    // 运行中的进程先确认；已退出的终端只清掉标签页，直接关闭即可。
    if (!target.exited) {
      const confirmed = await confirmAction({
        title: `关闭终端「${target.title}」？`,
        description: '终端里的进程会立即结束，未保存的输出会丢失。',
        confirmLabel: '关闭终端',
        danger: true
      })
      if (!confirmed) return
    }
    const generation = generationRef.current
    setError(null)
    setBusy(true)
    try {
      if (target.conversationId) {
        // 会话自有的终端交给 core 的 stop：同时停进程和移除标签页。
        await rpc.call('terminals.stop', { conversationId: target.conversationId, id: target.id, close: true })
      } else {
        await rpc.call('terminals.close', { id: target.id })
      }
    } catch (error) {
      if (generation === generationRef.current) setError(`无法关闭终端：${failureText(error)}`)
      return
    } finally {
      if (generation === generationRef.current) setBusy(false)
    }
    if (generation !== generationRef.current) return
    openedIdsRef.current.delete(target.id)
    const remaining = terminalsRef.current.filter((terminal) => terminal.id !== target.id)
    const next = preferredTerminal(remaining, activeCwd, conversationId) ?? remaining.at(-1) ?? null
    commit(remaining, next?.id ?? null)
    if (!next) void openNew()
  }, [rpc, activeCwd, conversationId, commit, openNew])

  useEffect(() => {
    if (!rpc) return
    const generation = ++generationRef.current
    const live = () => generation === generationRef.current
    let loaded = false
    let changed = false
    let autoOpening = false

    const apply = (all: Terminal[], allowOpen: boolean) => {
      if (!live()) return
      const next = relevantTerminals(all, activeCwd, conversationId, openedIdsRef.current)
      const requested = focusRequest.current
      if (requested && next.some((terminal) => terminal.id === requested)) {
        focusRequest.current = null
        commit(next, requested)
        return
      }
      const current = selectedRef.current
      // 选中的终端没变就一直保留同一个 xterm；列表刷新只更新标签和退出标记。
      if (current && next.some((terminal) => terminal.id === current)) {
        commit(next, current)
        return
      }
      const preferred = preferredTerminal(next, activeCwd, conversationId)
      // 初始加载时只认运行中的终端，没有就新开一个；后续刷新选中的终端被外部关掉时，
      // 退而选择剩下的某个终端，不要留下空面板。
      const pick = preferred ?? (allowOpen ? null : next.at(-1) ?? null)
      if (pick) {
        commit(next, pick.id)
        return
      }
      commit(next, null)
      // 一次挂载只自动补开一个终端；open 的返回与 terminals.changed 谁先到都不会再开第二个。
      if (allowOpen && !autoOpening) {
        autoOpening = true
        void openNew()
      }
    }

    const off = rpc.on('terminals.changed', ({ terminals: list }) => {
      changed = true
      const allowOpen = !loaded
      loaded = true
      apply(list, allowOpen)
    })

    // 目录或会话切换后先清空旧选择和本面板开过的终端标记，再拉取新列表。
    openedIdsRef.current.clear()
    commit([], null)
    setError(null)

    void rpc
      .call('terminals.list', {})
      .then((list) => {
        // terminals.changed 比初始快照更新；已经处理过通知就不要再回滚。
        if (!live() || changed) return
        loaded = true
        apply(list, true)
      })
      .catch((error) => {
        if (live()) setError(`无法读取终端：${failureText(error)}`)
      })

    return () => {
      if (generation === generationRef.current) generationRef.current++
      off()
    }
  }, [rpc, activeCwd, conversationId, commit, openNew])

  const selected = terminals.find((terminal) => terminal.id === selectedId) ?? null

  if (!rpc) {
    return (
      <div className="real-terminal-manager">
        <div className="real-terminal-empty">正在连接 core…</div>
      </div>
    )
  }

  return (
    <div className="real-terminal-manager">
      <div className="real-terminal-bar">
        <div className="real-terminal-tabs" role="tablist" aria-label="终端">
          {terminals.map((terminal) => (
            <button
              key={terminal.id}
              type="button"
              role="tab"
              aria-selected={terminal.id === selectedId}
              className="real-terminal-tab"
              title={`${terminal.title}${terminal.command ? ` — ${terminal.command}` : ''}${
                terminal.exited ? '（进程已退出）' : ''
              }`}
              onClick={() => select(terminal.id)}
              onDoubleClick={() => void renameTerminal(terminal)}
            >
              <span className="real-terminal-tab-title">{terminal.title}</span>
              {terminal.exited ? (
                <span className="real-terminal-tab-exited">
                  {terminal.exitCode === null || terminal.exitCode === undefined
                    ? '已退出'
                    : `退出 ${terminal.exitCode}`}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-btn tiny"
          title="新建终端"
          aria-label="新建终端"
          disabled={busy}
          onClick={() => void openNew()}
        >
          <Icon name="plus" size={12} />
        </button>
        <button
          type="button"
          className="icon-btn tiny real-terminal-close"
          title="关闭终端"
          aria-label="关闭终端"
          disabled={busy || !selected}
          onClick={() => void closeSelected()}
        >
          ×
        </button>
      </div>
      <div className="real-terminal-body">
        {selected ? (
          <TerminalView
            key={`${activeCwd}\u0000${conversationId}\u0000${selected.id}`}
            rpc={rpc}
            terminal={selected}
          />
        ) : (
          <div className="real-terminal-empty">还没有终端。新建一个，或从上面的列表选择。</div>
        )}
      </div>
      {error ? <div className="real-terminal-error">{error}</div> : null}
    </div>
  )
}
