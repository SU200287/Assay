import { t, useLocale } from './i18n'
import { lazy, Suspense, useEffect } from 'react'
import { conversationDraftKey, selectTask, setSettingsOpen, useCore, useSplitPanes } from './core-store'
import { SquadsEntry } from './components/Squads'
import { NewChatEntry } from './components/NewChatEntry'
import { ConversationList } from './components/ConversationList'
import { Sidebar } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { compactTitleBar } from './desktop-bridge'
import { COLLAPSED_NAVIGATION_WIDTH } from './sidebar-width'
import { newConversation } from './components/ConversationActions'
import { ChatIcon, PencilIcon } from './components/icons'
import { EnvironmentNotice } from './components/EnvironmentNotice'
import { BackendLocationNotice } from './components/BackendLocationNotice'
import { StatusBar } from './components/StatusBar'
import { RoutinesEntry } from './components/RoutinesEntry'
import { OverviewEntry } from './components/OverviewEntry'
import { useFirstRunSetup } from './setup-controller'
import { WindowBrand } from './components/WindowBrand'
import { ErrorToast } from './components/ErrorToast'
import { setPreference, usePreferences } from './preferences'
import { usePortPolling } from './port-state'
import { useUpdateFeed } from './update-state'
import { useMaintenancePolling } from './maintenance-updates'
import { useBackendLocationFeed } from './backend-location-state'
import { closesSettings, modalOverlayOpen, recordingPanelShortcut, usePanelShortcuts } from './panel-shortcuts'

// First screen: the shell, sidebar and status bar stay in the entry chunk. Everything that only
// appears after the user picks a page, a conversation or a panel is loaded on demand, so the
// entry does not carry every settings page, task board and terminal ahead of time.
const AgentsView = lazy(() => import('./components/AgentProfiles').then((module) => ({ default: module.AgentsView })))
const NewTaskDialog = lazy(() => import('./components/NewTaskDialog').then((module) => ({ default: module.NewTaskDialog })))
const SettingsPage = lazy(() => import('./components/SettingsPage').then((module) => ({ default: module.SettingsPage })))
const SourceInboxView = lazy(() => import('./components/SourceInboxView').then((module) => ({ default: module.SourceInboxView })))
const SourceLoginDialog = lazy(() => import('./components/SourceLoginDialog').then((module) => ({ default: module.SourceLoginDialog })))
const ProjectTrustDialog = lazy(() => import('./components/ProjectTrustDialog').then((module) => ({ default: module.ProjectTrustDialog })))
const TaskDetail = lazy(() => import('./components/TaskDetail').then((module) => ({ default: module.TaskDetail })))
const TaskBoard = lazy(() => import('./components/TaskBoard').then((module) => ({ default: module.TaskBoard })))
const TaskChat = lazy(() => import('./components/TaskChat').then((module) => ({ default: module.TaskChat })))
const ConversationView = lazy(() => import('./components/ConversationView').then((module) => ({ default: module.ConversationView })))
const ConversationSplit = lazy(() => import('./components/ConversationSplit').then((module) => ({ default: module.ConversationSplit })))
const ConversationDraft = lazy(() => import('./components/ConversationDraft').then((module) => ({ default: module.ConversationDraft })))
const UtilityPanelDock = lazy(() => import('./components/UtilityPanelDock').then((module) => ({ default: module.UtilityPanelDock })))
const SearchPalette = lazy(() => import('./components/SearchPalette').then((module) => ({ default: module.SearchPalette })))
const WorktreeManager = lazy(() => import('./components/WorktreeManager').then((module) => ({ default: module.WorktreeManager })))
const RoutinesView = lazy(() => import('./components/RoutinesView').then((module) => ({ default: module.RoutinesView })))
const PluginPageStack = lazy(() => import('./components/PluginPageStack').then((module) => ({ default: module.PluginPageStack })))
const DiscussionView = lazy(() => import('./components/DiscussionView').then((module) => ({ default: module.DiscussionView })))
const DiscussionDraft = lazy(() => import('./components/DiscussionDraft').then((module) => ({ default: module.DiscussionDraft })))
const OverviewView = lazy(() => import('./components/OverviewView').then((module) => ({ default: module.OverviewView })))
const GuideView = lazy(() => import('./components/GuideView').then((module) => ({ default: module.GuideView })))
const SetupGuide = lazy(() => import('./components/SetupGuide').then((module) => ({ default: module.SetupGuide })))
const ReleaseNotesDialog = lazy(() => import('./components/ReleaseNotesDialog').then((module) => ({ default: module.ReleaseNotesDialog })))
const TaskLaunchDialog = lazy(() => import('./components/TaskLaunchDialog').then((module) => ({ default: module.TaskLaunchDialog })))
const AppPet = lazy(() => import('./components/AppPet').then((module) => ({ default: module.AppPet })))
const AppDanmaku = lazy(() => import('./components/AppDanmaku').then((module) => ({ default: module.AppDanmaku })))

// Esc goes from a task's details back to the board (its chat stays, as any chat does), unless it is
// meant for what has the focus: typing, a terminal, or a menu or dialog, which close first.
function leavesTask(event: KeyboardEvent): boolean {
  const s = useCore.getState()
  if (event.defaultPrevented || s.section !== 'tasks' || s.selectedId === null || s.view === 'chat') return false
  if (s.settingsOpen || s.newTaskOpen || s.taskLaunchId || s.worktreesOpen || s.routinesOpen || s.overviewOpen || s.inboxOpen) return false
  const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"], dialog')
  return !typing && !modalOverlayOpen()
}

export function App() {
  usePanelShortcuts()
  useLocale((state) => state.locale)
  // projectName reads them outside React, as t reads the language.
  usePreferences((state) => state.projectNames)
  usePortPolling()
  useUpdateFeed()
  useMaintenancePolling()
  useBackendLocationFeed()
  const selectedId = useCore((s) => s.selectedId)
  const section = useCore((s) => s.section)
  const selectedConversationId = useCore((s) => s.selectedConversationId)
  const splitPanes = useSplitPanes()
  const conversationDraft = useCore((s) => s.conversationDraft)
  const conversationDraftFrom = useCore((s) => s.conversationDraftFrom)
  const draftProfileId = useCore((s) => s.draftProfileId)
  const selectedDiscussionId = useCore((s) => s.selectedDiscussionId)
  const pluginPage = useCore((s) => s.pluginPage)
  const draftMode = useCore((s) => s.conversationDraftMode)
  const discussionDraftFrom = useCore((s) => s.discussionDraftFrom)
  const view = useCore((s) => s.view)
  const error = useCore((s) => s.error)
  const newTaskOpen = useCore((s) => s.newTaskOpen)
  const taskLaunchId = useCore((s) => s.taskLaunchId)
  const settingsOpen = useCore((s) => s.settingsOpen)
  const gitPanelOpen = useCore((s) => s.gitPanelOpen)
  const gitMaximized = useCore((s) => s.gitMaximized)
  const worktreesOpen = useCore((s) => s.worktreesOpen)
  const routinesOpen = useCore((s) => s.routinesOpen)
  const overviewOpen = useCore((s) => s.overviewOpen)
  const guideOpen = useCore((s) => s.guideOpen)
  useFirstRunSetup()
  const inboxOpen = useCore((s) => s.inboxOpen)
  const loginOpen = useCore((s) => s.login !== null)
  const terminalPanelOpen = useCore((s) => s.terminalPanelOpen)
  const terminalMaximized = useCore((s) => s.terminalMaximized)
  const browserPanelOpen = useCore((s) => s.browserPanelOpen)
  const browserMaximized = useCore((s) => s.browserMaximized)
  const portsPanelOpen = useCore((s) => s.portsPanelOpen)
  const portsMaximized = useCore((s) => s.portsMaximized)
  const filesPanelOpen = useCore((s) => s.filesPanelOpen)
  const filesMaximized = useCore((s) => s.filesMaximized)
  const search = useCore((s) => s.search)
  const utilityPanelOrder = useCore((s) => s.utilityPanelOrder)
  const menuCollapsed = usePreferences((s) => s.sidebarMenuCollapsed)
  const maximizedUtility = browserPanelOpen && browserMaximized
    ? 'browser'
    : terminalPanelOpen && terminalMaximized
      ? 'terminal'
      : portsPanelOpen && portsMaximized
        ? 'ports'
        : filesPanelOpen && filesMaximized
          ? 'files'
          : gitPanelOpen && gitMaximized
            ? 'git'
            : undefined
  const dockOpen = portsPanelOpen || browserPanelOpen || terminalPanelOpen || filesPanelOpen || gitPanelOpen
  const workspaceForDock = Boolean(selectedConversationId || selectedId)

  // With the menu collapsed to icons, the title bar, the icons and the status bar frame the pages,
  // which sit on a card below the title bar.
  const framed = menuCollapsed && !settingsOpen && !maximizedUtility
  useEffect(() => { compactTitleBar(framed) }, [framed])

  // First launch of this workbench opens the right dock, so the shell reads as three columns from
  // the start. Afterwards the user's own open/closed choice stands.
  useEffect(() => {
    if (usePreferences.getState().workbenchPanelSeeded) return
    setPreference('workbenchPanelSeeded', true)
    useCore.setState({ filesPanelOpen: true, utilityPanelOrder: ['files'] })
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || recordingPanelShortcut()) return
      if (event.key === 'Escape' && closesSettings(event)) {
        setSettingsOpen(false)
      } else if (event.key === 'Escape' && leavesTask(event)) {
        selectTask(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Files dragged anywhere but a drop target are swallowed here rather than opened by the window.
  useEffect(() => {
    const swallow = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
      }
    }
    window.addEventListener('dragover', swallow)
    window.addEventListener('drop', swallow)
    return () => {
      window.removeEventListener('dragover', swallow)
      window.removeEventListener('drop', swallow)
    }
  }, [])

  return (
    <div className="app" data-framed={framed || undefined} style={{ '--sidebar-navigation-width': `${menuCollapsed ? COLLAPSED_NAVIGATION_WIDTH : 0}px` }}>
      <main className="workspace" data-utility-maximized={maximizedUtility}>
        {settingsOpen ? (
          <Suspense fallback={<section className="detail-empty" aria-busy="true" />}>
            <SettingsPage />
          </Suspense>
        ) : (
          <>
            <Sidebar>
              {!menuCollapsed && <>
                <OverviewEntry />
                <RoutinesEntry />
                <SquadsEntry />
                <NewChatEntry />
              </>}
              <EnvironmentNotice />
              <BackendLocationNotice />
              <ConversationList />
            </Sidebar>
            <Suspense fallback={<section className="detail-empty" aria-busy="true" />}>
              {overviewOpen ? (
                guideOpen ? <GuideView /> : <OverviewView />
              ) : inboxOpen ? (
                <SourceInboxView />
              ) : worktreesOpen ? (
                <WorktreeManager />
              ) : routinesOpen ? (
                <RoutinesView />
              ) : section === 'squads' ? (
                <AgentsView />
              ) : section === 'plugin' ? (
                // Drawn by PluginPageStack below, which keeps it loaded across these switches.
                pluginPage ? null :
                  <section className="detail-empty"><div className="detail-empty-body">{t('App.chooseOrCreateAConversation')}</div></section>
              ) : section === 'discussions' ? (
                selectedDiscussionId ? <DiscussionView key={selectedDiscussionId} id={selectedDiscussionId} /> :
                  <section className="detail-empty"><div className="detail-empty-body">{t('App.chooseOrCreateAGroupChat')}</div></section>
              ) : section === 'conversations' ? (
                splitPanes && selectedConversationId ? <ConversationSplit panes={splitPanes} active={selectedConversationId} /> :
                selectedConversationId ? <ConversationView key={selectedConversationId} id={selectedConversationId} /> :
                  conversationDraft && draftMode === 'group' ? <DiscussionDraft key={discussionDraftFrom?.discussion.id ?? 'blank'} from={discussionDraftFrom?.discussion ?? null} /> :
                  conversationDraft ? <ConversationDraft key={conversationDraftKey(draftProfileId, conversationDraftFrom)} /> :
                  <section className="detail-empty conversation-welcome">
                    <div className="detail-empty-body">
                      <span className="conversation-welcome-icon" aria-hidden="true"><ChatIcon /></span>
                      <h1>{t('App.conversationWelcomeTitle')}</h1>
                      <p>{t('App.conversationWelcomeHint')}</p>
                      <button type="button" className="button primary" onClick={() => newConversation()}>
                        <PencilIcon />{t('ConversationList.newConversation')}
                      </button>
                    </div>
                  </section>
              ) : selectedId && view === 'chat' ? (
                <TaskChat key={selectedId} taskId={selectedId} />
              ) : selectedId ? (
                <TaskDetail key={selectedId} taskId={selectedId} />
              ) : (
                <TaskBoard />
              )}
            </Suspense>
          </>
        )}
        <Suspense fallback={null}>
          <PluginPageStack open={!settingsOpen && !overviewOpen && !inboxOpen && !worktreesOpen && !routinesOpen && section === 'plugin' ? pluginPage : null} />
        </Suspense>
        {dockOpen && (
          <Suspense fallback={null}>
            <UtilityPanelDock
              open={{ browser: browserPanelOpen, terminal: terminalPanelOpen, ports: portsPanelOpen, files: filesPanelOpen, git: gitPanelOpen, checks: workspaceForDock, delegation: workspaceForDock }}
              maximized={maximizedUtility}
              order={utilityPanelOrder}
            />
          </Suspense>
        )}
      </main>
      <Suspense fallback={null}>
        <SetupGuide />
        <ReleaseNotesDialog />
      </Suspense>
      {/* After the workspace: where drag regions overlap, the later one wins, and the sidebar and
          pane headers under it are drag regions. */}
      {framed && <TitleBar />}
      {!settingsOpen && !maximizedUtility && <WindowBrand />}
      <StatusBar panelsInTitleBar={framed} />
      <Suspense fallback={null}>
        {search && <SearchPalette initial={search} />}
        {newTaskOpen && <NewTaskDialog />}
        {taskLaunchId && <TaskLaunchDialog key={taskLaunchId} taskId={taskLaunchId} />}
        {loginOpen && <SourceLoginDialog />}
        <ProjectTrustDialog />
      </Suspense>
      {error && !newTaskOpen && !taskLaunchId && <ErrorToast message={error} />}
      <Suspense fallback={null}>
        <AppPet />
        <AppDanmaku />
      </Suspense>
    </div>
  )
}
