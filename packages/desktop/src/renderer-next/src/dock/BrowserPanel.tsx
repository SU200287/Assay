import { useEffect, useRef, useState } from 'react'
import type { BrowserHandoff, BrowserStatus, BrowserTab, RpcConnection } from '@antumi/protocol'
import { useCore } from '../core/core'
import { Icon } from '../ui/Icon'

const CHUNK = 512 * 1024

// 只有 Agent 声明了页面条件时才会自动继续；无论是否自动，用户仍可点「完成，继续」。
// 不含 urlIncludes：仅发生跳转并不等同于 Agent 在等的内容已经出现。
function handoffAutoResumes(handoff: BrowserHandoff): boolean {
  const when = handoff.resumeWhen
  return Boolean(
    when && (when.fieldFilled || when.selector || when.selectorGone || when.text || when.cookie)
  )
}

const reasonLabel: Record<string, string> = {
  credentials: '登录',
  otp: '验证码',
  captcha: '人机验证',
  input: '填写',
  confirmation: '确认',
  payment: '支付',
  consent: '同意',
  other: '需要你操作'
}

async function readImage(rpc: RpcConnection, id: string): Promise<string> {
  const info = await rpc.call('attachments.stat', { id })
  const parts: string[] = []
  for (let offset = 0; offset < info.size; offset += CHUNK) {
    const part = await rpc.call('attachments.read', {
      id,
      offset,
      length: Math.min(CHUNK, info.size - offset)
    })
    parts.push(part.data)
  }
  return `data:${info.mime};base64,${parts.join('')}`
}

export function BrowserPanel({ conversationId }: { conversationId: string }) {
  const rpc = useCore((state) => state.rpc)
  const [tabs, setTabs] = useState<BrowserTab[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [url, setUrl] = useState('https://example.com')
  const [status, setStatus] = useState<BrowserStatus | null>(null)
  const [image, setImage] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const current = tabs.find((tab) => tab.id === currentId) ?? tabs[0] ?? null
  const autoResumes = current?.handoff ? handoffAutoResumes(current.handoff) : false
  const loading = useRef(false)
  const frame = useRef<HTMLDivElement>(null)

  const shot = async (tab: BrowserTab) => {
    if (!rpc || loading.current) return
    // While the user drives, a screenshot is both useless and risky; the live view is the page.
    if (tab.handoff && tab.handoff.state !== 'done') return
    loading.current = true
    setBusy(true)
    try {
      const screenshot = await rpc.call('browser.screenshot', { conversationId, tabId: tab.id })
      setImage(await readImage(rpc, screenshot.image.id))
      setNote(null)
    } catch (error) {
      setNote(`无法读取页面：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      loading.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!rpc) return
    let disposed = false
    const offTabs = rpc.on('browser.tabsChanged', ({ tabs: next }) => {
      if (!disposed) setTabs(next)
    })
    const offStatus = rpc.on('browser.changed', ({ status: next }) => {
      if (!disposed) setStatus(next)
    })
    void (async () => {
      const now = await rpc.call('browser.status', {}).catch(() => null)
      if (!disposed) setStatus(now)
      if (now?.state !== 'ready') {
        setNote(now?.message ?? '浏览器还没启动；打开一次页面会重试。')
        return
      }
      const next = await rpc.call('browser.watchAll', {}).catch(() => [])
      if (disposed) return
      setTabs(next)
      if (next[0]) setCurrentId(next[0].id)
    })()
    return () => {
      disposed = true
      offTabs()
      offStatus()
      void rpc.call('browser.unwatchAll', {}).catch(() => {})
    }
  }, [rpc])

  useEffect(() => {
    const element = frame.current
    if (!current || !element) return
    const report = () => {
      const rect = element.getBoundingClientRect()
      window.antumi?.browserBounds?.({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
    }
    void window.antumi?.browserShow?.(current.id).catch(() => {})
    const raf = requestAnimationFrame(report)
    const observer = new ResizeObserver(report)
    observer.observe(element)
    window.addEventListener('resize', report)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('resize', report)
      void window.antumi?.browserShow?.(null).catch(() => {})
    }
  }, [current?.id])

  useEffect(() => {
    if (current) void shot(current)
    // The tab's URL changes with navigation; the id is what should re-open a preview.
  }, [current?.id])

  const closeCurrent = async () => {
    if (!rpc || !current) return
    setBusy(true)
    try {
      if (current.conversationId) {
        await rpc.call('browser.close', { conversationId: current.conversationId, tabId: current.id })
      } else {
        await rpc.call('browser.closeTab', { tabId: current.id })
      }
      setTabs((tabs) => tabs.filter((tab) => tab.id !== current.id))
      setCurrentId(null)
      setImage(null)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const open = async () => {
    if (!rpc) return
    const target = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`
    setBusy(true)
    try {
      const tab = await rpc.call('browser.newTab', { conversationId, url: target })
      setTabs((tabs) => [...tabs.filter((each) => each.id !== tab.id), tab])
      setCurrentId(tab.id)
      setNote(null)
    } catch (error) {
      setNote(`无法打开：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const finishHandoff = async () => {
    if (!rpc || !current) return
    setBusy(true)
    try {
      await rpc.call('browser.finishHandoff', { tabId: current.id })
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const go = async (to: { url: string } | { history: 'back' | 'forward' | 'reload' }) => {
    if (!rpc || !current) return
    setBusy(true)
    try {
      await rpc.call('browser.navigate', { conversationId, tabId: current.id, to })
      await shot({ ...current, url: 'url' in to ? to.url : current.url })
    } catch (error) {
      setNote(`导航失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="real-browser">
      <div className="browser-bar">
        <button type="button" className="icon-btn tiny" title="后退" aria-label="后退" onClick={() => void go({ history: 'back' })}>
          ‹
        </button>
        <button type="button" className="icon-btn tiny" title="前进" aria-label="前进" onClick={() => void go({ history: 'forward' })}>
          ›
        </button>
        <button type="button" className="icon-btn tiny" title="刷新" aria-label="刷新" onClick={() => void go({ history: 'reload' })}>
          <Icon name="refresh" size={12} />
        </button>
        <input
          className="real-input"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void open()
          }}
          placeholder="输入网址，Enter 打开"
          aria-label="网址"
        />
        <button type="button" className="icon-btn tiny" title="关闭标签" aria-label="关闭标签" disabled={!current || busy} onClick={() => void closeCurrent()}>
          ×
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void open()}>
          打开
        </button>
      </div>

      {tabs.length ? (
        <div className="browser-tabs" role="tablist" aria-label="浏览器标签页">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className="browser-tab"
              aria-selected={tab.id === current?.id}
              title={tab.url}
              onClick={() => setCurrentId(tab.id)}
            >
              {tab.title || tab.url || '新标签页'}
            </button>
          ))}
        </div>
      ) : null}

      {current?.handoff && current.handoff.state !== 'done' ? (
        <div className="browser-handoff">
          <div>
            <strong>{reasonLabel[current.handoff.reason] ?? '需要你操作'}</strong>
            {current.handoff.target?.description ? <span>：{current.handoff.target.description}</span> : null}
          </div>
          {current.handoff.message ? <small>{current.handoff.message}</small> : null}
          <div className="browser-handoff-foot">
            {autoResumes ? <span className="handoff-auto-hint">填完会自动继续</span> : null}
            <button type="button" className="btn primary" disabled={busy} onClick={() => void finishHandoff()}>
              完成，继续
            </button>
          </div>
        </div>
      ) : null}
      {note ? <div className="note">{note}</div> : null}
      <div className="browser-frame" ref={frame}>
        {image ? (
          <img src={image} alt={current?.title || '页面截图'} />
        ) : (
          <div className="note browser-empty">{busy ? '正在截图…' : '还没有打开页面。'}</div>
        )}
      </div>
      <div className="note">页面由原生视图承载，可直接点击和输入；截图用于预览。</div>
    </div>
  )
}
