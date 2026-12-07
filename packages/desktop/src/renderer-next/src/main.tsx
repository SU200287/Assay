import '@fontsource-variable/geist-mono'
import '@xterm/xterm/css/xterm.css'
import './ui/tokens.css'
import './ui/shell.css'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { SettingsHost } from './app/SettingsHost'

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <>
      <App />
      <SettingsHost />
    </>
  )
}
