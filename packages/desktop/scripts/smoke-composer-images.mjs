// From the repository root: node packages/desktop/scripts/smoke-composer-images.mjs
// Use ANTUMI_CHROMIUM for a locally installed Chromium or Chrome executable.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const entry = '/scripts/composer-images-fixture.tsx'
const server = await createServer({
  configFile: false,
  root,
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { entries: [entry.slice(1)] },
  plugins: [{
    name: 'composer-images-fixture',
    configureServer(server) {
      server.middlewares.use('/composer-images-fixture', (_request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8')
        response.end('<html lang="zh-CN"><div id="root"></div><script type="module" src="' + entry + '"></script></html>')
      })
    }
  }]
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.ANTUMI_CHROMIUM, headless: true })
  const page = await browser.newPage()
  page.on('pageerror', (error) => console.error(error))
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(server.resolvedUrls.local[0] + 'composer-images-fixture')
  await page.locator('#add').click()

  // 旧 bug 会一直停在 status=uploading / progress=0，这里会直接超时。
  await page.waitForFunction(
    () => document.querySelector('#state')?.textContent?.includes('"status":"uploaded"'),
    null,
    { timeout: 10_000 }
  )
  const state = JSON.parse(await page.locator('#state').textContent())
  const methods = JSON.parse(await page.locator('#calls').textContent())
  assert.deepEqual(state, [{ status: 'uploaded', progress: 1, id: 'attachment-1' }])
  assert.deepEqual(methods, ['attachments.begin', 'attachments.append', 'attachments.commit'])
  assert.deepEqual(JSON.parse(await page.locator('#notices').textContent()), [])
  assert.equal(await page.locator('.composer-image-upload-label').count(), 0)
  assert.deepEqual(errors, [])
  console.log('composer images upload: ok ' + JSON.stringify({ state, methods }))
} finally {
  await browser?.close()
  await server.close()
}
