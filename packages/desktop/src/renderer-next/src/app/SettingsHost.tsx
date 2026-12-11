import { useEffect, useState } from 'react'
import { useCore } from '../core/core'
import { matchesKeybindingAction } from './keybindings-store'
import { SettingsPanel } from './SettingsPanel'

// The gear is wired in the sidebar later; the shortcut works from anywhere now.
export function SettingsHost() {
  const rpc = useCore((state) => state.rpc)
  const [open, setOpen] = useState(false)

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
  }, [])

  return open && rpc ? <SettingsPanel rpc={rpc} onClose={() => setOpen(false)} /> : null
}
