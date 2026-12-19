import { create } from 'zustand'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type UIEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ChangedFile, DirectoryEntry, DirectoryListing, ProjectContentSearchResult, ProjectFileMatch } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from '../app/store'
import { Icon } from '../ui/Icon'
import { confirmAction } from '../ui/confirm'
import { promptAction } from '../ui/prompt'
import { EMPTY_EXPLORER_TABS, patchedFile, updateExplorerTabs, useExplorerTabs } from './file-tabs'
import { openExplorerFile, type OpenFileTarget } from './explorer-files'
import { focusTerminal } from './terminal-focus'
import {
  deleteFileDraftsUnder,
  moveFileDrafts
} from './explorer-drafts'
import './explorer.css'

function parentOf(path: string): string | null {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : null
}

function nameOf(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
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
function childPath(parent: string, name: string): string {
  const separator = parent.includes('\\') ? '\\' : '/'
  return parent.endsWith('\\') || parent.endsWith('/') ? `${parent}${name}` : `${parent}${separator}${name}`
}

function replacePathPrefix(value: string, from: string, to: string): string {
  if (value === from) return to
  const prefix = from.endsWith('\\') || from.endsWith('/') ? from : `${from}${from.includes('\\') ? '\\' : '/'}`
  return value.startsWith(prefix) ? `${to}${value.slice(from.length)}` : value
}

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

// 会话被删除后释放它缓存过的目录树和滚动位置；目录列表也会随长会话积累。
export function pruneExplorerNav(conversationIds: ReadonlySet<string>): void {
  useExplorerNav.setState((all) => {
    let changed = false
    const next: Record<string, ExplorerNav> = {}
    for (const [id, state] of Object.entries(all)) {
      if (conversationIds.has(id)) next[id] = state
      else changed = true
    }
    return changed ? next : all
  })
  for (const id of treeScroll.keys()) {
    if (!conversationIds.has(id)) treeScroll.delete(id)
  }
}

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

export function ExplorerPanel({
  conversationId,
  root,
  onOpenFileTab
}: {
  conversationId: string
  root: string
  // 文件读取成功后由右栏切成动态文件页签；面板自身只负责树。
  onOpenFileTab?: () => void
}) {
  const rpc = useCore((state) => state.rpc)
  const insertComposer = useShell((state) => state.insertComposer)
  const notify = useShell((state) => state.notify)
  // 标签按会话持久化：Dock 切到别的页签会卸载本组件，草稿不能跟着组件一起消失。
  const tabsState = useExplorerTabs((state) => state[conversationId] ?? EMPTY_EXPLORER_TABS)
  const nav = useExplorerNav((state) => state[conversationId] ?? EMPTY_EXPLORER_NAV)
  const [error, setError] = useState<string | null>(null)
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
  const [gitKinds, setGitKinds] = useState<Record<string, ChangedFile['kind']>>({})
  // 视图切换只改行高密度；默认 26px 的舒适视图，紧凑视图给长目录留更多行。
  const [dense, setDense] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  // 目录只请求一次；key 含会话、根和刷新次数，切走后返回的旧响应自然失效。
  const requested = useRef<{ key: string; paths: Set<string> }>({ key: '', paths: new Set() })
  const restoredKey = useRef<string | null>(null)
  // 重开面板只恢复滚动位置，不把树拉回文件；只有同一会话里真正切换文件才揭示。
  const previousActiveKey = useRef<string | null>(null)
  const revealPending = useRef<string | null>(null)

  const tabs = tabsState.tabs
  const activePath = tabsState.active
  const query = search.trim()
  // An older core only knows name search; hide the content section instead of calling a method it
  // would reject.
  const contentSearchSupported = rpc?.features.includes('file-content-search') ?? false
  const fileManagementSupported = rpc?.features.includes('file-management') ?? false
  // 根还没初始化完时按空树渲染，初始化 effect 会补上根并默认展开。
  const ready = nav.root === root
  const expanded = ready ? nav.expanded : EMPTY_EXPANDED
  const listings = ready ? nav.listings : EMPTY_LISTINGS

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
  }, [rpc, conversationId, root, reload])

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

  // 打开文件只负责读取并写入标签状态；成功后由右栏切到对应的动态文件页签。
  const openFile = async (path: string, target?: OpenFileTarget): Promise<boolean> => {
    setError(null)
    const result = await openExplorerFile(conversationId, path, target)
    if (!result.ok) {
      setError(result.error)
      return false
    }
    onOpenFileTab?.()
    return true
  }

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
    if (row.kind === 'file') await openFile(row.path)
  }

  const chooseMatch = async (match: ProjectFileMatch) => {
    if (match.kind === 'directory') {
      revealDirectory(match.path)
      return
    }
    await openFile(match.path)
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

  const openTerminalAt = async (directory: string) => {
    if (!rpc) return
    try {
      const opened = await rpc.call('terminals.open', { cwd: directory })
      focusTerminal(opened.id)
      useShell.getState().setDockTab('terminal')
    } catch (error) {
      notify(`无法打开终端：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const createEntry = async (parent: string, kind: 'file' | 'directory') => {
    if (!rpc || !conversationId || !fileManagementSupported) return
    const isFile = kind === 'file'
    const name = await promptAction({
      title: isFile ? '新建文件' : '新建文件夹',
      description: `在 ${nameOf(parent)} 中创建`,
      label: '名称',
      placeholder: isFile ? '例如 notes.md' : '例如 src',
      maxLength: 255,
      confirmLabel: '创建'
    })
    if (name === null) return
    const value = name.trim()
    if (!value) return
    const target = childPath(parent, value)
    try {
      await rpc.call('files.create', {
        conversationId,
        path: target,
        kind,
        ...(isFile ? { text: '' } : {})
      })
      revealDirectory(parent)
      refreshList()
      if (isFile) {
        const opened = await openFile(target)
        if (opened) {
          updateExplorerTabs(conversationId, (state) =>
            patchedFile(state, target, { editing: true })
          )
        }
      }
      notify(isFile ? '已新建文件' : '已新建文件夹')
    } catch (error) {
      notify(`新建失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const renameEntry = async (entry: { path: string; name: string }) => {
    if (!rpc || !conversationId || !fileManagementSupported || entry.path === root) return
    const name = await promptAction({
      title: '重命名',
      label: '新名称',
      initial: entry.name,
      maxLength: 255,
      confirmLabel: '重命名'
    })
    if (name === null) return
    const value = name.trim()
    if (!value || value === entry.name) return
    try {
      const result = await rpc.call('files.rename', {
        conversationId,
        path: entry.path,
        name: value
      })
      await moveFileDrafts(conversationId, entry.path, result.path)
      updateExplorerTabs(conversationId, (state) => ({
        tabs: state.tabs.map((tab) =>
          tab.path === entry.path ||
          tab.path.startsWith(`${entry.path}${entry.path.includes('\\') ? '\\' : '/'}`)
            ? { ...tab, path: replacePathPrefix(tab.path, entry.path, result.path) }
            : tab
        ),
        active: state.active ? replacePathPrefix(state.active, entry.path, result.path) : null
      }))
      refreshList()
      notify('已重命名')
    } catch (error) {
      notify(`重命名失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const deleteEntry = async (entry: ExplorerContextMenu) => {
    if (!rpc || !conversationId || !fileManagementSupported || entry.path === root) return
    const prefix = `${entry.path}${entry.path.includes('\\') ? '\\' : '/'}`
    const affected = tabs.filter(
      (tab) => tab.path === entry.path || tab.path.startsWith(prefix)
    )
    const confirmed = await confirmAction({
      title: `删除「${entry.name}」？`,
      description: [
        entry.kind === 'directory' ? '文件夹里的内容会一起删除，且无法恢复。' : '这个操作无法恢复。',
        affected.some((tab) => tab.dirty) ? '打开的文件里还有未保存的修改，会一起丢失。' : ''
      ]
        .filter(Boolean)
        .join(' '),
      details: entry.path,
      confirmLabel: '删除',
      danger: true
    })
    if (!confirmed) return
    try {
      await rpc.call('files.delete', { conversationId, path: entry.path })
      await deleteFileDraftsUnder(conversationId, entry.path)
      updateExplorerTabs(conversationId, (state) => {
        const remaining = state.tabs.filter(
          (tab) => tab.path !== entry.path && !tab.path.startsWith(prefix)
        )
        return {
          tabs: remaining,
          active: remaining.some((tab) => tab.path === state.active)
            ? state.active
            : remaining[0]?.path ?? null
        }
      })
      refreshList()
      notify('已删除')
    } catch (error) {
      notify(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 折叠所有子目录、保留根打开，长目录一键回到顶层。
  const collapseAll = () => {
    updateExplorerNav(conversationId, (state) => (state.root === root ? { ...state, expanded: { [root]: true } } : state))
  }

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
              {fileManagementSupported && root ? (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false)
                      void createEntry(root, 'file')
                    }}
                  >
                    新建文件…
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false)
                      void createEntry(root, 'directory')
                    }}
                  >
                    新建文件夹…
                  </button>
                  <span className="explorer-context-separator" role="separator" />
                </>
              ) : null}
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
                    onClick={() => void openFile(match.path, { line: match.lineNumber })}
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
      {contextMenu
        ? (() => {
            const menu = contextMenu
            const relative = relativePathOf(root, menu.path)
            const reveal = window.antumi?.revealFile
            const open = menu.kind === 'file' ? window.antumi?.openFile : undefined
            // 右栏 .dock 的 backdrop-filter 会成为 fixed 定位的包含块并裁剪溢出，菜单挂到 body 才能按视口坐标显示。
            return createPortal(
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
                {fileManagementSupported && menu.kind === 'directory' ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null)
                        void createEntry(menu.path, 'file')
                      }}
                    >
                      新建文件…
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null)
                        void createEntry(menu.path, 'directory')
                      }}
                    >
                      新建文件夹…
                    </button>
                  </>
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
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null)
                    void openTerminalAt(
                      menu.kind === 'directory' ? menu.path : parentOf(menu.path) ?? root
                    )
                  }}
                >
                  在终端中打开
                </button>
                {fileManagementSupported && menu.path !== root ? (
                  <>
                    <span className="explorer-context-separator" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextMenu(null)
                        void renameEntry(menu)
                      }}
                    >
                      重命名…
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="is-danger"
                      onClick={() => {
                        setContextMenu(null)
                        void deleteEntry(menu)
                      }}
                    >
                      删除…
                    </button>
                  </>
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
              </div>,
              document.body
            )
          })()
        : null}
    </div>
  )
}
