import {
  EMPTY_EXPLORER_TABS,
  fileNameOf,
  fileTabKey,
  updateExplorerTabs,
  useExplorerTabs
} from './file-tabs'
import { closeExplorerFile } from './explorer-files'
import { dockPanelDomId, dockTabDomId, rovingTabIndex } from './dock-tabs'

// 右栏顶部的动态文件页签：每个打开的文件一枚标签，文件名按钮切换标签，× 关闭文件。
export function ExplorerFileTabs({
  conversationId,
  root,
  selected,
  selectedPath,
  activeKey,
  onSelect
}: {
  conversationId: string | null
  root: string
  // 当前右栏是否停在动态文件页签上；切换会话或关闭后由 RealDock 负责。
  selected: boolean
  selectedPath: string | null
  // 当前聚焦页签的稳定标识，用于 roving tabindex。
  activeKey: string
  onSelect: () => void
}) {
  const tabsState = useExplorerTabs((state) =>
    conversationId ? state[conversationId] ?? EMPTY_EXPLORER_TABS : EMPTY_EXPLORER_TABS
  )
  if (!conversationId || !tabsState.tabs.length) return null
  return (
    <>
      <span className="dock-tab-sep" aria-hidden="true" />
      {tabsState.tabs.map((fileTab) => {
        const key = fileTabKey(fileTab.path)
        const active = selected && selectedPath === fileTab.path
        return (
          <div key={fileTab.path} className="dock-tab-file" data-active={active || undefined}>
            <button
              type="button"
              role="tab"
              id={dockTabDomId(key)}
              className="dock-tab dock-tab-file-name"
              aria-selected={active}
              aria-controls={dockPanelDomId(key)}
              tabIndex={rovingTabIndex(activeKey, key)}
              title={fileTab.dirty ? `${fileTab.path}（未保存）` : fileTab.path}
              onClick={() => {
                updateExplorerTabs(conversationId, (state) => ({ ...state, active: fileTab.path }))
                onSelect()
              }}
            >
              <span className="dock-tab-file-label">{fileNameOf(fileTab.path)}</span>
              {fileTab.dirty ? <span className="dock-tab-dirty" aria-label="有未保存的修改">•</span> : null}
            </button>
            <button
              type="button"
              className="dock-tab-close"
              aria-label={`关闭 ${fileNameOf(fileTab.path)}`}
              title="关闭"
              onClick={(event) => {
                // 关闭按钮自己处理点击，不触发外层页签切换。
                event.stopPropagation()
                void closeExplorerFile(conversationId, fileTab.path, root)
              }}
            >
              ×
            </button>
          </div>
        )
      })}
    </>
  )
}
