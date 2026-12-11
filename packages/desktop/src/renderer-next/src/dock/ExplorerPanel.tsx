import { create } from 'zustand'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type UIEvent } from 'react'
import type { ChangedFile, DirectoryEntry, DirectoryListing, ProjectContentSearchResult, ProjectFileMatch } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { useKeybindingLabel } from '../app/keybindings-store'
import { Markdown } from '../ui/Markdown'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import { closedFile, EMPTY_EXPLORER_TABS, openedFile, patchedFile, updateExplorerTabs, useExplorerTabs, type ExplorerFileTab } from './file-tabs'
import {
  forgetClosedView,
  rememberClosedView,
  takeFileRestore,
  useFileRestoreRequest,
  type ClosedFileView
} from './closed-views'
import { parseFileTarget, scrollToLineInElement } from './file-target'
import { diskTextOf, readFileFormat } from './file-format'
import type { CodeEditorHandle } from './CodeEditor'
import { useCodeWrap } from '../ui/code-wrap'
import './explorer.css'

function parentOf(path: string): string | null {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : null
}

const CODE_LANGUAGE: Record<string, string> = { ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', json: 'json', css: 'css', html: 'html', py: 'python', cs: 'csharp', sql: 'sql', sh: 'bash', yml: 'yaml', yaml: 'yaml', xml: 'xml', go: 'go', rs: 'rust', java: 'java' }

function codeLanguage(path: string): string | null {
  return CODE_LANGUAGE[path.split('.').at(-1)?.toLowerCase() ?? ''] ?? null
}

function fencedCode(text: string, language: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${language}
${text}
${fence}`
}

function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path)
}

// 文件图标按类型分组，颜色在 explorer.css 里由 token 混出低饱和品牌色。
type FileTone = 'code' | 'data' | 'doc' | 'style' | 'image' | 'plain'

function fileTone(path: string): FileTone {
  const extension = path.split('.').at(-1)?.toLowerCase() ?? ''
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'go', 'rs', 'java', 'cs', 'py', 'rb', 'php', 'swift', 'kt', 'c', 'h', 'cpp', 'hpp', 'sql', 'sh', 'ps1'].includes(extension)) return 'code'
  if (['json', 'jsonc', 'yml', 'yaml', 'toml', 'ini', 'env'].includes(extension)) return 'data'
  if (['md', 'mdx', 'markdown', 'txt', 'rst'].includes(extension)) return 'doc'
  if (['css', 'scss', 'sass', 'less', 'styl'].includes(extension)) return 'style'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp', 'avif'].includes(extension)) return 'image'
  return 'plain'
}

const GIT_LETTER: Record<ChangedFile['kind'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: 'U' }
const GIT_LABEL: Record<ChangedFile['kind'], string> = { added: '已新增', modified: '已修改', deleted: '已删除', renamed: '已重命名', untracked: '未跟踪' }

// 把 git 返回的相对路径接回项目根；分隔符跟根目录保持一致。
type ExplorerContextMenu = {
  x: number
  y: number
  path: string
  name: string
  kind: 'file' | 'directory'
}

function relativePathOf(root: string, path: string): string | null {
  const base = root.replace(/[\\/]+$/, '')
  if (!base) return null
  if (path === base) return ''
  const prefix = base.endsWith('\\') || base.endsWith('/') ? base : `${base}${base.includes('\\') ? '\\' : '/'}`
  return path.startsWith(prefix) ? path.slice(prefix.length) : null
}

function pathUnder(root: string, relative: string): string {
  const separator = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${separator}${relative.split('/').join(separator)}`
}

function sameFolder(left: string, right: string): boolean {
  return left.replace(/[\\/]+$/, '') === right.replace(/[\\/]+$/, '')
}

// 文件行右侧的 Git 状态字母与软链接标记；没有数据时整块不占位。
function ExplorerTail({ git, symlink }: { git?: ChangedFile['kind']; symlink?: boolean }) {
  if (!git && !symlink) return null
  return (
    <span className="explorer-row-tail">
      {git ? (
        <span className="explorer-git" data-kind={git} title={`Git：${GIT_LABEL[git]}`}>
          {GIT_LETTER[git]}
        </span>
      ) : null}
      {symlink ? <span className="explorer-tag">link</span> : null}
    </span>
  )
}

// 一个已加载的目录；'error' 只表示这次读取失败，刷新后会重试。
type Listing = DirectoryListing | 'error'

// 打开文件后要定位到的行（1-based）和列；只用于文本文件。
type LineTarget = { path: string; line: number; col?: number }
// 从关闭视图恢复时的阅读位置和展示模式；未保存草稿不会恢复，重新读取磁盘内容。
type FileRestore = Pick<ClosedFileView, 'scrollTop' | 'scrollLeft' | 'source'>

// 树在会话之间保留的部分：根、展开集合和已读到的目录。
// 标签草稿仍在 file-tabs 里；这里只负责导航，切换 Dock 页签或会话回来时不必重新展开。
type ExplorerNav = {
  root: string
  expanded: Record<string, boolean>
  listings: Record<string, Listing>
}

const EMPTY_EXPLORER_NAV: ExplorerNav = { root: '', expanded: {}, listings: {} }
const EMPTY_EXPANDED: Record<string, boolean> = {}
const EMPTY_LISTINGS: Record<string, Listing> = {}
const useExplorerNav = create<Record<string, ExplorerNav>>()(() => ({}))

// 只替换目标会话，未变化的会话保持原引用，其他订阅者不会跟着重渲染。
function updateExplorerNav(id: string, change: (state: ExplorerNav) => ExplorerNav): void {
  if (!id) return
  useExplorerNav.setState((all) => {
    const before = all[id] ?? EMPTY_EXPLORER_NAV
    const next = change(before)
    return next === before ? all : { [id]: next }
  })
}

// 目录在前、同类按名称排序，和后端返回的顺序无关，保证展开前后行位置稳定。
function sortEntries(entries: readonly DirectoryEntry[]): DirectoryEntry[] {
  return [...entries].sort((left, right) => {
    if (left.kind !== right.kind) {
      if (left.kind === 'directory') return -1
      if (right.kind === 'directory') return 1
    }
    return left.name.localeCompare(right.name)
  })
}

type TreeRow =
  | { kind: 'directory' | 'file' | 'other'; path: string; name: string; depth: number; symlink: boolean }
  | { kind: 'note'; path: string; name: string; depth: number }

// 把“展开集合 + 已加载目录”摊平成可滚动的一列行。
// 只递归已展开的目录，子目录的读取由调用方懒加载；未知目录先显示读取中，失败则显示原因。
function treeRows(root: string, expanded: Record<string, boolean>, listings: Record<string, Listing>): TreeRow[] {
  if (!root) return []
  const rows: TreeRow[] = [{ kind: 'directory', path: root, name: nameOf(root), depth: 0, symlink: false }]
  if (!expanded[root]) return rows
  const walk = (folder: string, depth: number) => {
    const listing = listings[folder]
    if (listing === undefined) {
      rows.push({ kind: 'note', path: `${folder}\0loading`, name: '正在读取…', depth })
      return
    }
    if (listing === 'error') {
      rows.push({ kind: 'note', path: `${folder}\0error`, name: '无法读取这个文件夹', depth })
      return
    }
    const entries = sortEntries(listing.entries)
    if (entries.length === 0) rows.push({ kind: 'note', path: `${folder}\0empty`, name: '空文件夹', depth })
    for (const entry of entries) {
      rows.push({ kind: entry.kind, path: entry.path, name: entry.name, depth, symlink: entry.symlink })
      if (entry.kind === 'directory' && expanded[entry.path]) walk(entry.path, depth + 1)
    }
    if (listing.truncated) rows.push({ kind: 'note', path: `${folder}\0truncated`, name: '文件太多，只显示了一部分', depth })
  }
  walk(root, 1)
  return rows
}

// 当前文件所在目录及其祖先（不含根），用于在重新打开面板时把文件重新显示出来。
function ancestorsWithin(root: string, path: string): string[] {
  const ancestors: string[] = []
  let current = parentOf(path)
  while (current && current.length > root.length && current.startsWith(root)) {
    ancestors.push(current)
    current = parentOf(current)
  }
  return ancestors
}

// 树列表的滚动位置不进 zustand：滚动时高频更新会把整棵树重渲染，这里只按会话记住内存值。
const treeScroll = new Map<string, number>()

// CodeMirror 和语言包比文件树大得多；只在真正点「编辑」时加载，打开 Dock 不背这块包。
const CodeEditor = lazy(() =>
  import('./CodeEditor').then((module) => ({ default: module.CodeEditor }))
)

export function ExplorerPanel({ conversationId, root }: { conversationId: string; root: string }) {
  const rpc = useCore((state) => state.rpc)
  const insertComposer = useShell((state) => state.insertComposer)
  const notify = useShell((state) => state.notify)
  // 标签按会话持久化：Dock 切到别的页签会卸载本组件，草稿不能跟着组件一起消失。
  const tabsState = useExplorerTabs((state) => state[conversationId] ?? EMPTY_EXPLORER_TABS)
  const nav = useExplorerNav((state) => state[conversationId] ?? EMPTY_EXPLORER_NAV)
  // 重新打开关闭视图时，RealDock 先切到 Files 页签再放入请求；面板可能在下一帧才挂载，所以从 store 取。
  const fileRestore = useFileRestoreRequest((state) => state[conversationId] ?? null)
  const [error, setError] = useState<string | null>(null)
  const [savingPath, setSavingPath] = useState<string | null>(null)
  // 干净标签被磁盘更新后短暂提示；有草稿的标签用标签内的 diskChanged 常驻提醒。
  const [diskNotice, setDiskNotice] = useState<{ path: string; text: string } | null>(null)
  const [contextMenu, setContextMenu] = useState<ExplorerContextMenu | null>(null)
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState<ProjectFileMatch[]>([])
  // The same query searches names and contents; the two answer independently so one failing (an
  // older core without content search, a project that cannot be read) leaves the other usable.
  const [content, setContent] = useState<ProjectContentSearchResult | null>(null)
  const [searchingFiles, setSearchingFiles] = useState(false)
  const [searchingContent, setSearchingContent] = useState(false)
  const [contentError, setContentError] = useState<string | null>(null)
  // 刷新时递增，旧的在途请求按 key 丢弃，避免旧目录内容覆盖刚刷新出来的列表。
  const [reload, setReload] = useState(0)
  // 保存后递增，重新取一次 git 状态；不牵连目录列表。
  const [gitNonce, setGitNonce] = useState(0)
  // 从内容搜索、命令面板或文件链接点进来时，打开后要定位的行。
  const [lineTarget, setLineTarget] = useState<LineTarget | null>(null)
  const [gitKinds, setGitKinds] = useState<Record<string, ChangedFile['kind']>>({})
  // 视图切换只改行高密度；默认 30px 的舒适视图，紧凑视图给长目录留更多行。
  const [dense, setDense] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const previewRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const codeEditor = useRef<CodeEditorHandle>(null)
  const [wrap, setWrap] = useCodeWrap()
  // 同一帧内连按 Ctrl+S 时 savingPath 还没重渲染，用 ref 挡住重复写入。
  const savingRef = useRef(false)
  // 轮询文件 mtime 时避免上一轮还没结束就开下一轮。
  const pollingRef = useRef(false)
  // 目录只请求一次；key 含会话、根和刷新次数，切走后返回的旧响应自然失效。
  const requested = useRef<{ key: string; paths: Set<string> }>({ key: '', paths: new Set() })
  const restoredKey = useRef<string | null>(null)
  // 重开面板只恢复滚动位置，不把树拉回文件；只有同一会话里真正切换文件才揭示。
  const previousActiveKey = useRef<string | null>(null)
  const revealPending = useRef<string | null>(null)

  const tabs = tabsState.tabs
  const active = tabs.find((tab) => tab.path === tabsState.active) ?? null
  const activePath = active?.path ?? null
  // 保存组合来自统一注册表；按钮提示和编辑器按键读同一份覆盖值。
  const saveShortcut = useKeybindingLabel('save-file')
  const query = search.trim()
  // An older core only knows name search; hide the content section instead of calling a method it
  // would reject.
  const contentSearchSupported = rpc?.features.includes('file-content-search') ?? false
  // 根还没初始化完时按空树渲染，初始化 effect 会补上根并默认展开。
  const ready = nav.root === root
  const expanded = ready ? nav.expanded : EMPTY_EXPANDED
  const listings = ready ? nav.listings : EMPTY_LISTINGS

  useEffect(() => {
    if (!diskNotice) return
    const timer = window.setTimeout(() => setDiskNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [diskNotice])

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 捕获阶段先吃掉 Esc：只关菜单，不要同时触发聊天/请求卡片的“停止”。
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    const onPointer = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.explorer-context-menu')) return
      close()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('scroll', close, true)
    }
  }, [contextMenu])

  // 每个会话/根一份初始导航；根变了（例如任务刚开始切进 worktree）就重新从根展开。
  useEffect(() => {
    if (!conversationId || !root) return
    updateExplorerNav(conversationId, (state) => (state.root === root ? state : { root, expanded: { [root]: true }, listings: {} }))
  }, [conversationId, root])

  // 懒加载：根和所有展开的目录各读一次。已读到或正在请求的跳过；刷新后 key 变化会重新读取。
  useEffect(() => {
    if (!rpc || !conversationId || !root || nav.root !== root) return
    const key = `${conversationId}\0${root}\0${reload}`
    if (requested.current.key !== key) requested.current = { key, paths: new Set() }
    const folders = [root]
    for (const [path, open] of Object.entries(expanded)) {
      if (open) folders.push(path)
    }
    for (const folder of folders) {
      if (listings[folder] !== undefined || requested.current.paths.has(folder)) continue
      requested.current.paths.add(folder)
      void rpc
        .call('files.list', { conversationId, path: folder })
        .then(
          (listing) => {
            if (requested.current.key !== key) return
            updateExplorerNav(conversationId, (state) =>
              state.root === root ? { ...state, listings: { ...state.listings, [folder]: listing } } : state
            )
          },
          () => {
            if (requested.current.key !== key) return
            updateExplorerNav(conversationId, (state) =>
              state.root === root ? { ...state, listings: { ...state.listings, [folder]: 'error' } } : state
            )
          }
        )
    }
  }, [rpc, conversationId, root, nav.root, expanded, listings, reload])

  useEffect(() => {
    if (!rpc || !conversationId || query.length < 2) {
      setMatches([])
      setContent(null)
      setSearchingFiles(false)
      setSearchingContent(false)
      setContentError(null)
      return
    }
    let disposed = false
    setSearchingFiles(true)
    setSearchingContent(contentSearchSupported)
    setContentError(null)
    // The old rows go now: they answer the previous text, not what is in the box while this runs.
    setContent(null)
    const timer = setTimeout(() => {
      void rpc
        .call('conversations.searchFiles', { id: conversationId, query })
        .then((found) => {
          if (!disposed) setMatches(found.slice(0, 40))
        })
        .catch(() => {
          if (!disposed) setMatches([])
        })
        .finally(() => {
          if (!disposed) setSearchingFiles(false)
        })
      if (!contentSearchSupported) {
        setSearchingContent(false)
        return
      }
      void rpc
        .call('conversations.searchContent', { id: conversationId, query })
        .then((found) => {
          if (!disposed) setContent(found)
        })
        .catch((reason) => {
          if (disposed) return
          setContent(null)
          setContentError(reason instanceof Error ? reason.message : '内容搜索失败')
        })
        .finally(() => {
          if (!disposed) setSearchingContent(false)
        })
    }, 180)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [rpc, conversationId, query, contentSearchSupported])

  // Git 状态只取当前会话项目根下的未提交改动；根是 worktree 或取不到数据时保持为空，不伪造字母。
  useEffect(() => {
    // 先清掉上一个会话的字母，等新数据回来再显示，避免切换瞬间串状态。
    setGitKinds({})
    if (!rpc || !conversationId || !root) return
    let disposed = false
    void rpc
      .call('conversations.changes', { id: conversationId })
      .then((folders) => {
        if (disposed) return
        const next: Record<string, ChangedFile['kind']> = {}
        for (const folder of folders) {
          if (!sameFolder(folder.path, root)) continue
          for (const file of folder.files) next[pathUnder(root, file.path)] = file.kind
        }
        setGitKinds(next)
      })
      .catch(() => {
        if (!disposed) setGitKinds({})
      })
    return () => {
      disposed = true
    }
  }, [rpc, conversationId, root, reload, gitNonce])

  // 更多菜单点外面收起，避免菜单浮在文件列表上挡住点击。
  useEffect(() => {
    if (!moreOpen) return
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !moreRef.current?.contains(event.target)) setMoreOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [moreOpen])

  const rows = useMemo(() => treeRows(root, expanded, listings), [root, expanded, listings])

  // 切换标签后恢复该标签的阅读位置；依赖只取路径和展示模式，滚动时更新 scrollTop 不会触发重置。
  useLayoutEffect(() => {
    const element = previewRef.current?.querySelector<HTMLElement>('[data-scroll]')
    if (!element) return
    element.scrollTop = active?.scrollTop ?? 0
    element.scrollLeft = active?.scrollLeft ?? 0
  }, [activePath, active?.editing, active?.source, active?.binary?.kind])

  // 重新打开面板时恢复树滚动位置；目录逐个加载完之前不要标记完成，等列表够高再补一次。
  useLayoutEffect(() => {
    const element = listRef.current
    if (!element) return
    const key = `${conversationId}\0${root}`
    if (restoredKey.current === key) return
    const target = treeScroll.get(conversationId) ?? 0
    if (target > 0 && element.scrollHeight < target + element.clientHeight) return
    element.scrollTop = target
    restoredKey.current = key
  }, [conversationId, root, rows])

  // 打开文件后定位到请求的行：
  // - 编辑态：CodeEditor 自己按 line/col 放光标和滚动；
  // - 预览态：按渲染后的文本节点滚到目标行，Markdown 行号对不上时退回按比例滚动。
  // 用 RAF 等标签内容先挂载；定位一次后清空请求，之后普通滚动不会反复跳回。
  useEffect(() => {
    if (!active || !lineTarget || lineTarget.path !== active.path) return
    const target = lineTarget
    if (active.binary) {
      setLineTarget(null)
      return
    }
    if (active.editing) return
    const frame = requestAnimationFrame(() => {
      const host = previewRef.current
      if (!host) return
      const scroller = host.querySelector<HTMLElement>('[data-scroll]')
      if (scroller) scrollToLineInElement(scroller, active.text, target.line, target.col ?? 1)
      // 在滚动完成后再清空请求；提前 setState 会让 effect 清理取消掉这一帧。
      setLineTarget(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [active, lineTarget])

  // 当前文件被重新打开时展开它的祖先目录，让高亮行重新出现在树里。
  // 只在当前文件变化或根初始化时执行；用户之后手动折叠不会被这里反复打开。
  useEffect(() => {
    if (!conversationId || !root || !activePath || nav.root !== root || !activePath.startsWith(root)) return
    const ancestors = ancestorsWithin(root, activePath)
    updateExplorerNav(conversationId, (state) => {
      if (state.root !== root) return state
      let changed = !state.expanded[root]
      const next = { ...state.expanded, [root]: true }
      for (const ancestor of ancestors) {
        if (!next[ancestor]) {
          next[ancestor] = true
          changed = true
        }
      }
      return changed ? { ...state, expanded: next } : state
    })
  }, [conversationId, root, activePath, nav.root])

  // 同一会话里切换当前文件时记下待揭示的目标；首次挂载和切换会话都不记，滚动位置优先。
  useEffect(() => {
    const key = `${conversationId}\0${activePath ?? ''}`
    if (previousActiveKey.current === null) {
      previousActiveKey.current = key
      return
    }
    if (previousActiveKey.current === key) return
    const sameConversation = previousActiveKey.current.startsWith(`${conversationId}\0`)
    previousActiveKey.current = key
    revealPending.current = sameConversation && activePath ? activePath : null
  }, [activePath, conversationId])

  // 待揭示的行出现后再滚动到可见位置；目录是懒加载的，行可能晚于 activePath 一步出现。
  useEffect(() => {
    const target = revealPending.current
    if (!target || !listRef.current) return
    const row = listRef.current.querySelector<HTMLElement>(`[data-path="${CSS.escape(target)}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    revealPending.current = null
  }, [activePath, conversationId, rows])

  const saveTreeScroll = (event: UIEvent<HTMLDivElement>) => {
    // 搜索结果用的是同一个滚动盒；别让搜索时的位置覆盖掉树的阅读位置。
    if (query.length < 2) treeScroll.set(conversationId, event.currentTarget.scrollTop)
  }

  const saveScroll = (event: UIEvent<HTMLElement>) => {
    const path = active?.path
    if (!path) return
    const { scrollTop, scrollLeft } = event.currentTarget
    updateExplorerTabs(conversationId, (state) => patchedFile(state, path, { scrollTop, scrollLeft }))
  }

  const openFile = async (
    path: string,
    name: string,
    target?: { line?: number; col?: number },
    restore?: FileRestore
  ): Promise<boolean> => {
    if (!rpc || !conversationId) return false
    // 只接受正整数行号；0 或 NaN 当作“只打开文件”，免得滚到错误位置。
    const wanted =
      target?.line !== undefined && Number.isInteger(target.line) && target.line > 0
        ? { path, line: target.line, ...(target.col !== undefined && target.col > 0 ? { col: target.col } : {}) }
        : null
    // 已打开的文件只切过去，避免重新读取覆盖尚未保存的草稿；同时记下要定位的行。
    if (useExplorerTabs.getState()[conversationId]?.tabs.some((tab) => tab.path === path)) {
      updateExplorerTabs(conversationId, (state) => {
        const opened = restore
          ? patchedFile(state, path, {
              scrollTop: restore.scrollTop,
              scrollLeft: restore.scrollLeft,
              source: restore.source
            })
          : state
        return { ...opened, active: path }
      })
      setLineTarget(wanted)
      return true
    }
    setError(null)
    setLineTarget(wanted)
    try {
      const read = await rpc.call('files.read', { conversationId, path })
      if (read.kind === 'text') {
        const formatted = readFileFormat(read.text, read)
        const mtimeMs = read.mtimeMs ?? null
        updateExplorerTabs(conversationId, (state) =>
          openedFile(state, {
            path,
            text: formatted.text,
            draft: formatted.text,
            mtimeMs,
            dirty: false,
            editing: false,
            binary: null,
            source: restore?.source ?? false,
            scrollTop: restore?.scrollTop ?? 0,
            scrollLeft: restore?.scrollLeft ?? 0,
            bom: formatted.bom,
            lineEnding: formatted.lineEnding,
            mixedLineEndings: formatted.mixedLineEndings,
            diskChanged: false,
            missing: false
          })
        )
        return true
      }
      try {
        const preview = await rpc.call('files.preview', { conversationId, path })
        updateExplorerTabs(conversationId, (state) =>
          openedFile(state, {
            path,
            text: '',
            draft: '',
            mtimeMs: null,
            dirty: false,
            editing: false,
            binary: preview,
            source: false,
            scrollTop: restore?.scrollTop ?? 0,
            scrollLeft: restore?.scrollLeft ?? 0
          })
        )
        return true
      } catch {
        setLineTarget(null)
        setError(`无法读取 ${name}：${read.reason}`)
        return false
      }
    } catch (reason) {
      setLineTarget(null)
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    }
  }

  // 恢复关闭的文件标签：请求由 RealDock 放入，这里取走后重新读盘。
  // 读取失败说明文件或工作区已经不存在，顺手清掉这条历史，避免之后再点到一个坏入口。
  useEffect(() => {
    if (!fileRestore) return
    const request = takeFileRestore(conversationId, fileRestore.id)
    if (!request) return
    void openFile(
      request.path,
      nameOf(request.path),
      request.line !== undefined ? { line: request.line, col: request.col } : undefined,
      { scrollTop: request.scrollTop, scrollLeft: request.scrollLeft, source: request.source }
    ).then((opened) => {
      // 成功或失败都消费掉这条历史：失败说明文件已不存在，成功则视图已经打开。
      if (!opened) setError(`重新打开失败：${request.path} 已不存在或无法读取。`)
      forgetClosedView(request.id)
    })
  }, [fileRestore, conversationId, openFile])

  // A file link in the transcript asks the files panel to open its file, on a line when given.
  useEffect(() => {
    const onOpen = (event: Event) => {
      if (!(event instanceof CustomEvent)) return
      const detail: unknown = event.detail
      if (!detail || typeof detail !== 'object' || !('path' in detail) || typeof detail.path !== 'string') return
      // 路径本身可能带 `:line[:col]`；事件里的 line/col 优先，兼容旧的只传 path 的调用方。
      const parsed = parseFileTarget(detail.path)
      const path = parsed?.path ?? detail.path
      const line =
        'line' in detail && typeof detail.line === 'number' && Number.isInteger(detail.line) && detail.line > 0
          ? detail.line
          : parsed?.line
      const col =
        'col' in detail && typeof detail.col === 'number' && Number.isInteger(detail.col) && detail.col > 0
          ? detail.col
          : parsed?.col
      void openFile(path, nameOf(path), line !== undefined ? { line, col } : undefined)
    }
    window.addEventListener('assay:open-file', onOpen)
    return () => window.removeEventListener('assay:open-file', onOpen)
  }, [openFile])

  const toggleDirectory = (path: string) => {
    updateExplorerNav(conversationId, (state) => {
      if (state.root !== root) return state
      return { ...state, expanded: { ...state.expanded, [path]: !state.expanded[path] } }
    })
  }

  const revealDirectory = (path: string) => {
    setSearch('')
    updateExplorerNav(conversationId, (state) => {
      if (state.root !== root) return state
      const next = { ...state.expanded, [root]: true, [path]: true }
      for (const ancestor of ancestorsWithin(root, path)) next[ancestor] = true
      return { ...state, expanded: next }
    })
  }

  const choose = async (row: TreeRow) => {
    if (row.kind === 'directory') {
      toggleDirectory(row.path)
      return
    }
    if (row.kind === 'file') await openFile(row.path, row.name)
  }

  const chooseMatch = async (match: ProjectFileMatch) => {
    if (match.kind === 'directory') {
      revealDirectory(match.path)
      return
    }
    await openFile(match.path, match.relative)
  }

  // 上下键在当前可见行之间移动；左右键只对目录生效，和常见文件树一致。
  const focusRow = (direction: 1 | -1) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-tree-row]') ?? [])]
    const index = rows.findIndex((row) => row === document.activeElement)
    if (index === -1) {
      rows[0]?.focus()
      return
    }
    rows[Math.max(0, Math.min(rows.length - 1, index + direction))]?.focus()
  }

  const openContextMenu = (
    event: { preventDefault: () => void; stopPropagation: () => void; clientX: number; clientY: number },
    path: string,
    name: string,
    kind: 'file' | 'directory'
  ) => {
    event.preventDefault()
    event.stopPropagation()
    // 菜单贴着指针，但不要跑出窗口右边或下边。
    setContextMenu({
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 210)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 190)),
      path,
      name,
      kind
    })
  }

  const copyPath = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify('路径已复制')
    } catch {
      notify('复制路径失败')
    }
  }

  const desktopAction = async (action: (() => Promise<unknown>) | undefined, label: string) => {
    if (!action) {
      notify(`${label}在当前环境不可用`)
      return
    }
    try {
      await action()
    } catch (error) {
      notify(`${label}失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>, row: TreeRow) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      if (row.kind !== 'file' && row.kind !== 'directory') return
      const box = event.currentTarget.getBoundingClientRect()
      openContextMenu(
        { preventDefault: () => {}, stopPropagation: () => {}, clientX: box.left + 12, clientY: box.bottom },
        row.path,
        row.name,
        row.kind
      )
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusRow(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (row.kind !== 'directory') return
    if (event.key === 'ArrowRight' && !expanded[row.path]) {
      event.preventDefault()
      toggleDirectory(row.path)
    } else if (event.key === 'ArrowLeft' && expanded[row.path]) {
      event.preventDefault()
      toggleDirectory(row.path)
    }
  }

  const refreshList = () => {
    setError(null)
    setReload((value) => value + 1)
    updateExplorerNav(conversationId, (state) => (state.root === root ? { ...state, listings: {} } : state))
  }

  // 折叠所有子目录、保留根打开，长目录一键回到顶层。
  const collapseAll = () => {
    updateExplorerNav(conversationId, (state) => (state.root === root ? { ...state, expanded: { [root]: true } } : state))
  }

  const closeTab = async (tab: ExplorerFileTab) => {
    // 未保存的草稿会随标签一起丢弃，先让用户确认；确认后才关闭，与关闭终端一类动作保持一致。
    if (tab.dirty) {
      const confirmed = await confirmAction({
        title: `关闭「${nameOf(tab.path)}」？`,
        description: '这个文件有未保存的修改，关闭后会丢失。',
        confirmLabel: '放弃修改并关闭',
        danger: true
      })
      if (!confirmed) return
    }
    // 关闭后仍可从“重新打开上次关闭的视图”回到这个文件：只记阅读位置，未保存草稿不会恢复。
    rememberClosedView({
      kind: 'file',
      conversationId,
      path: tab.path,
      ...(root ? { project: root } : {}),
      ...(lineTarget?.path === tab.path
        ? { line: lineTarget.line, ...(lineTarget.col !== undefined ? { col: lineTarget.col } : {}) }
        : {}),
      scrollTop: tab.scrollTop,
      scrollLeft: tab.scrollLeft,
      source: tab.source
    })
    updateExplorerTabs(conversationId, (state) => closedFile(state, tab.path))
  }

  const startEditing = (tab: ExplorerFileTab) => {
    updateExplorerTabs(conversationId, (state) => patchedFile(state, tab.path, { draft: tab.text, editing: true, dirty: false }))
    setError(null)
  }

  const cancelEditing = (tab: ExplorerFileTab) => {
    // 取消等于放弃这次草稿，回到磁盘上的内容；切换标签不会走到这里，草稿仍会保留。
    updateExplorerTabs(conversationId, (state) => patchedFile(state, tab.path, { draft: tab.text, editing: false, dirty: false }))
  }

  const save = async (tab: ExplorerFileTab, force = false, override?: string) => {
    if (!rpc || !conversationId || savingRef.current || tab.missing) return
    const text = override ?? tab.draft
    // 编辑器里是 LF；写回磁盘时恢复打开时的 CRLF 和 BOM。
    const diskText = diskTextOf({ draft: text, bom: tab.bom, lineEnding: tab.lineEnding })
    const applySaved = (mtimeMs: number) => {
      updateExplorerTabs(conversationId, (state) => {
        // 保存请求期间用户可能又改了草稿：只把磁盘基线推进到刚写入的 text，草稿保持最新。
        const current = state.tabs.find((each) => each.path === tab.path)
        const dirty = Boolean(current && current.draft !== text)
        return patchedFile(state, tab.path, {
          text,
          mtimeMs,
          dirty,
          editing: dirty,
          diskChanged: false,
          missing: false
        })
      })
      // 刚写入的文件可能从 U 变成 M，重新取一次状态字母。
      setGitNonce((value) => value + 1)
    }
    savingRef.current = true
    setSavingPath(tab.path)
    setError(null)
    try {
      const result = await rpc.call('files.write', {
        conversationId,
        path: tab.path,
        text: diskText,
        expectedMtimeMs: force ? null : tab.mtimeMs
      })
      if (result.kind === 'saved') {
        applySaved(result.mtimeMs)
        return
      }
      // 用户已经在上方提示里选择覆盖时不再追问第二次。
      if (force) {
        setError('保存失败：文件已被删除，或仍在被其他程序修改。')
        return
      }
      // 文件在编辑期间被别的程序改过：先确认是否覆盖，确认后不再带旧 mtime 重写一次。
      // 这与旧壳的「覆盖」入口一致，避免唯一一份未保存草稿只能丢弃。
      const confirmed = await confirmAction({
        title: '覆盖磁盘上的文件？',
        description: '文件已被其他程序修改。用当前草稿覆盖后，对方的修改会丢失，且无法恢复。',
        confirmLabel: '覆盖并保存',
        danger: true
      })
      if (!confirmed) {
        setError('文件已被其他程序修改；这次没有保存。')
        return
      }
      const overwritten = await rpc.call('files.write', {
        conversationId,
        path: tab.path,
        text: diskText,
        expectedMtimeMs: null
      })
      if (overwritten.kind === 'saved') applySaved(overwritten.mtimeMs)
      else setError('保存失败：文件已被删除，或仍在被其他程序修改。')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      savingRef.current = false
      setSavingPath(null)
    }
  }

  // 重新从磁盘读取一个标签。有草稿时必须由用户明确确认；自动轮询只处理干净标签。
  const reloadFromDisk = useCallback(async (tab: ExplorerFileTab, confirmDirty = false): Promise<boolean> => {
    if (!rpc || !conversationId) return false
    if (tab.dirty) {
      if (!confirmDirty) return false
      const confirmed = await confirmAction({
        title: '重新加载磁盘上的文件？',
        description: '未保存的修改会丢失，无法恢复。',
        confirmLabel: '丢弃修改并重新加载',
        danger: true
      })
      if (!confirmed) return false
    }
    try {
      setError(null)
      const read = await rpc.call('files.read', { conversationId, path: tab.path })
      if (read.kind !== 'text') {
        setError(`无法重新加载 ${nameOf(tab.path)}：${read.reason}`)
        return false
      }
      // 读取期间用户可能刚开始输入：自动重载遇到新草稿就放弃，交给下一轮提示。
      const latest = useExplorerTabs
        .getState()
        [conversationId]?.tabs.find((each) => each.path === tab.path)
      if (!latest || (latest.dirty && !confirmDirty)) return false
      const formatted = readFileFormat(read.text, read)
      updateExplorerTabs(conversationId, (state) =>
        patchedFile(state, tab.path, {
          text: formatted.text,
          draft: formatted.text,
          mtimeMs: read.mtimeMs ?? null,
          dirty: false,
          bom: formatted.bom,
          lineEnding: formatted.lineEnding,
          mixedLineEndings: formatted.mixedLineEndings,
          diskChanged: false,
          missing: false,
          resetToken: (latest.resetToken ?? 0) + 1
        })
      )
      setDiskNotice({ path: tab.path, text: '已从磁盘重新加载' })
      setGitNonce((value) => value + 1)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    }
  }, [rpc, conversationId])

  // 打开中的文本标签每 2.5 秒查一次 mtime：干净标签自动重载，有草稿的只提示，绝不静默覆盖。
  useEffect(() => {
    if (!rpc || !conversationId || !rpc.features.includes('file-stat')) return
    let disposed = false
    const check = async () => {
      if (disposed || pollingRef.current || savingRef.current) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const current = useExplorerTabs.getState()[conversationId]?.tabs ?? []
      const watched = current.filter((tab) => !tab.binary && tab.mtimeMs !== null)
      if (!watched.length) return
      pollingRef.current = true
      try {
        for (const snapshot of watched) {
          if (disposed) return
          const info = await rpc
            .call('files.stat', { conversationId, path: snapshot.path })
            .catch(() => null)
          if (disposed || !info) continue
          const latest = useExplorerTabs.getState()[conversationId]?.tabs.find(
            (tab) => tab.path === snapshot.path
          )
          if (!latest) continue
          if (info.kind !== 'file' || info.mtimeMs === null) {
            if (!latest.missing) {
              updateExplorerTabs(conversationId, (state) =>
                patchedFile(state, latest.path, { missing: true, diskChanged: true })
              )
            }
            continue
          }
          if (info.mtimeMs === latest.mtimeMs) {
            if (latest.missing || latest.diskChanged) {
              updateExplorerTabs(conversationId, (state) =>
                patchedFile(state, latest.path, { missing: false, diskChanged: false })
              )
            }
            continue
          }
          if (latest.dirty) {
            if (!latest.diskChanged && !latest.missing) {
              updateExplorerTabs(conversationId, (state) =>
                patchedFile(state, latest.path, { diskChanged: true })
              )
            }
            continue
          }
          await reloadFromDisk(latest)
        }
      } finally {
        pollingRef.current = false
      }
    }
    const timer = window.setInterval(() => void check(), 2500)
    const focus = () => void check()
    const visibility = () => {
      if (document.visibilityState === 'visible') void check()
    }
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', visibility)
    void check()
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [rpc, conversationId, reloadFromDisk])

  const markdown = Boolean(active && isMarkdown(active.path))
  const language = active ? codeLanguage(active.path) : null

  return (
    <div className="explorer" data-dense={dense || undefined}>
      <div className="explorer-toolbar">
        <Icon name="folder" size={13} className="explorer-root-icon" />
        <span className="explorer-root" title={root}>
          {root ? nameOf(root) : '未打开项目'}
        </span>
        <div className="explorer-view-switch" role="group" aria-label="视图切换">
          <button type="button" className="explorer-view-btn" title="舒适视图" aria-label="舒适视图" aria-pressed={!dense} onClick={() => setDense(false)}>
            <Icon name="list" size={13} />
          </button>
          <button type="button" className="explorer-view-btn" title="紧凑视图" aria-label="紧凑视图" aria-pressed={dense} onClick={() => setDense(true)}>
            <Icon name="layout" size={13} />
          </button>
        </div>
        <button type="button" className="icon-btn tiny" title="刷新文件列表" aria-label="刷新文件列表" disabled={!root} onClick={refreshList}>
          <Icon name="refresh" size={13} />
        </button>
        <div className="explorer-more-wrap" ref={moreRef}>
          <button
            type="button"
            className="icon-btn tiny"
            title="更多"
            aria-label="更多"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <Icon name="dots" size={13} />
          </button>
          {moreOpen ? (
            <div className="explorer-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => { collapseAll(); setMoreOpen(false) }}>
                折叠全部目录
              </button>
              <button type="button" role="menuitem" onClick={() => { refreshList(); setMoreOpen(false) }}>
                刷新文件列表
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="explorer-search-row">
        <Icon name="search" size={13} className="explorer-search-icon" />
        <input
          className="explorer-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="搜索文件名或内容…"
          aria-label="搜索项目文件"
        />
      </div>
      {error ? <div className="note real-error">{error}</div> : null}
      <div className="explorer-list" ref={listRef} role="tree" aria-label="项目文件" onScroll={saveTreeScroll}>
        {query.length >= 2 ? (
          <>
            <div className="explorer-section" role="presentation">
              <span>文件</span>
              {!searchingFiles ? <span className="explorer-section-count">{matches.length}</span> : null}
            </div>
            {matches.map((match) => (
              <button
                key={match.path}
                type="button"
                role="treeitem"
                data-tree-row
                data-active={match.path === activePath || undefined}
                className="explorer-row"
                onClick={() => void chooseMatch(match)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault()
                    focusRow(event.key === 'ArrowDown' ? 1 : -1)
                  }
                }}
                title={match.path}
              >
                <span className="explorer-chevron" aria-hidden="true" />
                <Icon
                  name={match.kind === 'directory' ? 'folder' : 'file'}
                  size={13}
                  className={`explorer-kind ${match.kind === 'directory' ? 'explorer-kind-dir' : `explorer-kind-${fileTone(match.path)}`}`}
                />
                <span className="explorer-name">{match.relative}</span>
                <ExplorerTail git={match.kind === 'file' ? gitKinds[match.path] : undefined} />
              </button>
            ))}
            {!matches.length && !searchingFiles ? <div className="explorer-note">没有匹配的文件</div> : null}
            {searchingFiles ? <div className="explorer-note">正在搜索文件…</div> : null}
            {contentSearchSupported ? (
              <>
                <div className="explorer-section" role="presentation">
                  <span>内容</span>
                  {!searchingContent && !contentError ? <span className="explorer-section-count">{content?.matches.length ?? 0}</span> : null}
                </div>
                {searchingContent ? <div className="explorer-note">正在搜索内容…</div> : null}
                {contentError ? <div className="explorer-note explorer-note-error">{contentError}</div> : null}
                {content?.matches.map((match, index) => (
                  <button
                    key={`${match.path}:${match.lineNumber}:${index}`}
                    type="button"
                    role="treeitem"
                    data-tree-row
                    className="explorer-row explorer-content-row"
                    title={`${match.path}:${match.lineNumber}`}
                    onClick={() => void openFile(match.path, match.relative, { line: match.lineNumber })}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault()
                        focusRow(event.key === 'ArrowDown' ? 1 : -1)
                      }
                    }}
                  >
                    <span className="explorer-chevron" aria-hidden="true" />
                    <Icon name="file" size={13} className={`explorer-kind explorer-kind-${fileTone(match.path)}`} />
                    <span className="explorer-content-text">
                      <span className="explorer-content-file">
                        <span>{match.relative}</span>
                        <span className="explorer-content-line">:{match.lineNumber}</span>
                      </span>
                      <span className="explorer-content-preview">{match.preview}</span>
                    </span>
                  </button>
                ))}
                {!content?.matches.length && !searchingContent && !contentError ? <div className="explorer-note">没有匹配的内容</div> : null}
                {content?.truncated ? <div className="explorer-note">结果较多，仅显示前 {content.matches.length} 条</div> : null}
              </>
            ) : null}
          </>
        ) : (
          <>
            {rows.map((row) =>
              row.kind === 'note' ? (
                <div key={row.path} className="explorer-note" role="presentation">
                  {Array.from({ length: row.depth }, (_, index) => (
                    <span key={index} className="explorer-indent" aria-hidden="true" />
                  ))}
                  <span className="explorer-note-text">{row.name}</span>
                </div>
              ) : (
                <button
                  key={row.path}
                  type="button"
                  role="treeitem"
                  data-tree-row
                  data-kind={row.kind}
                  data-path={row.path}
                  data-active={row.path === activePath || undefined}
                  aria-level={row.depth + 1}
                  aria-expanded={row.kind === 'directory' ? Boolean(expanded[row.path]) : undefined}
                  aria-selected={row.path === activePath}
                  className="explorer-row"
                  disabled={row.kind === 'other'}
                  title={row.path}
                  onClick={() => void choose(row)}
                  onKeyDown={(event) => onRowKeyDown(event, row)}
                  onContextMenu={(event) => {
                    if (row.kind === 'file' || row.kind === 'directory') {
                      openContextMenu(event, row.path, row.name, row.kind)
                    }
                  }}
                >
                  {Array.from({ length: row.depth }, (_, index) => (
                    <span key={index} className="explorer-indent" aria-hidden="true" />
                  ))}
                  <span className="explorer-chevron" data-open={row.kind === 'directory' && expanded[row.path] ? true : undefined} aria-hidden="true">
                    {row.kind === 'directory' ? <Icon name="chevron" size={12} /> : null}
                  </span>
                  <Icon
                    name={row.kind === 'directory' ? 'folder' : 'file'}
                    size={13}
                    className={`explorer-kind ${row.kind === 'directory' ? 'explorer-kind-dir' : `explorer-kind-${fileTone(row.path)}`}`}
                  />
                  <span className="explorer-name">{row.name}</span>
                  <ExplorerTail git={row.kind === 'file' ? gitKinds[row.path] : undefined} symlink={row.symlink} />
                </button>
              )
            )}
            {!root ? <div className="explorer-note">这个会话没有可浏览的项目目录</div> : null}
          </>
        )}
      </div>
      {active ? (
        <div className="explorer-preview" ref={previewRef}>
          <div className="explorer-tabs" role="tablist" aria-label="打开的文件">
            {tabs.map((tab) => (
              <div
                className="explorer-tab"
                key={tab.path}
                role="presentation"
                data-active={tab.path === tabsState.active || undefined}
                data-dirty={tab.dirty || undefined}
                onContextMenu={(event) =>
                  openContextMenu(event, tab.path, nameOf(tab.path), 'file')
                }
              >
                <button
                  type="button"
                  role="tab"
                  className="explorer-tab-name"
                  aria-selected={tab.path === tabsState.active}
                  title={tab.dirty ? `${tab.path}（未保存）` : tab.path}
                  onClick={() => updateExplorerTabs(conversationId, (state) => ({ ...state, active: tab.path }))}
                >
                  <span className="explorer-tab-label">{nameOf(tab.path)}</span>
                  {tab.dirty ? <span className="explorer-tab-dirty" aria-label="有未保存的修改">•</span> : null}
                </button>
                <button type="button" className="explorer-tab-close" aria-label={`关闭 ${nameOf(tab.path)}`} title="关闭" onClick={() => void closeTab(tab)}>
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="explorer-preview-head">
            <span className="mono" title={active.path}>{nameOf(active.path)}</span>
            {active.binary ? null : active.editing ? (
              <>
                <button
                  type="button"
                  className="btn small ghost"
                  title="查找文件内容"
                  onClick={() => codeEditor.current?.search()}
                >
                  查找
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  aria-pressed={wrap}
                  title={wrap ? '关闭自动换行' : '自动换行'}
                  onClick={() => setWrap(!wrap)}
                >
                  换行
                </button>
                <button
                  type="button"
                  className="btn small primary"
                  title={saveShortcut ? `保存（${saveShortcut}）` : '保存'}
                  disabled={savingPath === active.path || active.missing}
                  onClick={() => void save(active)}
                >
                  {savingPath === active.path ? '保存中…' : '保存'}
                </button>
                <button type="button" className="btn small ghost" disabled={savingPath === active.path} onClick={() => cancelEditing(active)}>
                  取消
                </button>
              </>
            ) : (
              <>
                {markdown ? (
                  <button
                    type="button"
                    className="btn small"
                    aria-pressed={active.source}
                    onClick={() => updateExplorerTabs(conversationId, (state) => patchedFile(state, active.path, { source: !active.source }))}
                  >
                    {active.source ? '预览' : '原文'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => {
                    const selected = window.getSelection()?.toString().trim() ?? ''
                    insertComposer(
                      [
                        `文件：${active.path}`,
                        selected ? `选中内容：\n${selected}` : '',
                        '请基于这个文件继续处理。'
                      ]
                        .filter(Boolean)
                        .join('\n\n')
                    )
                  }}
                >
                  交给 Agent
                </button>
                <button type="button" className="btn small" disabled={active.missing} onClick={() => startEditing(active)}>
                  编辑
                </button>
              </>
            )}
          </div>
          {active.diskChanged || active.missing ? (
            <div className="explorer-disk-warning" role="alert">
              <span>
                {active.missing
                  ? '文件已在磁盘上被删除。'
                  : '文件已在磁盘上被修改，当前草稿不会自动覆盖它。'}
              </span>
              <span className="explorer-disk-actions">
                {!active.missing ? (
                  <button type="button" onClick={() => void reloadFromDisk(active, true)}>
                    重新加载
                  </button>
                ) : null}
                {!active.missing && active.dirty ? (
                  <button type="button" className="is-danger" onClick={() => void save(active, true)}>
                    用我的内容覆盖
                  </button>
                ) : null}
                {active.missing ? (
                  <button type="button" onClick={() => void closeTab(active)}>
                    关闭标签
                  </button>
                ) : null}
              </span>
            </div>
          ) : null}
          {diskNotice?.path === active.path ? (
            <div className="explorer-disk-notice" role="status">
              <span>{diskNotice.text}</span>
              <button type="button" aria-label="关闭提示" onClick={() => setDiskNotice(null)}>
                ×
              </button>
            </div>
          ) : null}
          {active.mixedLineEndings && active.editing ? (
            <div className="explorer-mixed-note">
              这个文件混用了 CRLF 和 LF；保存会统一为 {active.lineEnding === 'crlf' ? 'CRLF' : 'LF'}。
            </div>
          ) : null}
          {active.binary ? (
            active.binary.kind === 'document' ? (
              <iframe key={active.path} className="explorer-pdf" sandbox="" srcDoc={active.binary.html} title={nameOf(active.path)} />
            ) : active.binary.kind === 'image' ? (
              <img key={active.path} className="explorer-image" src={`data:${active.binary.mime};base64,${active.binary.data}`} alt={nameOf(active.path)} />
            ) : (
              <iframe key={active.path} className="explorer-pdf" src={`data:${active.binary.mime};base64,${active.binary.data}`} title={nameOf(active.path)} />
            )
          ) : active.editing ? (
            <div
              key={`${active.path}:${active.resetToken ?? 0}`}
              className="explorer-editor-host"
            >
              <Suspense fallback={<div className="explorer-editor-loading">正在准备编辑器…</div>}>
                <CodeEditor
                  ref={codeEditor}
                  path={active.path}
                  text={active.draft}
                  wrap={wrap}
                  line={lineTarget?.path === active.path ? lineTarget.line : null}
                  col={lineTarget?.path === active.path ? lineTarget.col ?? null : null}
                  scrollTop={active.scrollTop}
                  scrollLeft={active.scrollLeft}
                  onChange={(draft) =>
                    updateExplorerTabs(conversationId, (state) => {
                      const current = state.tabs.find((tab) => tab.path === active.path)
                      return current
                        ? patchedFile(state, active.path, { draft, dirty: draft !== current.text })
                        : state
                    })
                  }
                  onSave={(text) => void save(active, false, text)}
                  onLineRevealed={() => setLineTarget(null)}
                  onScroll={(scrollTop, scrollLeft) =>
                    updateExplorerTabs(conversationId, (state) =>
                      patchedFile(state, active.path, { scrollTop, scrollLeft })
                    )
                  }
                />
              </Suspense>
            </div>
          ) : markdown && !active.source ? (
            <div key={active.path} data-scroll className="explorer-markdown markdown" onScroll={saveScroll}>
              <Markdown text={active.text} />
            </div>
          ) : language && active.text.length < 400_000 ? (
            <div key={active.path} data-scroll className="explorer-markdown markdown" onScroll={saveScroll}>
              <Markdown text={fencedCode(active.text, language)} />
            </div>
          ) : (
            <pre key={active.path} data-scroll onScroll={saveScroll}>{active.text}</pre>
          )}
        </div>
      ) : null}
      {contextMenu
        ? (() => {
            const menu = contextMenu
            const relative = relativePathOf(root, menu.path)
            const reveal = window.antumi?.revealFile
            const open = menu.kind === 'file' ? window.antumi?.openFile : undefined
            return (
              <div
                className="explorer-context-menu"
                role="menu"
                aria-label={menu.name}
                style={{ left: menu.x, top: menu.y }}
              >
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    setContextMenu(null)
                    void copyPath(menu.path)
                  }}
                >
                  复制绝对路径
                </button>
                {relative ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      void copyPath(relative)
                    }}
                  >
                    复制项目相对路径
                  </button>
                ) : null}
                {menu.kind === 'file' ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      insertComposer(`文件：${menu.path}\n\n请基于这个文件继续处理。`)
                    }}
                  >
                    添加到对话
                  </button>
                ) : null}
                <span className="explorer-context-separator" role="separator" />
                {reveal ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      void desktopAction(() => reveal([menu.path]), '在文件管理器中显示')
                    }}
                  >
                    在文件管理器中显示
                  </button>
                ) : null}
                {open ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      void desktopAction(() => open(menu.path), '用系统默认应用打开')
                    }}
                  >
                    用系统默认应用打开
                  </button>
                ) : null}
              </div>
            )
          })()
        : null}
    </div>
  )
}
