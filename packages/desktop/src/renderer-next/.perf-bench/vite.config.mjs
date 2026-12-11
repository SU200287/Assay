import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const dir = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root: dir,
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@antumi/protocol': fileURLToPath(new URL('../../../../protocol/src/index.ts', import.meta.url))
    }
  },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true
  }
})
