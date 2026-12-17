import { useEffect, useState } from 'react'
import { confirmAction } from '../ui/confirm'
import type { BrowserHistoryEntry } from '@antumi/protocol'
import { useCore } from '../core/core'
import './browser-design.css'

const AGENTS_KEY = 'assay.browserHistoryAgents'

export function readBrowserHistoryAgents(): boolean {
  try {
    return localStorage.getItem(AGENTS_KEY) === '1'
  } catch {
    return false
  }
}

function writeBrowserHistoryAgents(agents: boolean): void {
  try {
    if (agents) localStorage.setItem(AGENTS_KEY, '1')
    else localStorage.removeItem(AGENTS_KEY)
  } catch {
    // The preference is a convenience; a cleared store just loses it.
  }
}

export function useBrowserHistory(
  query: string,
  options: {
    limit: number
    order?: 'recent' | 'frequent'
    agents?: boolean
    wanted?: boolean
  }
): BrowserHistoryEntry[] | null {
  const rpc = useCore((state) => state.rpc)
  const supported = rpc?.features.includes('browser-history') ?? false
  const [entries, setEntries] = useState<BrowserHistoryEntry[] | null>(null)
  const [version, setVersion] = useState(0)
  const wanted = options.wanted ?? true
  const order = options.order ?? 'recent'
  const agents = options.agents ?? false
  const limit = options.limit

  useEffect(() => {
    if (!rpc || !supported) return
    return rpc.on('browserHistory.changed', () => setVersion((value) => value + 1))
  }, [rpc, supported])

  useEffect(() => {
    setEntries(null)
    if (!rpc || !supported || !wanted) return
    let live = true
    const timer = window.setTimeout(() => {
      void rpc.call('browserHistory.search', { query, agents, order, limit }).then(
        (next) => {
          if (live) setEntries(next)
        },
        () => {
          if (live) setEntries([])
        }
      )
    }, 120)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [rpc, supported, query, agents, order, limit, wanted, version])

  return supported ? entries : null
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export function BrowserHistoryPanel({
  onOpen,
  onError
}: {
  onOpen: (url: string) => void
  onError: (message: string) => void
}) {
  const rpc = useCore((state) => state.rpc)
  const supported = rpc?.features.includes('browser-history') ?? false
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState<'recent' | 'frequent'>('recent')
  const [agents, setAgents] = useState(readBrowserHistoryAgents)
  const entries = useBrowserHistory(query, { limit: 100, order, agents })

  const remove = async (entry: BrowserHistoryEntry) => {
    if (!rpc) return
    try {
      await rpc.call('browserHistory.delete', {
        url: entry.url,
        conversationId: entry.conversationId
      })
    } catch (error) {
      onError(`删除历史失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const clear = async () => {
    if (!rpc) return
    const confirmed = await confirmAction({
      title: '清除全部浏览历史？',
      description: '只会清除内置浏览器记录，不影响网站登录状态。',
      confirmLabel: '清除'
    })
    if (!confirmed) return
    try {
      await rpc.call('browserHistory.clear', {})
    } catch (error) {
      onError(`清除历史失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (!supported) return <p className="browser-drawer-empty">当前 core 不支持浏览历史。</p>

  return (
    <div className="browser-history-panel">
      <div className="browser-history-tools">
        <input
          className="real-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索历史"
          aria-label="搜索浏览历史"
        />
        <select
          value={order}
          aria-label="历史排序"
          onChange={(event) => setOrder(event.target.value === 'frequent' ? 'frequent' : 'recent')}
        >
          <option value="recent">最近访问</option>
          <option value="frequent">访问最多</option>
        </select>
        <label className="browser-history-agents">
          <input
            type="checkbox"
            checked={agents}
            onChange={(event) => {
              setAgents(event.target.checked)
              writeBrowserHistoryAgents(event.target.checked)
            }}
          />
          含 Agent
        </label>
        <button type="button" className="btn small ghost" onClick={() => void clear()}>
          清除
        </button>
      </div>
      {entries === null ? (
        <p className="browser-drawer-empty">正在读取历史…</p>
      ) : entries.length ? (
        <ul className="browser-history-list">
          {entries.map((entry) => (
            <li className="browser-history-row" key={`${entry.conversationId ?? ''}\u0000${entry.url}`}>
              <button
                type="button"
                className="browser-history-open"
                title={entry.url}
                onClick={() => onOpen(entry.url)}
              >
                <span className="browser-history-title">{entry.title || hostOf(entry.url)}</span>
                <span className="browser-history-url">
                  {hostOf(entry.url)}
                  {entry.conversationId ? ' · Agent' : ''}
                </span>
                <span className="browser-history-time">
                  {new Date(entry.visitedAt).toLocaleString()} · {entry.visits} 次
                </span>
              </button>
              <button
                type="button"
                className="icon-btn tiny"
                aria-label={`删除历史 ${entry.url}`}
                title="删除这条历史"
                onClick={() => void remove(entry)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="browser-drawer-empty">{query.trim() ? '没有匹配的历史。' : '还没有浏览历史。'}</p>
      )}
    </div>
  )
}
