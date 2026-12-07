import '@fontsource-variable/geist-mono'
import './ui/tokens.css'
import './ui/shell.css'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
