import { useEffect, useState } from 'react'
import { agentDescriptor, tightestWindow, type AgentUsage, type AppEnvironment, type DeepSeekStatus, type ShiftDigest } from '@antumi/protocol'
import { useCore } from '../core/core'
import { useShell } from './store'
import { openBrowserTab } from '../dock/browser-focus'
import { Icon } from '../ui/Icon'
import { AgentMark, DeepSeekMark } from '../ui/AgentMark'
import { openSettingsAt } from './settings-deeplink'
import { formatBytes, updateOffered, useUpdate } from './update-state'
import './shift-panel.css'

function minuteToClock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

function clockToMinute(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? hour * 60 + minute : null
}

const permissionLabels: Record<string, string> = {
  ask: '逐项确认',
  acceptEdits: '自动接受编辑',
  plan: '规划',
  auto: '自动判断',
  readOnly: '只读',
  bypass: '全部放行'
}

function currencyText(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value)
  } catch {
    return `${currency} ${value.toFixed(2)}`
  }
}

// 与 Orca 底栏一致的紧凑写法：41M、1.2k。
function compactCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`
  return String(count)
}

function balanceLabel(status: DeepSeekStatus): string {
  if (status.status !== 'ok') return '余额 —'
  if (!status.entries.length) return status.available ? '余额 —' : '余额不足'
  return status.entries.map((entry) => currencyText(entry.total, entry.currency)).join(' · ')
}

export function StatusBar() {
  const rpc = useCore((state) => state.rpc)
  const status = useCore((state) => state.status)
  const conversations = useCore((state) => state.conversations)
  const activeId = useCore((state) => state.activeId)
  const active = conversations.find((conversation) => conversation.id === activeId)
  const [environment, setEnvironment] = useState<AppEnvironment | null>(null)
  const [usage, setUsage] = useState<AgentUsage | null>(null)
  const [shiftDigest, setShiftDigest] = useState<ShiftDigest | null>(null)
  const [shiftOpen, setShiftOpen] = useState(false)
  const [shiftBusy, setShiftBusy] = useState(false)
  const [deepseek, setDeepseek] = useState<DeepSeekStatus | null>(null)
  const [deepseekToday, setDeepseekToday] = useState<number | null>(null)
  const [deepseekLoading, setDeepseekLoading] = useState(false)
  const [deepseekNonce, setDeepseekNonce] = useState(0)
  const updateState = useUpdate((state) => state.state)
  const updateAvailable = updateOffered(updateState)

  useEffect(() => {
    if (!rpc || !activeId) {
      setEnvironment(null)
      return
    }
    let disposed = false
    void rpc.call('environments.status', { id: activeId }).then((next) => {
      if (!disposed) setEnvironment(next)
    }).catch(() => {})
    const off = rpc.on('environments.changed', ({ environment: next }) => {
      if (!disposed && next.conversationId === activeId) setEnvironment(next)
    })
    return () => {
      disposed = true
      off()
    }
  }, [rpc, activeId])

  useEffect(() => {
    if (!rpc || !active) {
      setUsage(null)
      return
    }
    let disposed = false
    const load = () => {
      void rpc.call('usage.list', {}).then((list) => {
        if (!disposed) setUsage(list.find((each) => each.agent === active.agent) ?? null)
      }).catch(() => {})
    }
    load()
    const timer = setInterval(load, 60_000)
    const off = rpc.on('usage.changed', ({ usage: next }) => {
      if (!disposed && next.agent === active.agent) setUsage(next)
    })
    return () => {
      disposed = true
      clearInterval(timer)
      off()
    }
  }, [rpc, active?.agent])

  useEffect(() => {
    if (!rpc || !rpc.features.includes('shift-digest')) {
      setShiftDigest(null)
      return
    }
    let disposed = false
    const load = () => {
      void rpc.call('shift.digest', {}).then((next) => {
        if (!disposed) setShiftDigest(next)
      }).catch(() => {})
    }
    load()
    const timer = setInterval(load, 60_000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [rpc])

  const updateShift = async (patch: {
    enabled?: boolean
    startMinute?: number
    endMinute?: number
    markSeen?: boolean
  }): Promise<void> => {
    if (!rpc || shiftBusy) return
    setShiftBusy(true)
    try {
      setShiftDigest(await rpc.call('shift.update', patch))
    } catch (error) {
      useShell.getState().notify(`保存值班设置失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setShiftBusy(false)
    }
  }

  const openShift = () => {
    setShiftOpen(true)
    if (rpc?.features.includes('shift-digest')) {
      void rpc.call('shift.digest', {}).then(setShiftDigest).catch(() => {})
    }
  }

  // 余额每 5 分钟读一次；今日 token 每 1 分钟读一次。手动刷新同时触发两者。
  const deepseekConfigured = deepseek !== null && deepseek.status !== 'not-configured'
  useEffect(() => {
    if (!rpc || !rpc.features.includes('deepseek-status')) {
      setDeepseek(null)
      setDeepseekLoading(false)
      return
    }
    let disposed = false
    const load = async () => {
      try {
        const next = await rpc.call('deepseek.status', {
          agent: active?.agent ?? null,
          providerId: active?.modelProvider ?? null
        })
        if (!disposed) setDeepseek(next)
      } catch {
        if (!disposed) setDeepseek((previous) => (previous && previous.status !== 'not-configured' ? previous : { status: 'failed', message: null }))
      } finally {
        if (!disposed) setDeepseekLoading(false)
      }
    }
    void load()
    const timer = setInterval(() => void load(), 5 * 60_000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [rpc, active?.agent, active?.modelProvider, deepseekNonce])

  // 今日 token 只统计本软件会话的用量（含缓存命中）；未配置 DeepSeek Key 时不读取。
  useEffect(() => {
    if (!rpc || !deepseekConfigured) {
      setDeepseekToday(null)
      return
    }
    let disposed = false
    const load = async () => {
      try {
        const history = await rpc.call('usage.history', {
          range: 1,
          source: 'antumi',
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
        })
        if (disposed) return
        const today = history.days.at(-1)
        setDeepseekToday(today ? today.input + today.output : 0)
      } catch {
        if (!disposed) setDeepseekToday(null)
      }
    }
    void load()
    const timer = setInterval(() => void load(), 60_000)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [rpc, deepseekConfigured, deepseekNonce])

  const usageWindow = usage ? tightestWindow(usage.windows) : null
  const permission = active?.chatOptions?.permissionMode ?? null
  const model = active?.chatOptions?.model ?? null
  const showDeepseek = deepseekConfigured
  const hasLeadingLeft = Boolean(showDeepseek || updateAvailable || status !== 'connected')
  // 底栏只做提示与入口；下载进度、安装、跳过和发布说明都收在 设置 → 通用 → 软件更新。
  const updateBusy = updateState?.status === 'downloading' || updateState?.status === 'installing'
  const updateLabel = updateState?.status === 'downloading'
    ? updateState.progress !== null
      ? `正在下载更新 ${Math.round(updateState.progress * 100)}%（${formatBytes(updateState.downloadedBytes)}）`
      : `正在下载更新（${formatBytes(updateState.downloadedBytes)}）`
    : updateState?.status === 'installing'
      ? '正在安装更新…'
      : `新版本 v${updateState?.latest?.version ?? ''}`

  return (
    <>
      <footer className="status-bar" aria-label="状态栏">
        <div className="status-left">
          <span
            className={`status-conn${status === 'error' ? ' is-error' : status === 'connected' ? '' : ' is-idle'}`}
            title={status === 'connected' ? '已连接 core' : status === 'error' ? '连接失败' : status === 'connecting' ? '正在连接…' : '演示模式'}
            role="status"
            aria-label={status === 'connected' ? '已连接' : status === 'error' ? '连接失败' : '演示模式'}
          >
            <i aria-hidden="true" />
          </span>
            {updateAvailable ? (
              <button
                type="button"
                className={`status-update${updateBusy ? ' is-busy' : ''}`}
                title="查看并安装更新"
                disabled={updateState?.status === 'installing'}
                onClick={() => openSettingsAt({ section: 'general', anchor: 'settings-update' })}
              >
                <Icon name="down" size={11} />
                <span>{updateLabel}</span>
              </button>
            ) : null}
            {showDeepseek && deepseek ? (
              <span className="status-deepseek">
                <DeepSeekMark size={12} />
                <span
                  className="status-deepseek-balance"
                  title={
                    deepseek.status === 'failed'
                      ? `DeepSeek 余额读取失败${deepseek.message ? `：${deepseek.message}` : ''}`
                      : 'DeepSeek 账户余额'
                  }
                >
                  {balanceLabel(deepseek)}
                </span>
                {deepseekToday !== null ? (
                  <span className="status-deepseek-tokens" title={`今日本软件消耗 ${deepseekToday.toLocaleString()} tokens（含缓存命中）`}>
                    <AgentMark agent="claude" size={11} />
                    <span className="status-deepseek-unit">今日</span>
                    {compactCount(deepseekToday)}
                    <span className="status-deepseek-unit">tok</span>
                  </span>
                ) : null}
                <button
                  type="button"
                  className={`status-deepseek-refresh${deepseekLoading ? ' is-loading' : ''}`}
                  title="刷新 DeepSeek 余额与今日 token"
                  aria-label="刷新 DeepSeek 余额与今日 token"
                  disabled={deepseekLoading}
                  onClick={() => {
                    setDeepseekLoading(true)
                    setDeepseekNonce((value) => value + 1)
                  }}
                >
                  <Icon name="refresh" size={11} />
                </button>
              </span>
            ) : null}
            {status !== 'connected' ? (
              <>
                <span className={`state-dot ${status === 'error' ? 'bad' : ''}`} aria-hidden="true" />
                <span className="status-item">
                  {status === 'connecting' ? '正在连接…' : status === 'error' ? '连接失败' : '演示模式'}
                </span>
              </>
            ) : null}
            {environment?.status === 'running' ? (
              <>
                {hasLeadingLeft ? <span className="status-sep">·</span> : null}
                <span className="status-item status-env" title={environment.url ?? undefined}>
                  项目运行中{environment.port ? ` :${environment.port}` : ''}
                </span>
              </>
            ) : environment?.status === 'starting' ? (
              <>
                {hasLeadingLeft ? <span className="status-sep">·</span> : null}
                <span className="status-item">项目启动中…</span>
              </>
            ) : environment?.status === 'failed' ? (
              <>
                {hasLeadingLeft ? <span className="status-sep">·</span> : null}
                <span className="status-item status-bad">项目启动失败</span>
              </>
            ) : null}
          </div>

        <div className="status-right">
            {shiftDigest?.settings.enabled ? (
              <button
                type="button"
                className={`status-shift${shiftDigest.active ? ' is-active' : ''}`}
                title={shiftDigest.active ? '当前值班中，查看交班摘要' : '查看交班摘要'}
                onClick={openShift}
              >
                {shiftDigest.active ? '值班中' : '交班摘要'}
              </button>
            ) : null}
            {usageWindow ? (
              <span className="status-item status-usage" title={`${usageWindow.usedPercent}% 已用`}>
                <span className="status-meter" aria-hidden="true">
                  <i style={{ width: `${usageWindow.usedPercent}%` }} />
                </span>
                {usage?.status === 'signed-out' ? '未登录' : `${Math.round(usageWindow.usedPercent)}%`}
              </span>
            ) : null}
            {active ? <span className="status-item">{agentDescriptor(active.agent).label}</span> : null}
            {model ? <span className="status-item mono">{model}</span> : active ? <span className="status-item">默认模型</span> : null}
            {permission ? <span className="status-item">{permissionLabels[permission] ?? permission}</span> : null}
            {active && rpc?.features.includes('browser') ? (
              <button
                type="button"
                className="status-browser"
                title="打开内置浏览器"
                onClick={() => {
                  if (activeId) useShell.getState().openChat(activeId)
                  openBrowserTab()
                }}
              >
                <Icon name="globe" size={11} />
                浏览器
              </button>
            ) : null}
          <span className="status-version">Assay</span>
        </div>
      </footer>
      {shiftOpen && shiftDigest ? (
        <div
          className="shift-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="交班摘要"
          onClick={(event) => {
            if (event.target === event.currentTarget) setShiftOpen(false)
          }}
        >
          <section className="shift-panel">
            <header className="shift-head">
              <strong>值班与交班摘要</strong>
              <button type="button" className="icon-btn tiny" aria-label="关闭交班摘要" onClick={() => setShiftOpen(false)}>×</button>
            </header>
            <div className="shift-controls">
              <label className="shift-check">
                <input
                  type="checkbox"
                  checked={shiftDigest.settings.enabled}
                  disabled={shiftBusy}
                  onChange={(event) => void updateShift({ enabled: event.target.checked })}
                />
                启用值班班次
              </label>
              <label>
                开始
                <input
                  type="time"
                  value={minuteToClock(shiftDigest.settings.startMinute)}
                  disabled={shiftBusy}
                  onChange={(event) => {
                    const minute = clockToMinute(event.target.value)
                    if (minute !== null) void updateShift({ startMinute: minute })
                  }}
                />
              </label>
              <label>
                结束
                <input
                  type="time"
                  value={minuteToClock(shiftDigest.settings.endMinute)}
                  disabled={shiftBusy}
                  onChange={(event) => {
                    const minute = clockToMinute(event.target.value)
                    if (minute !== null) void updateShift({ endMinute: minute })
                  }}
                />
              </label>
            </div>
            <pre className="shift-summary">{shiftDigest.summary}</pre>
            <footer className="shift-foot">
              <button
                type="button"
                className="btn small"
                disabled={shiftBusy}
                onClick={() => void updateShift({ markSeen: true })}
              >
                标记已交班
              </button>
              <button
                type="button"
                className="btn small ghost"
                onClick={() => {
                  void navigator.clipboard?.writeText(shiftDigest.summary).then(
                    () => useShell.getState().notify('已复制交班摘要'),
                    () => useShell.getState().notify('复制失败，请手动复制摘要')
                  )
                }}
              >
                复制摘要
              </button>
              <span className="shift-spacer" />
              {shiftDigest.recommendedAgent ? (
                <span className="shift-recommend">建议优先：{agentDescriptor(shiftDigest.recommendedAgent).label}</span>
              ) : null}
            </footer>
          </section>
        </div>
      ) : null}
    </>
  )
}
