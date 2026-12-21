import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { SearchAddon } from '@xterm/addon-search'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal as Xterm } from '@xterm/xterm'
import type { RpcConnection, Terminal } from '@antumi/protocol'
import { createPortal } from 'react-dom'
import { matchesKeybindingAction } from '../app/keybindings-store'
import { useShell } from '../app/store'
import { useCore } from '../core/core'
import { AgentMark } from '../ui/AgentMark'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import { promptAction } from '../ui/prompt'
import { isInside } from './terminal-commands'
import { terminalCopyHandler } from './terminal-copy'
import { findFileLinks, resolveTerminalPath } from './terminal-file-links'
import { findLinks, isLocalPreview, type LinkLine } from './terminal-links'
import { openBrowserTab } from './browser-focus'
import { TerminalCommandsMenu } from './TerminalCommandsMenu'
import { TerminalMenu } from './TerminalMenu'
import { TerminalSearch } from './TerminalSearch'
import { TerminalSettingsMenu } from './TerminalSettingsMenu'
import { useTerminalAttention } from './terminal-attention'
import { mergeTerminalOrder, moveTerminal, readTerminalOrder, rememberTerminalOrder } from './terminal-order'
import { bufferedOutput } from './terminal-output'
import { useTerminalPreferences } from './terminal-preferences'
import { TerminalSelectionAction } from './TerminalSelectionAction'
import {
  forgetKeptTerminal,
  keptTerminalIds,
  subscribeKeptTerminal,
  subscribeTerminalFocus,
  takePendingTerminal
} from './terminal-focus'
import { registerTerminal, unregisterTerminal } from './terminal-registry'
import { trackTerminalSelection, type TerminalSelectionPoint } from './terminal-selection'
import { terminalTheme } from './terminal-theme'
import { TerminalLinkPreviewCard, cachedLinkPreview, rememberLinkPreview, type TerminalLinkPreviewState } from './TerminalLinkPreview'
import './terminal.css'

function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function copyText(text: string, onError: (message: string) => void): Promise<void> {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    onError('复制失败，请重试。')
  }
}

async function pasteText(
  xterm: Xterm,
  onError: (message: string) => void,
  override?: string
): Promise<void> {
  let text = override
  if (text === undefined) {
    try {
      text = await navigator.clipboard.readText()
    } catch {
      onError('无法读取剪贴板，请用系统粘贴。')
      xterm.focus()
      return
    }
  }
  if (!text) {
    xterm.focus()
    return
  }
  if (
    useTerminalPreferences.getState().preferences.confirmMultiLinePaste &&
    /[\r\n]/.test(text)
  ) {
    const lines = text.split(/\r\n|\r|\n/).length
    const confirmed = await confirmAction({
      title: '粘贴多行文本？',
      description: `剪贴板里有 ${lines} 行内容；确认后会原样粘贴到终端，命令仍需要你按 Enter。`,
      details: text.length > 4000 ? `${text.slice(0, 4000)}\n…（已截断）` : text,
      confirmLabel: '粘贴'
    })
    if (!confirmed) {
      xterm.focus()
      return
    }
  }
  xterm.paste(text)
  xterm.focus()
}

/** 拖入文件时把路径变成 shell 能直接使用的文本；有空格时加双引号。 */
function quoteTerminalPath(path: string): string {
  return /\s/.test(path) ? `"${path.replace(/"/g, '\\"')}"` : path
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
      if (keep?.has(terminal.id) || keptTerminalIds().has(terminal.id)) return true
      if (conversationId && terminal.conversationId === conversationId) return true
      if (terminal.conversationId) return false
      return Boolean(cwd) && isInside(terminal.cwd, cwd)
    })
    .sort((left, right) => left.createdAt - right.createdAt)
}

// 初始选中顺序：运行中的 Dev Server（用户打开面板通常就是来看它的）→ 当前会话最近的
// 运行中终端 → 当前目录里已开的交互终端。全部没有时由调用方新开一个。
function exitLabelOf(terminal: Terminal): string {
  if (terminal.exitCode === 0) return '✓'
  if (terminal.exitCode === null || terminal.exitCode === undefined) return '已退出'
  return `退出 ${terminal.exitCode}`
}

function exitFailed(terminal: Terminal): boolean {
  return (
    terminal.exitCode !== null &&
    terminal.exitCode !== undefined &&
    terminal.exitCode !== 0
  )
}

function preferredTerminal(list: Terminal[], cwd: string, conversationId: string): Terminal | null {
  const running = list.filter((terminal) => !terminal.exited)
  const devServer = running.find((terminal) => terminal.title === 'Dev Server')
  if (devServer) return devServer
  const owned = running
    .filter((terminal) => conversationId && terminal.conversationId === conversationId)
    .sort((left, right) => right.createdAt - left.createdAt)
  if (owned[0]) return owned[0]
  const shell = running
    .filter((terminal) => !terminal.conversationId && isInside(terminal.cwd, cwd))
    .sort((left, right) => right.createdAt - left.createdAt)
  return shell[0] ?? null
}

// Web 地址可以被点击；终端换行的长地址先按 isWrapped 拼回整段再匹配。
// 单独成函数是为了让病态长 URL 触发的异常留在 provideLinks 的 try 里。
function terminalLinks(
  xterm: Xterm,
  lineNumber: number,
  cwd: string,
  onPreview: (url: string) => boolean,
  onFile?: (path: string, line?: number, col?: number) => void,
  onHover?: (url: string, event: MouseEvent) => void,
  onLeave?: (url: string) => void
) {
  const buffer = xterm.buffer.active
  let first = lineNumber - 1
  while (first > 0 && buffer.getLine(first)?.isWrapped) first--
  const lines: LinkLine[] = []
  for (let y = first; y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line || (y > first && !line.isWrapped)) break
    lines.push({ text: line.translateToString(false), wrapped: y > first })
  }
  const onLine = (link: { startLine: number; endLine: number }) =>
    link.startLine + first <= lineNumber - 1 && lineNumber - 1 <= link.endLine + first
  const urls = findLinks(lines).filter(onLine)
  const position = (line: number, col: number) => line * 1_000_000 + col
  const files = onFile
    ? findFileLinks(lines).filter((file) => {
        if (!onLine(file)) return false
        const start = position(file.startLine, file.startCol)
        const end = position(file.endLine, file.endCol)
        return !urls.some((url) => {
          const urlStart = position(url.startLine, url.startCol)
          const urlEnd = position(url.endLine, url.endCol)
          return start < urlEnd && urlStart < end
        })
      })
    : []
  if (!urls.length && !files.length) return undefined
  return [
    ...urls.map((link) => ({
      text: link.url,
      range: {
        start: { x: link.startCol + 1, y: link.startLine + first + 1 },
        end: { x: link.endCol, y: link.endLine + first + 1 }
      },
      activate: (_event: MouseEvent, text: string) => {
        onLeave?.(text)
        if (!_event.shiftKey && isLocalPreview(text) && onPreview(text)) return
        // 按住 Shift 可明确选择系统浏览器。
        window.open(text, '_blank', 'noopener,noreferrer')
      },
      ...(onHover ? { hover: (event: MouseEvent, text: string) => onHover(text, event) } : {}),
      ...(onLeave ? { leave: (_event: MouseEvent, text: string) => onLeave(text) } : {})
    })),
    ...files.map((file) => ({
      text: file.path,
      range: {
        start: { x: file.startCol + 1, y: file.startLine + first + 1 },
        end: { x: file.endCol, y: file.endLine + first + 1 }
      },
      activate: (_event: MouseEvent) => {
        onFile?.(resolveTerminalPath(cwd, file.path), file.line, file.col)
      }
    }))
  ]
}

export type TerminalViewHandle = {
  search: () => void
  focus: () => void
}

type TerminalViewProps = {
  rpc: RpcConnection
  terminal: Terminal
  conversationId: string
  active: boolean
  visible: boolean
  focusToken: number
  onError: (message: string) => void
  onRequestClose: (id: string) => void
  onQuote?: (text: string) => void
  onOutput?: () => void
}

// 每个终端保持自己的 xterm。切换标签只隐藏视图，不重建终端，滚动位置、选区和查找状态都还在。
const TerminalView = forwardRef<TerminalViewHandle, TerminalViewProps>(function TerminalView(
  { rpc, terminal, conversationId, active, visible, focusToken, onError, onRequestClose, onQuote, onOutput },
  ref
) {
  const view = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const xtermRef = useRef<Xterm | null>(null)
  const fitRef = useRef<(() => void) | null>(null)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [searchFocusToken, setSearchFocusToken] = useState(0)
  const [menu, setMenu] = useState<{ x: number; y: number; selection: string } | null>(null)
  const [picked, setPicked] = useState<(TerminalSelectionPoint & { text: string }) | null>(null)
  const [linkPreview, setLinkPreview] = useState<TerminalLinkPreviewState | null>(null)
  const linkPreviewRef = useRef<TerminalLinkPreviewState | null>(null)
  linkPreviewRef.current = linkPreview
  const showPreviewTimer = useRef<number | undefined>(undefined)
  const hidePreviewTimer = useRef<number | undefined>(undefined)
  const hoveredLink = useRef<string | null>(null)
  const cardHovered = useRef(false)
  const linkHoverRef = useRef<(url: string, event: MouseEvent) => void>(() => {})
  const linkLeaveRef = useRef<(url: string) => void>(() => {})
  const preferences = useTerminalPreferences((state) => state.preferences)
  const preferencesRef = useRef(preferences)
  preferencesRef.current = preferences
  const sessionId = terminal.sessionId
  // 终端仍在显示时列表可能先拿到退出码；用 ref 保存最新值，避免因此重建 xterm。
  const exitCode = useRef(terminal.exitCode)
  exitCode.current = terminal.exitCode
  const errorRef = useRef(onError)
  errorRef.current = onError
  const previewRef = useRef<(url: string) => boolean>(() => false)
  previewRef.current = (url) => {
    if (!conversationId || useCore.getState().activeId !== conversationId) return false
    void rpc.call('browser.newTab', { conversationId, url }).then((tab) => {
      if (useCore.getState().activeId === conversationId) openBrowserTab(tab.id)
    }).catch((error: unknown) => {
      errorRef.current(error instanceof Error ? error.message : String(error))
    })
    return true
  }
  const closeRef = useRef(onRequestClose)
  closeRef.current = onRequestClose
  const quoteRef = useRef(onQuote)
  quoteRef.current = onQuote
  const outputRef = useRef(onOutput)
  outputRef.current = onOutput
  // 终端里的文件路径点击：确认存在后切到文件页签并定位行号；目录交给系统文件管理器。
  const fileLinkRef = useRef<(path: string, line?: number, col?: number) => void>(() => {})
  fileLinkRef.current = (path, line, col) => {
    if (!conversationId) return
    void rpc
      .call('files.stat', { conversationId, path })
      .then((stat) => {
        if (stat.kind === 'file') {
          window.dispatchEvent(
            new CustomEvent('assay:open-dock-tab', { detail: { tab: 'files' } })
          )
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              window.dispatchEvent(
                new CustomEvent('assay:open-file', {
                  detail: {
                    path,
                    ...(line !== undefined ? { line } : {}),
                    ...(col !== undefined ? { col } : {})
                  }
                })
              )
            })
          })
          return
        }
        if (stat.kind === 'directory') {
          const reveal = window.antumi?.revealFile
          if (reveal) void reveal([path])
        }
      })
      .catch((error) => {
        errorRef.current(`无法打开文件：${failureText(error)}`)
      })
  }

  const hideLinkPreviewSoon = (url?: string) => {
    if (url && hoveredLink.current !== url) return
    if (cardHovered.current) return
    window.clearTimeout(showPreviewTimer.current)
    hoveredLink.current = null
    window.clearTimeout(hidePreviewTimer.current)
    hidePreviewTimer.current = window.setTimeout(() => {
      if (!hoveredLink.current) setLinkPreview(null)
    }, 180)
  }
  const requestLinkPreview = (url: string, x: number, y: number) => {
    const cached = cachedLinkPreview(url)
    if (cached) {
      setLinkPreview({ url, x, y, status: 'ready', data: cached })
      return
    }
    setLinkPreview({ url, x, y, status: 'loading' })
    void rpc
      .call('links.preview', { url })
      .then((data) => {
        rememberLinkPreview(url, data)
        if (hoveredLink.current === url || linkPreviewRef.current?.url === url) {
          setLinkPreview({ url, x, y, status: 'ready', data })
        }
      })
      .catch((reason: unknown) => {
        if (hoveredLink.current === url || linkPreviewRef.current?.url === url) {
          setLinkPreview({ url, x, y, status: 'error', error: failureText(reason) })
        }
      })
  }
  linkHoverRef.current = (url, event) => {
    if (!/^https?:\/\//i.test(url) || !rpc.features.includes('link-previews')) return
    window.clearTimeout(hidePreviewTimer.current)
    hoveredLink.current = url
    if (linkPreviewRef.current?.url === url) return
    window.clearTimeout(showPreviewTimer.current)
    const x = event.clientX
    const y = event.clientY
    // Keep the destination immediate and wait before making a network request on a passing pointer.
    showPreviewTimer.current = window.setTimeout(() => {
      if (hoveredLink.current === url) requestLinkPreview(url, x, y)
    }, 350)
  }
  linkLeaveRef.current = (url) => {
    hideLinkPreviewSoon(url)
  }

  useEffect(() => () => {
    window.clearTimeout(showPreviewTimer.current)
    window.clearTimeout(hidePreviewTimer.current)
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      search: () => {
        setFindOpen(true)
        setSearchFocusToken((value) => value + 1)
      },
      focus: () => xtermRef.current?.focus()
    }),
    []
  )

  // 用户主动打开/切回终端、运行代码块后把焦点交给 xterm；查找条打开时焦点留在输入框。
  useEffect(() => {
    if (!active || !visible || findOpen) return
    const frame = requestAnimationFrame(() => {
      // 视图从 hidden 恢复时 ResizeObserver 不一定会补一次尺寸，主动 fit 后再聚焦。
      fitRef.current?.()
      xtermRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [active, visible, focusToken, findOpen])

  useEffect(() => {
    if (!active || !visible) setMenu(null)
    if (!active || !visible) setPicked(null)
    if (!active || !visible) {
      hoveredLink.current = null
      cardHovered.current = false
      window.clearTimeout(showPreviewTimer.current)
      window.clearTimeout(hidePreviewTimer.current)
      setLinkPreview(null)
    }
  }, [active, visible])

  // 查找条开着时切回终端，把焦点放回输入框，而不是 xterm。
  useEffect(() => {
    if (active && visible && findOpen) setSearchFocusToken((value) => value + 1)
  }, [active, visible, findOpen])

  // 设置面板改字号/行高/光标/回滚时即时作用到所有已打开的终端。
  useEffect(() => {
    const xterm = xtermRef.current
    if (!xterm) return
    const metricsChanged =
      xterm.options.fontSize !== preferences.fontSize ||
      xterm.options.lineHeight !== preferences.lineHeight
    xterm.options.fontSize = preferences.fontSize
    xterm.options.lineHeight = preferences.lineHeight
    xterm.options.cursorStyle = preferences.cursorStyle
    xterm.options.scrollback = preferences.scrollback
    if (metricsChanged) {
      requestAnimationFrame(() => {
        fitRef.current?.()
        xterm.refresh(0, Math.max(0, xterm.rows - 1))
      })
    }
  }, [preferences])

  useEffect(() => {
    const element = host.current
    if (!element) return

    let disposed = false
    const xterm = new Xterm({
      allowProposedApi: true,
      fontSize: preferences.fontSize,
      lineHeight: preferences.lineHeight,
      cursorStyle: preferences.cursorStyle,
      fontFamily: token('--mono', 'monospace'),
      cursorBlink: true,
      macOptionIsMeta: false,
      macOptionClickForcesSelection: true,
      // PTY 已经带 CRLF；convertEol 会把全屏程序里单独的 LF 也改写，交给终端自己处理。
      scrollback: preferences.scrollback,
      theme: terminalTheme()
    })
    xtermRef.current = xterm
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
        paintSurface(theme.background ?? token('--code-bg', '#141619'))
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
    fitRef.current = safeFit
    const unicode = new Unicode11Addon()
    xterm.loadAddon(unicode)
    try {
      xterm.unicode.activeVersion = '11'
    } catch {
      // 旧版本 xterm 不支持时保持默认宽度规则。
    }
    const search = new SearchAddon()
    xterm.loadAddon(search)
    searchAddonRef.current = search
    xterm.open(element)
    safeFit()
    paintSurface(terminalTheme().background ?? token('--code-bg', '#141619'))

    // 字体可能是异步加载的；加载完成后重新量一次单元格，避免列宽一直是 fallback 字体的。
    const remeasure = () => {
      void document.fonts
        .load(`${xterm.options.fontSize}px ${xterm.options.fontFamily}`)
        .then(() => {
          if (!disposed) safeFit()
        }, () => {})
    }
    try {
      if (!document.fonts.check(`${xterm.options.fontSize}px ${xterm.options.fontFamily}`)) remeasure()
    } catch {
      // FontFaceSet 的 check 在个别环境会拒绝复杂字体栈；不阻塞终端打开。
    }

    // 终端自己的键盘语义：有选区时 Ctrl+C 复制，否则保留 SIGINT；Ctrl+Shift+V 粘贴，
    // Ctrl/Cmd+F 打开终端内查找。stopPropagation 防止触发聊天/输入框的全局快捷键。
    const copyHandler = terminalCopyHandler({
      getSelection: () => xterm.getSelection(),
      writeText: (text) => void copyText(text, errorRef.current)
    })
    xterm.attachCustomKeyEventHandler((event) => {
      if (!copyHandler(event)) {
        event.preventDefault()
        event.stopPropagation()
        return false
      }
      // 复制要在 keydown/keyup 上都拦截；粘贴和查找只处理一次 keydown，且避开输入法组合。
      if (event.type !== 'keydown' || event.isComposing) return true
      const command = (event.ctrlKey || event.metaKey) && !event.altKey
      if (matchesKeybindingAction('find-in-chat', event) || (command && event.key.toLowerCase() === 'f')) {
        event.preventDefault()
        event.stopPropagation()
        setFindOpen(true)
        setSearchFocusToken((value) => value + 1)
        return false
      }
      if (command && event.shiftKey && event.key.toLowerCase() === 'v') {
        event.preventDefault()
        event.stopPropagation()
        void pasteText(xterm, errorRef.current)
        return false
      }
      return true
    })

    const links = xterm.registerLinkProvider({
      provideLinks(lineNumber, callback) {
        try {
          callback(
            terminalLinks(
              xterm,
              lineNumber,
              terminal.cwd,
              (url) => previewRef.current(url),
              (path, line, col) => fileLinkRef.current(path, line, col),
              (url, event) => linkHoverRef.current(url, event),
              (url) => linkLeaveRef.current(url)
            )
          )
        } catch {
          callback(undefined)
        }
      }
    })

    const output = bufferedOutput(xterm)
    let ready = false
    let exitShown = false
    const showExit = (code: number | null) => {
      if (disposed || exitShown) return
      exitShown = true
      xterm.write(`\r\n[进程退出 ${code ?? '?'}]\r\n`)
    }

    const offData = rpc.on('sessions.data', (payload) => {
      if (payload.sessionId !== sessionId) return
      output.data(payload)
      if (payload.data) outputRef.current?.()
    })
    const offExit = rpc.on('sessions.exit', (payload) => {
      if (payload.sessionId === sessionId) showExit(payload.exitCode)
    })
    // 只有 attach 完成后才转发输入，避免首屏缓存尚未写入时按键先到。
    const input = xterm.onData((data) => {
      setPicked(null)
      if (ready && !disposed) void rpc.call('sessions.write', { sessionId, data }).catch(() => {})
    })
    const resize = xterm.onResize(({ cols, rows }) => {
      if (ready && !disposed) void rpc.call('sessions.resize', { sessionId, cols, rows }).catch(() => {})
    })
    // 用鼠标选中一段输出后，在选区附近提供“引用到对话”；右键菜单也有同样入口。
    const stopPicking = trackTerminalSelection({
      element,
      frame: view.current ?? element,
      getSelection: () => xterm.getSelection(),
      onPicked: (point) => {
        const text = xterm.getSelection().trim()
        if (text && preferencesRef.current.copyOnSelect) {
          void copyText(text, errorRef.current)
        }
        setPicked(point && text && quoteRef.current ? { ...point, text } : null)
      }
    })
    const selection = xterm.onSelectionChange(() => {
      if (!xterm.hasSelection()) setPicked(null)
    })
    const scroll = xterm.onScroll(() => setPicked(null))
    // 原生 Ctrl+V / 菜单粘贴也走同一个多行确认；单行让 xterm 保持原生行为。
    const nativePaste = (event: ClipboardEvent) => {
      if (!preferencesRef.current.confirmMultiLinePaste) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (!/[\r\n]/.test(text)) return
      event.preventDefault()
      event.stopPropagation()
      void pasteText(xterm, errorRef.current, text)
    }
    element.addEventListener('paste', nativePaste, true)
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
        // 只有 attach 完成后才允许外部向这个 xterm 输入命令，避免首屏缓冲阶段丢键。
        registerTerminal(sessionId, xterm)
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
      output.dispose()
      input.dispose()
      resize.dispose()
      stopPicking()
      selection.dispose()
      scroll.dispose()
      element.removeEventListener('paste', nativePaste, true)
      links.dispose()
      unregisterTerminal(sessionId, xterm)
      fitRef.current = null
      searchAddonRef.current = null
      xtermRef.current = null
      // 卸载只解除订阅，不关闭终端：用户切走或切回时进程应当继续运行。
      void rpc.call('sessions.detach', { sessionId }).catch(() => {})
      window.clearTimeout(themeTimer)
      darkQuery.removeEventListener('change', applyTheme)
      themeObserver.disconnect()
      xterm.dispose()
    }
  }, [rpc, sessionId])

  const closeFind = () => {
    setFindOpen(false)
    xtermRef.current?.focus()
  }

  const openMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (preferencesRef.current.rightClickPaste) {
      const xterm = xtermRef.current
      if (xterm) void pasteText(xterm, errorRef.current)
      return
    }
    // 右键可能清掉 xterm 选区；在打开菜单时就把要复制的文本取下来。
    setMenu({
      x: event.clientX,
      y: event.clientY,
      selection: xtermRef.current?.getSelection() ?? ''
    })
  }

  const drop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const xterm = xtermRef.current
    if (!xterm) return
    const paths = [...event.dataTransfer.files]
      .map((file) => {
        try {
          // Electron 32+ no longer exposes File.path; the preload maps it to the core path.
          return window.antumi?.pathForFile?.(file) || (file as File & { path?: string }).path || ''
        } catch {
          return ''
        }
      })
      .filter((path): path is string => Boolean(path))
    if (paths.length) {
      xterm.paste(paths.map(quoteTerminalPath).join(' '))
      xterm.focus()
      return
    }
    const text = event.dataTransfer.getData('text/plain')
    if (text) void pasteText(xterm, errorRef.current, text)
  }

  return (
    <div
      ref={view}
      className="real-terminal-view"
      hidden={!active}
      onContextMenu={openMenu}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes('text/plain')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={drop}
    >
      <TerminalSearch
        addon={searchAddonRef.current}
        open={findOpen}
        focusToken={searchFocusToken}
        onClose={closeFind}
      />
      <div className="real-terminal-surface">
        <div className="real-terminal" ref={host} />
      </div>
      {picked && onQuote ? (
        <TerminalSelectionAction at={picked} frame={view.current}>
          <button
            type="button"
            className="real-terminal-selection-quote"
            title="把选中的输出引用到对话"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onQuote(picked.text)
              setPicked(null)
              xtermRef.current?.focus()
            }}
          >
            引用到对话
          </button>
        </TerminalSelectionAction>
      ) : null}
      {linkPreview ? createPortal(
        <TerminalLinkPreviewCard
          state={linkPreview}
          onEnter={() => {
            cardHovered.current = true
            window.clearTimeout(hidePreviewTimer.current)
            hoveredLink.current = linkPreview.url
          }}
          onLeave={() => {
            cardHovered.current = false
            hideLinkPreviewSoon()
          }}
          onRetry={() => requestLinkPreview(linkPreview.url, linkPreview.x, linkPreview.y)}
        />,
        document.body
      ) : null}
      {menu ? (
        <TerminalMenu
          x={menu.x}
          y={menu.y}
          hasSelection={Boolean(menu.selection)}
          onCopy={() => {
            void copyText(menu.selection, errorRef.current)
            xtermRef.current?.focus()
          }}
          onPaste={() => {
            const xterm = xtermRef.current
            if (xterm) void pasteText(xterm, errorRef.current)
          }}
          onQuote={
            onQuote && menu.selection
              ? () => {
                  onQuote(menu.selection)
                  xtermRef.current?.focus()
                }
              : undefined
          }
          onSelectAll={() => {
            xtermRef.current?.selectAll()
            xtermRef.current?.focus()
          }}
          onClear={() => {
            xtermRef.current?.clear()
            xtermRef.current?.focus()
          }}
          onClose={() => setMenu(null)}
          onCloseTerminal={() => closeRef.current(terminal.id)}
        />
      ) : null}
    </div>
  )
})

export function TerminalPanel({
  cwd,
  conversationId = '',
  visible = true
}: {
  cwd: string
  conversationId?: string
  visible?: boolean
}) {
  const rpc = useCore((state) => state.rpc)
  const conversations = useCore((state) => state.conversations)
  const insertComposerQuote = useShell((state) => state.insertComposerQuote)
  const unread = useTerminalAttention((state) => state.unread)
  const markUnread = useTerminalAttention((state) => state.mark)
  const clearUnread = useTerminalAttention((state) => state.clear)
  const [terminals, setTerminals] = useState<Terminal[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())
  const [focusToken, setFocusToken] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [commandsAt, setCommandsAt] = useState<{ x: number; y: number } | null>(null)
  const commandsButton = useRef<HTMLButtonElement>(null)
  const [settingsAt, setSettingsAt] = useState<{ x: number; y: number } | null>(null)
  const settingsButton = useRef<HTMLButtonElement>(null)
  const [order, setOrder] = useState<string[]>(() => readTerminalOrder(conversationId))
  const [draggingTab, setDraggingTab] = useState<string | null>(null)
  const [dropTab, setDropTab] = useState<string | null>(null)
  const terminalsRef = useRef<Terminal[]>([])
  const selectedRef = useRef<string | null>(null)
  const openedIdsRef = useRef<Set<string>>(new Set())
  const openingRef = useRef(false)
  const generationRef = useRef(0)
  const focusRequest = useRef<string | null>(null)
  const viewRefs = useRef<Map<string, TerminalViewHandle>>(new Map())
  // 面板隐藏时列表照样更新，但不能在后台自动新开终端或抢焦点。
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const loadedRef = useRef(false)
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
    setFocusToken((value) => value + 1)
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

  // 工作树面板可能打开当前 cwd 之外的终端；已挂载的面板重新取一次列表并选中它。
  useEffect(() => subscribeKeptTerminal((id) => {
    if (!rpc) return
    if (terminalsRef.current.some((terminal) => terminal.id === id)) return
    void rpc
      .call('terminals.list', {})
      .then((list) => {
        const next = relevantTerminals(list, activeCwd, conversationId, openedIdsRef.current)
        if (!next.some((terminal) => terminal.id === id)) return
        focusRequest.current = null
        commit(next, id)
      })
      .catch(() => {})
  }), [rpc, activeCwd, conversationId, commit])

  // 已显示过的终端保持挂载，切换标签只显示/隐藏，不再从 daemon 重放输出。
  useEffect(() => {
    if (!selectedId) return
    setShown((current) => (current.has(selectedId) ? current : new Set(current).add(selectedId)))
  }, [selectedId])

  useEffect(() => {
    const present = new Set(terminals.map((terminal) => terminal.id))
    setShown((current) => {
      const next = [...current].filter((id) => present.has(id))
      return next.length === current.size ? current : new Set(next)
    })
  }, [terminals])

  // Dock 切回终端标签时把焦点交给当前 xterm；面板隐藏时不抢焦点。
  useEffect(() => {
    if (!visible || !selectedId) return
    setFocusToken((value) => value + 1)
  }, [visible, selectedId])

  // 用户看到选中的终端后清掉它的未读点；其他标签仍保留，直到被选中。
  useEffect(() => {
    if (visible && selectedId) clearUnread(selectedId)
  }, [visible, selectedId, clearUnread])

  // 窗口在后台时输出也算未读；回到应用后清掉当前终端的点。
  useEffect(() => {
    const clearCurrent = () => {
      if (visible && selectedRef.current) clearUnread(selectedRef.current)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') clearCurrent()
    }
    window.addEventListener('focus', clearCurrent)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', clearCurrent)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [visible, clearUnread])

  const openNew = useCallback(async () => {
    if (!rpc || openingRef.current) return
    openingRef.current = true
    const generation = generationRef.current
    setError(null)
    setBusy(true)
    try {
      const opened = await rpc.call('terminals.open', {
        ...(activeCwd ? { cwd: activeCwd } : {})
      })
      if (generation !== generationRef.current) return
      openedIdsRef.current.add(opened.id)
      // terminals.changed 可能已先一步把新终端放进列表，这里按 id 去重。
      const merged = [...terminalsRef.current.filter((terminal) => terminal.id !== opened.id), opened]
      const next = relevantTerminals(merged, activeCwd, conversationId, openedIdsRef.current)
      focusRequest.current = null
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
      terminalsRef.current = terminalsRef.current.map((each) => (each.id === next.id ? next : each))
      setTerminals((current) => current.map((each) => (each.id === next.id ? next : each)))
    } catch (error) {
      setError(`重命名失败：${failureText(error)}`)
    }
  }

  const closeTerminal = useCallback(async (id: string) => {
    if (!rpc) return
    const target = terminalsRef.current.find((terminal) => terminal.id === id)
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
    const current = selectedRef.current
    // 关掉非当前标签时保持当前终端；关掉当前标签才按原来的优先级换一个。
    const preserved = current && current !== target.id
      ? remaining.find((terminal) => terminal.id === current) ?? null
      : null
    const next =
      preserved ??
      preferredTerminal(remaining, activeCwd, conversationId) ??
      remaining.at(-1) ??
      null
    commit(remaining, next?.id ?? null)
    clearUnread(target.id)
    forgetKeptTerminal(target.id)
    if (!next) void openNew()
  }, [rpc, activeCwd, conversationId, commit, openNew, clearUnread])

  useEffect(() => {
    if (!rpc) return
    const generation = ++generationRef.current
    const live = () => generation === generationRef.current
    let loaded = false
    let changed = false
    let autoOpening = false

    const apply = (all: Terminal[], allowOpen: boolean) => {
      if (!live()) return
      loadedRef.current = true
      useTerminalAttention.getState().retain(new Set(all.map((terminal) => terminal.id)))
      const next = relevantTerminals(all, activeCwd, conversationId, openedIdsRef.current)
      const requested = focusRequest.current
      if (requested && next.some((terminal) => terminal.id === requested)) {
        focusRequest.current = null
        commit(next, requested)
        return
      }
      // 外部正在等待一个刚 open 的终端；等它出现在列表里再选，不要先补开第二个。
      if (focusRequest.current) {
        const current = selectedRef.current
        commit(next, current && next.some((terminal) => terminal.id === current) ? current : null)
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
      if (allowOpen && visibleRef.current && !autoOpening && !openingRef.current) {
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
    loadedRef.current = false
    openedIdsRef.current.clear()
    setShown(new Set())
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

  // 面板在后台加载完一个新会话后，等用户真正切回来再选终端；没有就补开一个。
  useEffect(() => {
    if (!visible || !loadedRef.current || selectedRef.current || focusRequest.current) return
    const next = relevantTerminals(terminalsRef.current, activeCwd, conversationId, openedIdsRef.current)
    const preferred = preferredTerminal(next, activeCwd, conversationId)
    if (preferred) {
      commit(next, preferred.id)
      return
    }
    if (!openingRef.current) void openNew()
  }, [visible, activeCwd, conversationId, commit, openNew])

  useEffect(() => {
    setOrder(readTerminalOrder(conversationId))
  }, [conversationId])

  useEffect(() => {
    if (!visible) {
      setCommandsAt(null)
      setSettingsAt(null)
    }
  }, [visible])

  useEffect(() => {
    setCommandsAt(null)
  }, [selectedId])

  const selected = terminals.find((terminal) => terminal.id === selectedId) ?? null
  const orderedTerminals = useMemo(() => {
    const byId = new Map(terminals.map((terminal) => [terminal.id, terminal]))
    return mergeTerminalOrder(
      terminals.map((terminal) => terminal.id),
      order
    )
      .map((id) => byId.get(id))
      .filter((terminal): terminal is Terminal => Boolean(terminal))
  }, [terminals, order])
  const kept = orderedTerminals.filter(
    (terminal) => terminal.id === selectedId || shown.has(terminal.id)
  )
  const reorderTab = (from: string, to: string) => {
    const ids = orderedTerminals.map((terminal) => terminal.id)
    const next = moveTerminal(ids, from, to)
    setOrder(next)
    rememberTerminalOrder(conversationId, next)
  }
  const commandsSupported = rpc?.features.includes('terminal-commands') ?? false
  // 保存命令只发给可以交互的 shell；Agent 自己的终端不是让用户输命令的地方。
  const commandsTerminal =
    selected && !selected.conversationId && !selected.command ? selected : null

  if (!rpc) {
    return (
      <div className="real-terminal-manager">
        <div className="real-terminal-empty">正在连接 core…</div>
      </div>
    )
  }

  return (
    <div
      className="real-terminal-manager"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        if (!matchesKeybindingAction('find-in-chat', event)) return
        event.preventDefault()
        if (selectedId) viewRefs.current.get(selectedId)?.search()
      }}
    >
      <div className="real-terminal-bar">
        <div className="real-terminal-tabs" role="tablist" aria-label="终端">
          {orderedTerminals.map((terminal) => {
            const conversation = terminal.conversationId
              ? conversations.find((each) => each.id === terminal.conversationId)
              : undefined
            const agent = conversation?.agent ?? null
            return (
              <div
                key={terminal.id}
                role="presentation"
                className="real-terminal-tab"
                data-active={terminal.id === selectedId || undefined}
                data-dragging={draggingTab === terminal.id || undefined}
                data-drop-target={dropTab === terminal.id || undefined}
                draggable
                onDragStart={(event) => {
                  setDraggingTab(terminal.id)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', terminal.id)
                }}
                onDragOver={(event) => {
                  if (!draggingTab || draggingTab === terminal.id) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  setDropTab(terminal.id)
                }}
                onDragLeave={() =>
                  setDropTab((current) => (current === terminal.id ? null : current))
                }
                onDrop={(event) => {
                  event.preventDefault()
                  const from = draggingTab ?? event.dataTransfer.getData('text/plain')
                  setDraggingTab(null)
                  setDropTab(null)
                  if (from && from !== terminal.id) reorderTab(from, terminal.id)
                }}
                onDragEnd={() => {
                  setDraggingTab(null)
                  setDropTab(null)
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={terminal.id === selectedId}
                  className="real-terminal-tab-main"
                  draggable
                  title={`${terminal.title}${terminal.command ? ` — ${terminal.command}` : ''}${
                    terminal.exited ? '（进程已退出）' : ''
                  }`}
                  onClick={() => select(terminal.id)}
                  onDoubleClick={() => void renameTerminal(terminal)}
                >
                  {terminal.conversationId ? <AgentMark agent={agent} size={10} /> : null}
                  {unread.has(terminal.id) ? (
                    <span className="real-terminal-tab-unread" title="有新输出" aria-label="有新输出" />
                  ) : null}
                  <span className="real-terminal-tab-title">{terminal.title}</span>
                  {terminal.exited ? (
                    <span
                      className="real-terminal-tab-exited"
                      data-failed={exitFailed(terminal) || undefined}
                    >
                      {exitLabelOf(terminal)}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className="real-terminal-tab-close"
                  title={`关闭「${terminal.title}」`}
                  aria-label={`关闭「${terminal.title}」`}
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation()
                    void closeTerminal(terminal.id)
                  }}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
        <button
          ref={commandsButton}
          type="button"
          className="icon-btn tiny"
          title={commandsTerminal ? '保存的命令' : '保存的命令仅用于交互终端'}
          aria-label="保存的命令"
          disabled={!commandsSupported || !commandsTerminal}
          onClick={(event) => {
            if (commandsAt) {
              setCommandsAt(null)
              return
            }
            const rect = event.currentTarget.getBoundingClientRect()
            setCommandsAt({ x: rect.right - 348, y: rect.bottom + 4 })
          }}
        >
          <Icon name="list" size={12} />
        </button>
        <button
          type="button"
          className="icon-btn tiny"
          title="查找终端输出"
          aria-label="查找终端输出"
          disabled={!selectedId}
          onClick={() => {
            if (selectedId) viewRefs.current.get(selectedId)?.search()
          }}
        >
          <Icon name="search" size={12} />
        </button>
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
          ref={settingsButton}
          type="button"
          className="icon-btn tiny"
          title="终端设置"
          aria-label="终端设置"
          onClick={(event) => {
            if (settingsAt) {
              setSettingsAt(null)
              return
            }
            const rect = event.currentTarget.getBoundingClientRect()
            setSettingsAt({ x: rect.right - 304, y: rect.bottom + 4 })
          }}
        >
          <Icon name="gear" size={12} />
        </button>
        <button
          type="button"
          className="icon-btn tiny real-terminal-close"
          title="关闭终端"
          aria-label="关闭终端"
          disabled={busy || !selected}
          onClick={() => {
            if (selectedId) void closeTerminal(selectedId)
          }}
        >
          ×
        </button>
      </div>
      <div className="real-terminal-body">
        {kept.map((terminal) => (
          <TerminalView
            key={terminal.sessionId}
            ref={(handle) => {
              if (handle) viewRefs.current.set(terminal.id, handle)
              else viewRefs.current.delete(terminal.id)
            }}
            rpc={rpc}
            terminal={terminal}
            conversationId={conversationId}
            active={terminal.id === selectedId}
            visible={visible}
            focusToken={focusToken}
            onError={setError}
            onRequestClose={(id) => void closeTerminal(id)}
            {...(conversationId
              ? { onQuote: (text: string) => insertComposerQuote({ author: '终端', text }) }
              : {})}
            onOutput={() => {
              const background =
                document.visibilityState === 'hidden' || !document.hasFocus()
              if (!visible || selectedId !== terminal.id || background) {
                markUnread(terminal.id)
              }
            }}
          />
        ))}
        {!selected ? (
          <div className="real-terminal-empty">还没有终端。新建一个，或从上面的列表选择。</div>
        ) : null}
      </div>
      {error ? <div className="real-terminal-error">{error}</div> : null}
      {commandsAt && commandsTerminal && rpc ? (
        <TerminalCommandsMenu
          rpc={rpc}
          terminal={commandsTerminal}
          x={commandsAt.x}
          y={commandsAt.y}
          anchor={commandsButton.current}
          onClose={() => setCommandsAt(null)}
        />
      ) : null}
      {settingsAt ? (
        <TerminalSettingsMenu
          x={settingsAt.x}
          y={settingsAt.y}
          anchor={settingsButton.current}
          onClose={() => setSettingsAt(null)}
        />
      ) : null}
    </div>
  )
}
