import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

// The new shell builds on its own while the old renderer still ships in Electron. The next step
// points the desktop window at `out/renderer-next`; until then this is a standalone preview.
export default defineConfig({
  root: fileURLToPath(new URL('./src/renderer-next', import.meta.url)),
  base: './',
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL('./out/renderer-next', import.meta.url)),
    emptyOutDir: true
  }
})
