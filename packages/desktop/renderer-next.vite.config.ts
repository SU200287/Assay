import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import { productionCsp } from './electron.vite.config'

// Production build of the only shell the app ships. electron-vite builds main and preload; this
// config builds the renderer, so its default `src/renderer` entry is never touched.
export default defineConfig({
  root: fileURLToPath(new URL('./src/renderer-next', import.meta.url)),
  base: './',
  plugins: [react(), productionCsp()],
  build: {
    outDir: fileURLToPath(new URL('./out/renderer-next', import.meta.url)),
    emptyOutDir: true
  }
})
