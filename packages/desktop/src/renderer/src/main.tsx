import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist-mono/wght.css'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { App } from './App'
import { startAppearance } from './appearance'
import { startBackgroundRest } from './background-rest'
import { startCodeFont } from './code-font'
import { startCloseBehavior } from './close-behavior'
import { startCoreConnection, useCore } from './core-store'
import { startDesktopPetHost } from './desktop-pet-host'
import { startPanelWindowHost } from './panel-window-host'
import { startPanelWindowPage, thisPanelKind } from './panel-window-page'
import { CloseConfirmDialog } from './components/CloseConfirmDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { WindowErrorBoundary } from './components/WindowErrorBoundary'
import { ServerFolderDialog } from './components/ServerFolderDialog'
import { applyTitleBar } from './desktop-bridge'
import { startInboxSeen } from './inbox-news'
import { startNotifications } from './notifications'
import { startDisabledAgentsMirror } from './installed-agents'
import { followPreferences } from './preferences'
import { startUnsavedEditRetries } from './unsaved-edits'
import { startUiLanguage } from './language'
import { startWorktreeUpdates } from './worktree-store'

// Each window kind and the settings preview are separate pages. Loading them only when their hash
// asks for them keeps the settings surfaces, pet playground and request card out of the main entry.
const SettingsPage = lazy(() => import('./components/SettingsPage').then((module) => ({ default: module.SettingsPage })))
const PetPlayground = lazy(() => import('./components/PetPlayground').then((module) => ({ default: module.PetPlayground })))
const RequestPopup = lazy(() => import('./components/RequestPopup').then((module) => ({ default: module.RequestPopup })))
const PanelWindow = lazy(() => import('./components/PanelWindow').then((module) => ({ default: module.PanelWindow })))
const DesktopPetWindow = lazy(() => import('./components/DesktopPetWindow').then((module) => ({ default: module.DesktopPetWindow })))
const ContactAuthorDialog = lazy(() => import('./components/ContactAuthor').then((module) => ({ default: module.ContactAuthorDialog })))

// The card of waiting requests (main's request-popup.ts) is this page too, with only what it needs:
// the main window alone tells the user things, counts on the dock and keeps worktrees current.
const popup = location.hash === '#request-popup'
const desktopPet = location.hash === '#desktop-pet'
const panelKind = thisPanelKind()
// The pet's playground (components/PetPlayground.tsx): the stage with a stand-in for the app, no core.
const settingsPreview = import.meta.env.DEV && ['#pet-settings', '#settings'].includes(location.hash)
const playground = location.hash === '#pet-playground' || settingsPreview
if (settingsPreview) useCore.setState({ settingsOpen: true, settingsSection: location.hash === '#pet-settings' ? 'pet' : 'appearance' })
if (window.antumi?.platform) document.documentElement.dataset.platform = window.antumi.platform

startUiLanguage()
followPreferences()

// Outside React so StrictMode's double-mount can't start two loops.
if (playground) {
  if (new URLSearchParams(location.search).has('port')) startCoreConnection('requests')
  startAppearance()
  startBackgroundRest()
  startCodeFont()
} else if (desktopPet) {
  document.documentElement.dataset.window = 'desktop-pet'
  void import('./components/DesktopPetWindow').then(({ followDesktopPet }) => {
    const stopDesktopPet = followDesktopPet()
    window.addEventListener('beforeunload', stopDesktopPet, { once: true })
  })
  startCoreConnection('pet')
  startAppearance()
  startCodeFont()
} else if (popup) {
  document.documentElement.dataset.window = 'request-popup'
  void import('./components/RequestPopup').then(({ followRequestPopup }) => followRequestPopup())
  startCoreConnection('requests')
  startAppearance()
  startCodeFont()
} else if (panelKind) {
  startPanelWindowPage()
  startCoreConnection()
  startAppearance()
  startBackgroundRest()
  startCodeFont()
} else {
  startCoreConnection()
  startAppearance()
  startBackgroundRest()
  startCodeFont()
  applyTitleBar()
  startUnsavedEditRetries()
  startWorktreeUpdates()
  startNotifications()
  const stopDesktopPetHost = startDesktopPetHost()
  window.addEventListener('beforeunload', stopDesktopPetHost, { once: true })
  startInboxSeen()
  startDisabledAgentsMirror()
  startPanelWindowHost()
  startCloseBehavior()
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('missing #root')
}
createRoot(root).render(
  <StrictMode>
    <WindowErrorBoundary>
      {desktopPet ? (
        <Suspense fallback={null}>
          <DesktopPetWindow />
        </Suspense>
      ) : (
        <>
          <Suspense fallback={null}>
            {settingsPreview ? <div className="app"><SettingsPage /></div> : playground ? <PetPlayground /> : popup ? <RequestPopup /> : panelKind ? <PanelWindow kind={panelKind} /> : <App />}
          </Suspense>
          <ConfirmDialog />
          <CloseConfirmDialog />
          <ServerFolderDialog />
        </>
      )}
    </WindowErrorBoundary>
    {!desktopPet && (
      <Suspense fallback={null}>
        <ContactAuthorDialog />
      </Suspense>
    )}
  </StrictMode>
)
