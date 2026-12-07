import { useCore } from '../core-store'
import { t } from '../i18n'
import { setPreference, usePreferences } from '../preferences'
import { ConversationListIcon } from './icons'
import { NewChatEntry } from './NewChatEntry'
import { OverviewEntry } from './OverviewEntry'
import { RoutinesEntry } from './RoutinesEntry'
import { SquadsEntry } from './Squads'
import './sidebar-navigation.css'

export function openSidebarConversations(): void {
  setPreference('sidebarHidden', false)
  // Return without clearing the selected chat, draft or split panes.
  useCore.setState((s) => ({
    section: s.section === 'discussions' ? 'discussions' : 'conversations',
    settingsOpen: false, overviewOpen: false, inboxOpen: false, worktreesOpen: false, routinesOpen: false
  }))
}

// A task's chat is a chat too: its row is in the list, which stays beside it.
export function useConversationsOpen(): boolean {
  return useCore((s) => (s.section === 'conversations' || s.section === 'discussions' || (s.section === 'tasks' && s.selectedId !== null && s.view === 'chat'))
    && !s.settingsOpen && !s.overviewOpen && !s.inboxOpen && !s.worktreesOpen && !s.routinesOpen)
}

// Beside the icons the list belongs to the conversations entry: another page puts it away for as
// long as it shows, without touching the user's own choice to hide it.
export function useConversationListHidden(): boolean {
  const collapsed = usePreferences((s) => s.sidebarMenuCollapsed)
  const hidden = usePreferences((s) => s.sidebarHidden)
  const open = useConversationsOpen()
  return collapsed && (hidden || !open)
}

// Collapsed mode keeps the same four destinations as the expanded sidebar: overview, schedules,
// agents and a new chat. The project list lives beside these icons, not inside them.
export function SidebarNavigation() {
  const open = useConversationsOpen()
  const hidden = useConversationListHidden()
  const listLabel = t(hidden ? 'Sidebar.showConversations' : 'Sidebar.hideConversations')
  return <nav id="sidebar-navigation" className="sidebar-navigation" aria-label={t('Sidebar.mainMenu')}>
    <div className="sidebar-navigation-items">
      <OverviewEntry />
      <RoutinesEntry />
      <SquadsEntry />
      <NewChatEntry />
    </div>
    <div className="sidebar-navigation-footer">
      <button type="button" className="inbox-entry" aria-label={listLabel} aria-expanded={!hidden} aria-controls="sidebar-conversation-panel" data-tooltip={listLabel} data-tooltip-side="right" onClick={() => hidden && !open ? openSidebarConversations() : setPreference('sidebarHidden', !hidden)}>
        <ConversationListIcon shown={!hidden} /><span className="sidebar-navigation-label">{listLabel}</span>
      </button>
    </div>
  </nav>
}
