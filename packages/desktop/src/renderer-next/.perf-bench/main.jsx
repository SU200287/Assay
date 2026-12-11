import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useCore } from '../src/core/core'
import { RealThread } from '../src/conversation/RealThread'
import { DiffView } from '../src/dock/DiffView'
import { Markdown } from '../src/ui/Markdown'
import { conversationFixture, diffText, longMarkdown, threadItems } from './fixtures'
import '../src/ui/tokens.css'
import '../src/ui/shell.css'
import '../src/ui/markdown.css'

const params = new URLSearchParams(location.search)
const mode = params.get('mode') ?? 'thread'
const focusParam = Number(params.get('focus') ?? '')

const noop = () => {}

function fakeRpc() {
  return {
    call: async () => ({ lines: [] }),
    on: () => noop,
    features: [],
    close: noop
  }
}

function ThreadBench() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', minHeight: 0 }}>
      <RealThread />
    </div>
  )
}

function DiffBench() {
  const focus = Number.isFinite(focusParam) && focusParam > 0 ? { newNo: focusParam, oldNo: focusParam } : null
  return (
    <div style={{ padding: 16 }}>
      <DiffView
        rpc={fakeRpc()}
        conversationId="bench"
        path="src/big.ts"
        text={diffText(10000)}
        agentLines={new Set()}
        focus={focus}
        attributionNonce={0}
        notify={noop}
      />
    </div>
  )
}

function MarkdownBench() {
  const text = longMarkdown()
  return (
    <div style={{ padding: 16 }}>
      <div className="real-reply">
        <Markdown text={text} segmented />
      </div>
    </div>
  )
}

function prepare() {
  if (mode === 'thread') {
    const { items } = threadItems()
    useCore.setState({
      status: 'connected',
      error: null,
      rpc: null,
      conversations: [conversationFixture()],
      itemsByConversation: { bench: items },
      pages: { bench: { before: null, truncated: false } },
      activeId: 'bench',
      tasks: [],
      recentProjects: []
    })
  }
}

prepare()

const Bench = mode === 'thread' ? ThreadBench : mode === 'diff' ? DiffBench : MarkdownBench
const container = document.getElementById('root')
const root = createRoot(container)

const longTasks = []
window.__longTasks = longTasks
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration))
  }).observe({ entryTypes: ['longtask'] })
} catch {
  // Older engines without longtask entries simply report none.
}

const started = performance.now()
flushSync(() => {
  root.render(<Bench />)
})
const committed = performance.now()

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const firstPaint = performance.now()
    setTimeout(() => {
      const memory = performance.memory ? performance.memory.usedJSHeapSize : null
      window.__bench = {
        mode,
        initialCommitMs: committed - started,
        firstPaintMs: firstPaint - started,
        domNodes: document.querySelectorAll('*').length,
        htmlLength: document.documentElement.outerHTML.length,
        memoryBytes: memory,
        longTasks,
        done: true
      }
    }, 250)
  })
})

window.__benchReady = true
