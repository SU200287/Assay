import { create } from 'zustand'
import type { FilePreview } from '@antumi/protocol'
import type { FileLineEnding } from './file-format'

// 一个打开中的文件标签。
// text 是磁盘上已保存的内容；draft 是编辑器里的文本，切换标签或面板后仍保留。
// dirty 表示 draft 与 text 不一致；scrollTop/scrollLeft 用于切回来后恢复阅读位置。
// binary 缓存图片/PDF/Office 的预览结果，文本文件为 null。
// source 记住 Markdown 标签当前看的是原文还是渲染预览。
export type ExplorerFileTab = {
  path: string
  text: string
  draft: string
  mtimeMs: number | null
  dirty: boolean
  editing: boolean
  binary: FilePreview | null
  source: boolean
  scrollTop: number
  scrollLeft: number
  /** 保存时补回 UTF-8 BOM；旧 core 不提供时按文本里的 BOM 判断。 */
  bom?: boolean
  /** 保存时使用的行尾；编辑器内部统一 LF。 */
  lineEnding?: FileLineEnding
  /** 原文件混用 CRLF 和 LF，保存会统一成 lineEnding。 */
  mixedLineEndings?: boolean
  /** 磁盘上的 mtime 已与打开时不同，且当前有草稿，等用户选择重载或覆盖。 */
  diskChanged?: boolean
  /** 文件已在磁盘上被删除。 */
  missing?: boolean
  /** 磁盘内容替换编辑器时递增，让 CodeMirror 以新文本重新挂载。 */
  resetToken?: number
}

export type ExplorerTabs = { tabs: ExplorerFileTab[]; active: string | null }

// 每个会话各自保存一份标签状态：在 Dock 里切走再回来，打开的文件和未保存草稿都还在。
export const EMPTY_EXPLORER_TABS: ExplorerTabs = { tabs: [], active: null }
export const useExplorerTabs = create<Record<string, ExplorerTabs>>()(() => ({}))

// 只替换目标会话的状态；未变化的会话保持原引用，订阅它们的组件不会白白重渲染。
export function updateExplorerTabs(id: string, change: (state: ExplorerTabs) => ExplorerTabs): void {
  if (!id) return
  useExplorerTabs.setState((all) => {
    const before = all[id] ?? EMPTY_EXPLORER_TABS
    const next = change(before)
    return next === before ? all : { [id]: next }
  })
}

// 打开文件：新文件追加到末尾；已打开的文件只切过去，保留草稿、编辑态和滚动位置。
export function openedFile(state: ExplorerTabs, tab: ExplorerFileTab): ExplorerTabs {
  const existing = state.tabs.find((each) => each.path === tab.path)
  if (!existing) return { tabs: [...state.tabs, tab], active: tab.path }
  return {
    active: tab.path,
    tabs: state.tabs.map((each) =>
      each.path === tab.path
        ? {
            ...tab,
            draft: existing.draft,
            dirty: existing.dirty,
            editing: existing.editing,
            source: existing.source,
            scrollTop: existing.scrollTop,
            scrollLeft: existing.scrollLeft
          }
        : each
    )
  }
}

// 关闭标签后选中它原来的位置（越界时取最后一个）；关掉的不是当前标签时活动标签不变。
export function closedFile(state: ExplorerTabs, path: string): ExplorerTabs {
  const index = state.tabs.findIndex((tab) => tab.path === path)
  const tabs = state.tabs.filter((tab) => tab.path !== path)
  return {
    ...state,
    tabs,
    active: state.active === path ? (tabs[Math.min(index, tabs.length - 1)]?.path ?? null) : state.active
  }
}

// 就地更新一个标签的字段；标签已被关闭时返回原状态，避免异步回调把旧标签写回来。
export function patchedFile(state: ExplorerTabs, path: string, patch: Partial<ExplorerFileTab>): ExplorerTabs {
  return state.tabs.some((tab) => tab.path === path)
    ? { ...state, tabs: state.tabs.map((tab) => (tab.path === path ? { ...tab, ...patch } : tab)) }
    : state
}
