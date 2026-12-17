// 在独立浏览器上下文中挂载真实聊天区，桩只模拟 core 的回执和回合通知。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const entry = '/scripts/turn-control-fixture.tsx'
const server = await createServer({
  root,
  configFile: false,
  cacheDir: 'node_modules/.vite-turn-control',
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: { entries: [entry.slice(1)] },
  plugins: [{
    name: 'turn-control-fixture',
    configureServer(vite) {
      vite.middlewares.use('/turn-test', (request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8')
        response.end('<link rel="icon" href="data:,"><div id="root"></div><script type="module" src="' + entry + '"></script>')
      })
    }
  }]
})
let browser
try {
  await server.listen()
  const executablePath = [
    process.env.ANTUMI_CHROMIUM,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  ].find((path) => path && existsSync(path))
  browser = await chromium.launch({ executablePath, headless: true })
  const page = await browser.newPage()
  page.on('pageerror', (error) => console.error(error.stack))
  page.on('console', (event) => {
    if (event.type() === 'error') console.error(event.text().slice(0, 400))
  })
  page.setDefaultTimeout(45000)
  await page.goto(server.resolvedUrls.local[0] + 'turn-test')
  const stop = page.locator('button.send.stop')
  await stop.waitFor()
  const input = page.locator('textarea').last()
  await input.fill('保留我的修改')
  const delay = await stop.evaluate((button) => new Promise((resolve, reject) => {
    const start = performance.now()
    const observer = new MutationObserver(() => {
      if (button.getAttribute('aria-label') !== '正在停止') return
      observer.disconnect()
      resolve(performance.now() - start)
    })
    observer.observe(button, { attributes: true })
    button.click()
    setTimeout(() => reject(new Error('无停止反馈')), 2000)
  }))
  console.log('click-to-DOM-ms', delay)
  assert.equal(await input.inputValue(), '保留我的修改')
  await page.keyboard.press('Escape')
  await page.getByText('重试中断', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.stopCalls), ['conversations.interrupt'])
  await page.getByText('强制停止进程', { exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.stopCalls), ['conversations.interrupt', 'conversations.stopInterruptedTurn'])
  console.log('PASS draft, Escape deduplication, explicit force stop')
  // 只在隔离页面模拟草稿配额耗尽，确保失败时能继续编辑、重试并恢复最新内容。
  await page.reload()
  await stop.waitFor()
  assert.equal(await input.inputValue(), '保留我的修改')
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('assay.draft.')) {
        throw new DOMException('模拟存储写满', 'QuotaExceededError')
      }
      original.call(this, key, value)
    }
    window.restoreDraftStorage = () => {
      Storage.prototype.setItem = original
    }
  })
  await input.fill('存储写满后继续编辑')
  const retrySave = page.getByText('重试保存', { exact: true })
  await retrySave.waitFor()
  assert.equal(await input.inputValue(), '存储写满后继续编辑')
  await page.evaluate(() => window.restoreDraftStorage())
  await retrySave.click()
  await retrySave.waitFor({ state: 'hidden' })
  await page.reload()
  await stop.waitFor()
  assert.equal(await input.inputValue(), '存储写满后继续编辑')
  await input.fill('关窗前最后一句')
  await page.reload()
  await stop.waitFor()
  assert.equal(await input.inputValue(), '关窗前最后一句')
  console.log('PASS draft quota, retry and reload before debounce')

  for (const action of ['withdraw', 'edit', 'replaced', 'send']) {
    // 每次重载恢复模拟运行态。前一场景的本机草稿仍可由用户编辑。
    await page.reload()
    await stop.waitFor()
    await page.evaluate((name) => {
      window.name = name
    }, action)
    await input.fill('停止后发送')
    await stop.click()
    await page.locator('.send-anchor > button.send').click()
    const undo = page.getByText('撤回并保留草稿', { exact: true })
    await undo.waitFor()
    if (action === 'withdraw') await undo.click()
    if (action === 'edit') await input.fill('继续修改')
    await page.evaluate(() => window.settle())
    await undo.waitFor({ state: 'hidden' })
    await stop.waitFor({ state: 'hidden' })
    if (action === 'send') {
      await page.waitForFunction(() => window.sends.length > 0)
      await page.evaluate(() => window.settle())
      assert.deepEqual(await page.evaluate(() => window.sends), ['停止后发送'])
    } else {
      assert.equal(await input.inputValue(), action === 'edit' ? '继续修改' : '停止后发送')
      assert.deepEqual(await page.evaluate(() => window.sends), [])
    }
    console.log('PASS waiting send', action)
  }
} finally {
  await browser?.close()
  await server.close()
}
