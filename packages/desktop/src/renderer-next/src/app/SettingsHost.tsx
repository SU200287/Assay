import { lazy, Suspense, useEffect } from 'react'
import { useCore } from '../core/core'
import { matchesKeybindingAction } from './keybindings-store'
import { useShell } from './store'

// The settings panel (and its large settings page tree) is split out of the first-screen bundle.
const loadSettingsPanel = () => import('./SettingsPanel')
const SettingsPanel = lazy(() => loadSettingsPanel().then((module) => ({ default: module.SettingsPanel })))

// The gear is wired in the sidebar later; the shortcut works from anywhere now.
export function SettingsHost() {
  const rpc = useCore((state) => state.rpc)
  const open = useShell((state) => state.settingsOpen)
  const setOpen = useShell((state) => state.setSettingsOpen)

  useEffect(() => {
    const openSettings = () => setOpen(true)
    const shortcut = (event: KeyboardEvent) => {
      if (!matchesKeybindingAction('open-settings', event)) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener('assay:open-settings', openSettings)
    window.addEventListener('keydown', shortcut)
    return () => {
      window.removeEventListener('assay:open-settings', openSettings)
      window.removeEventListener('keydown', shortcut)
    }
  }, [setOpen])

  // Warm the settings chunk after the first screen settles, so the usual first open is immediate.
  useEffect(() => {
    const timer = window.setTimeout(() => { void loadSettingsPanel() }, 1500)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    open && rpc ? (
      <Suspense fallback={null}>
        <SettingsPanel rpc={rpc} onClose={() => setOpen(false)} />
      </Suspense>
    ) : null
  )
}
