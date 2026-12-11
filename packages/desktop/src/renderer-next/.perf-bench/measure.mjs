// Temporary benchmark runner. Serves the built harness and drives it with Playwright.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, 'dist')
const label = process.argv[2] ?? 'run'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      const url = decodeURIComponent((request.url ?? '/').split('?')[0])
      const file = path.join(dist, url === '/' ? 'index.html' : url)
      fs.readFile(file, (error, body) => {
        if (error) {
          response.writeHead(404)
          response.end('not found')
          return
        }
        response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
        response.end(body)
      })
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function chromePath() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  ]
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate
  throw new Error('Chrome or Edge not found')
}

const percentile = (values, p) => {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

async function scrollTest(page, selector, step, frames) {
  return page.evaluate(
    async ({ selector, step, frames }) => {
      const element = document.querySelector(selector)
      if (!element) return null
      element.scrollTop = 0
      await new Promise(requestAnimationFrame)
      const deltas = []
      let last = performance.now()
      const started = last
      for (let index = 0; index < frames; index++) {
        await new Promise(requestAnimationFrame)
        const now = performance.now()
        deltas.push(now - last)
        last = now
        element.scrollTop = Math.min(element.scrollHeight, element.scrollTop + step)
      }
      const sorted = [...deltas].sort((left, right) => left - right)
      const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
      return {
        frames,
        totalMs: Math.round(performance.now() - started),
        p50: Math.round(at(50) * 10) / 10,
        p95: Math.round(at(95) * 10) / 10,
        max: Math.round(Math.max(...deltas) * 10) / 10,
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight
      }
    },
    { selector, step, frames }
  )
}

async function inputTest(page) {
  return page.evaluate(async () => {
    const textarea = document.querySelector('.composer-input textarea')
    if (!(textarea instanceof HTMLTextAreaElement)) return null
    textarea.focus()
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
    const setter = descriptor?.set
    if (!setter) return null
    const sync = []
    const frames = []
    for (let index = 0; index < 24; index++) {
      const value = textarea.value + 'x'
      const started = performance.now()
      setter.call(textarea, value)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      sync.push(performance.now() - started)
      await new Promise(requestAnimationFrame)
      frames.push(performance.now() - started)
    }
    const at = (values, p) => {
      const sorted = [...values].sort((left, right) => left - right)
      return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
    }
    return {
      syncMedian: Math.round(at(sync, 50) * 10) / 10,
      syncMax: Math.round(Math.max(...sync) * 10) / 10,
      frameMedian: Math.round(at(frames, 50) * 10) / 10,
      frameMax: Math.round(Math.max(...frames) * 10) / 10
    }
  })
}

async function runThread(page, base) {
  await page.goto(base + '/?mode=thread')
  await page.waitForFunction(() => window.__bench?.done === true, null, { timeout: 120000 })
  const initial = await page.evaluate(() => window.__bench)
  const inputCollapsed = await inputTest(page)
  const scrollCollapsed = await scrollTest(page, '.thread-scroll', 120, 90)

  const expanded = await page.evaluate(async () => {
    const head = document.querySelector('.activity-group-head')
    if (!(head instanceof HTMLElement)) return null
    const tasksBefore = window.__longTasks.length
    const started = performance.now()
    head.click()
    const sync = performance.now() - started
    let timelineMs = null
    for (let index = 0; index < 120; index++) {
      await new Promise(requestAnimationFrame)
      if (document.querySelector('.activity-timeline')) {
        timelineMs = performance.now() - started
        break
      }
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await new Promise((resolve) => setTimeout(resolve, 250))
    return {
      expandSyncMs: Math.round(sync * 10) / 10,
      timelineMs: timelineMs === null ? null : Math.round(timelineMs * 10) / 10,
      expandSettledMs: Math.round(performance.now() - started),
      expandLongTasks: window.__longTasks.slice(tasksBefore),
      domNodes: document.querySelectorAll('*').length,
      memoryBytes: performance.memory ? performance.memory.usedJSHeapSize : null
    }
  })

  const inputExpanded = await inputTest(page)
  const scrollExpanded = await scrollTest(page, '.thread-scroll', 120, 90)
  return { initial, inputCollapsed, scrollCollapsed, expanded, inputExpanded, scrollExpanded }
}

async function runDiff(page, base, focus) {
  await page.goto(base + `/?mode=diff${focus ? `&focus=${focus}` : ''}`)
  await page.waitForFunction(() => window.__bench?.done === true, null, { timeout: 120000 })
  const initial = await page.evaluate(() => window.__bench)
  const focusState = await page.evaluate(() => {
    const list = document.querySelector('.diff-lines')
    const focusRow = document.querySelector('.review-line-wrap.focus')
    return {
      search: location.search,
      targetRendered: focusRow !== null,
      focusRowIndex: focusRow ? focusRow.getAttribute('data-line-index') : null,
      scrollTop: list ? Math.round(list.scrollTop) : null,
      rowCount: document.querySelectorAll('.review-line-wrap').length
    }
  })
  const scroll = await scrollTest(page, '.diff-lines', 40, 120)
  const after = await page.evaluate(() => ({
    domNodes: document.querySelectorAll('*').length,
    memoryBytes: performance.memory ? performance.memory.usedJSHeapSize : null,
    rowCount: document.querySelectorAll('.review-line-wrap').length
  }))
  return { initial, focusState, scroll, after }
}

async function runMarkdown(page, base) {
  await page.goto(base + '/?mode=markdown')
  await page.waitForFunction(() => window.__bench?.done === true, null, { timeout: 120000 })
  return { initial: await page.evaluate(() => window.__bench) }
}

const server = await serve()
const { port } = server.address()
const base = `http://127.0.0.1:${port}`
const browser = await chromium.launch({
  executablePath: chromePath(),
  headless: true,
  args: ['--enable-precise-memory-info', '--js-flags=--expose-gc', '--disable-background-timer-throttling']
})
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.on('pageerror', (error) => console.error('PAGE ERROR', error.message))

const result = { label }
try {
  result.thread = await runThread(page, base)
  result.diff = await runDiff(page, base, null)
  result.diffFocus = await runDiff(page, base, 9000)
  result.markdown = await runMarkdown(page, base)
} finally {
  await browser.close()
  server.close()
}

fs.writeFileSync(path.join(here, `result-${label}.json`), JSON.stringify(result, null, 2))
console.log(JSON.stringify(result, null, 2))
