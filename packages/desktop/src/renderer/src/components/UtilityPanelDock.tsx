import { t } from '../i18n'
import { useEffect, useState, type KeyboardEvent } from 'react'
import type { Conversation, Task } from '@antumi/protocol'
import { UTILITY_PANEL_NAME, visibleUtilityPanelOrder, type UtilityPanelKind, type UtilityPanelsOpen } from '../utility-panel-order'
import { openGit, showBrowserPanel, showFilesPanel, useCore } from '../core-store'
import { BrowserSidePanel } from './BrowserSidePanel'
import { PanelSeparator } from './PanelSeparator'
import { DEFAULT_UTILITY_PANEL_RATIO } from './side-panel-size'
import { TerminalPanel } from './TerminalPanel'
import { PortsPanel } from './PortsPanel'
import { FilesPanel } from './FilesPanel'
import { GitPanel } from './GitPanel'
import { ChecksPanel } from './ChecksPanel'
import { AgentCalls } from './AgentCalls'
import { CheckIcon, FilesIcon, GitIcon, GlobeIcon, GroupChatIcon, PortsIcon, TerminalIcon } from './icons'

const PANEL_ICONS = {
  files: FilesIcon,
  git: GitIcon,
  browser: GlobeIcon,
  checks: CheckIcon,
  delegation: GroupChatIcon,
  ports: PortsIcon,
  terminal: TerminalIcon
}

function selectedTask(state: ReturnType<typeof useCore.getState>): Task | null {
  if (state.section === 'tasks' && state.selectedId) return state.tasks[state.selectedId] ?? null
  const conversation = state.selectedConversationId ? state.conversations[state.selectedConversationId] : undefined
  return conversation?.taskId ? state.tasks[conversation.taskId] ?? null : null
}

function selectedConversation(state: ReturnType<typeof useCore.getState>): Conversation | null {
  if (state.section === 'tasks' && state.selectedId) {
    const task = state.tasks[state.selectedId]
    return task?.conversationId ? state.conversations[task.conversationId] ?? null : null
  }
  return state.selectedConversationId ? state.conversations[state.selectedConversationId] ?? null : null
}

function ChecksDock() {
  const task = useCore(selectedTask)
  return task
    ? <div className="dock-panel-scroll"><ChecksPanel task={task} /></div>
    : <p className="inspector-empty muted">{t('UtilityPanelDock.noTaskForChecks')}</p>
}

function DelegationDock() {
  const conversation = useCore(selectedConversation)
  return conversation
    ? <div className="dock-panel-scroll"><AgentCalls conversation={conversation} /></div>
    : <p className="inspector-empty muted">{t('UtilityPanelDock.noConversationForDelegation')}</p>
}

export function UtilityPanelDock({ open, maximized, order }: {
  open: UtilityPanelsOpen
  maximized?: UtilityPanelKind
  order: readonly UtilityPanelKind[]
}) {
  const [widthRatio, setWidthRatio] = useState(DEFAULT_UTILITY_PANEL_RATIO)
  const [active, setActive] = useState<UtilityPanelKind | null>(null)
  const visibleOrder = visibleUtilityPanelOrder(order, open).filter((panel) => !maximized || panel === maximized)
  // The tool the user opened, not the task views that ride along with it, is the first active tab.
  const last = visibleOrder.filter((panel) => panel !== 'checks' && panel !== 'delegation').at(-1) ?? visibleOrder.at(-1)
  const lastOpened = order.at(-1)
  const activePanel = maximized ?? (active && visibleOrder.includes(active) ? active : last)
  const visibleKey = visibleOrder.join('|')
  // 常用工作区页签始终可达。浏览器等工具仍在首次切换时按原流程启动。
  const tabs = visibleUtilityPanelOrder(order, { ...open, files: true, git: true, browser: true })
  const selectPanel = (panel: UtilityPanelKind) => {
    if (!open[panel]) {
      if (panel === 'files') showFilesPanel()
      else if (panel === 'git') openGit()
      else if (panel === 'browser') showBrowserPanel(null)
    }
    setActive(panel)
  }
  const moveTabFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const current = buttons.findIndex((button) => button === event.target)
    if (current < 0) return
    const index =
      event.key === 'Home' ? 0 :
      event.key === 'End' ? buttons.length - 1 :
      event.key === 'ArrowLeft' ? (current + buttons.length - 1) % buttons.length :
      event.key === 'ArrowRight' ? (current + 1) % buttons.length : -1
    if (index < 0) return
    event.preventDefault()
    buttons[index]?.focus()
  }
  useEffect(() => {
    if (lastOpened && open[lastOpened]) setActive(lastOpened)
  }, [lastOpened])
  useEffect(() => {
    if (last && (!active || !visibleOrder.includes(active))) setActive(last)
  }, [last, active, visibleKey])
  if (!activePanel) return null
  const tabbed = !maximized
  return (
    <>
      {!maximized && (
        <PanelSeparator
          panelName={t('UtilityPanelDock.panel', { value1: UTILITY_PANEL_NAME[activePanel] })}
          ratio={widthRatio}
          onRatioChange={setWidthRatio}
        />
      )}
      <section
        className="utility-panel-dock"
        aria-label={t('UtilityPanelDock.toolbar')}
        data-maximized={maximized || undefined}
        data-tabs={tabbed || undefined}
        style={{
          flexBasis: maximized ? undefined : `calc((100% - var(--side-panel-separator-size)) * ${widthRatio})`,
          gridTemplateRows: tabbed ? 'auto minmax(0, 1fr)' : 'minmax(0, 1fr)'
        }}
      >
        {tabbed && (
          <div className="utility-panel-tabs" role="tablist" aria-label={t('UtilityPanelDock.toolbar')} onKeyDown={moveTabFocus}>
            {tabs.map((panel) => {
              const Icon = PANEL_ICONS[panel]
              const name = UTILITY_PANEL_NAME[panel]
              return (
                <button
                  key={panel}
                  type="button"
                  role="tab"
                  className="utility-panel-tab"
                  aria-label={name}
                  aria-selected={panel === activePanel}
                  title={name}
                  tabIndex={panel === activePanel ? 0 : -1}
                  onClick={() => selectPanel(panel)}
                >
                  <Icon />
                  <span>{name}</span>
                </button>
              )
            })}
          </div>
        )}
        {activePanel === 'browser' ? <BrowserSidePanel />
          : activePanel === 'terminal' ? <TerminalPanel />
            : activePanel === 'files' ? <FilesPanel />
              : activePanel === 'git' ? <GitPanel />
                : activePanel === 'checks' ? <ChecksDock />
                  : activePanel === 'delegation' ? <DelegationDock />
                    : <PortsPanel />}
      </section>
    </>
  )
}
