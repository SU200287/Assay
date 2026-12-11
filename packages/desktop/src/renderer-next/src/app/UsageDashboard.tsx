import { useCallback, useEffect, useState } from 'react'
import {
  AGENT_KINDS,
  DEFAULT_ACCOUNT,
  QUOTA_STALE_MS,
  USAGE_WINDOW_KINDS,
  agentDescriptor,
  usageAccount,
  usageLevel,
  type AgentAccount,
  type AgentStats,
  type AgentUsage,
  type RpcConnection,
  type UsageHistory,
  type UsageWindow
} from '@antumi/protocol'
import './usage-dashboard.css'

// 设置里的时间范围选项；范围同时决定每日成本与最近会话的统计窗口。
const RANGES = [7, 30, 90] as const
type Range = (typeof RANGES)[number]

const COUNT = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })
const COMPACT = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })
const USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})

// 与旧壳一致：金额为 null 表示 core 没有计价数据，不等于 0。
function dollars(value: number | null): string {
  if (value === null) return '—'
  if (value > 0 && value < 0.01) return '<$0.01'
  return USD.format(value)
}

function compact(value: number): string {
  return COMPACT.format(value)
}

function countText(value: number): string {
  return COUNT.format(value)
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

// core 的 day 是客户端时区下的日历日（YYYY-MM-DD），直接截取月日，避免按 UTC 再解析一次。
function dayText(day: string): string {
  return day.slice(5)
}

function clockText(at: number): string {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

function durationText(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '不到 1 分钟'
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分` : `${hours} 小时`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days} 天 ${hours % 24} 小时` : `${days} 天`
}

function windowLabel(window: UsageWindow): string {
  const base =
    window.kind === 'session'
      ? '5 小时'
      : window.kind === 'weekly'
        ? '本周'
        : window.kind === 'monthly'
          ? '本月'
          : '当日'
  return window.model === null ? base : `${base} · ${window.model}`
}

// 重置时间来自各 Agent 自己回报；null 表示服务没有给出未来重置点。
function resetText(window: UsageWindow, now: number): string {
  if (window.resetsAt === null) return '无重置时间'
  if (window.resetsAt <= now) return '即将重置'
  return `${durationText(window.resetsAt - now)}后重置 · ${clockText(window.resetsAt)}`
}

function usageKey(usage: AgentUsage): string {
  return `${usage.agent}/${usageAccount(usage)}`
}

// 旧 core 可能不提供 account 字段：此时额度是默认账号的读数。
function accountText(usage: AgentUsage, accounts: readonly AgentAccount[]): string {
  const id = usageAccount(usage)
  if (id === DEFAULT_ACCOUNT) return '默认账号'
  const account = accounts.find((entry) => entry.agent === usage.agent && entry.id === id)
  return account?.label || account?.email || id
}

function usageProblem(usage: AgentUsage): string | null {
  if (usage.status === 'signed-out') return '未登录，无法读取额度。'
  if (usage.status === 'error') {
    return usage.error === 'auth-expired'
      ? '登录已失效，请在终端重新登录。'
      : `读取额度失败${usage.error ? `：${usage.error}` : ''}。`
  }
  if (usage.windows.length === 0) return '这个账号没有返回额度窗口。'
  return null
}

function staleText(usage: AgentUsage, now: number): string | null {
  if (usage.status === 'error') return '以下为上次读数，可能已过期'
  if (now - usage.updatedAt > QUOTA_STALE_MS) return '读数可能已过期'
  return null
}

function sessionName(cwd: string | null, session: string | null): string {
  if (cwd) {
    const name = cwd.split(/[\\/]/).filter(Boolean).at(-1)
    return name ?? cwd
  }
  return session ?? '后台任务'
}

// usage.history 的账号行只带快照；能对上的账号用用户起的名字，否则退回登录邮箱或账号 id。
function historyAccountText(
  row: Pick<UsageHistory['accounts'][number], 'agent' | 'account' | 'identity'>,
  accounts: readonly AgentAccount[]
): string {
  const id = row.account ?? DEFAULT_ACCOUNT
  const account = accounts.find((entry) => entry.agent === row.agent && entry.id === id)
  const named = account?.label || account?.email || (row.identity?.includes('@') ? row.identity : null)
  if (named) return named
  return id === DEFAULT_ACCOUNT ? '默认账号' : id
}

function Metric({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="usage-dashboard-metric">
      <span className="usage-dashboard-metric-label">{label}</span>
      <strong className="usage-dashboard-metric-value">{value}</strong>
      {note ? <span className="usage-dashboard-metric-note">{note}</span> : null}
    </div>
  )
}

// 扫描状态与错误在空数据和有数据时都要能看到，否则用户会误以为 core 完全没有日志。
function ScanNotes({ scan, unallocated }: { scan: UsageHistory['scan']; unallocated: number }) {
  return (
    <>
      {scan.running ? (
        <div className="note" role="status">
          正在扫描用量日志…
        </div>
      ) : null}
      {scan.errors.length > 0 ? (
        <div className="note real-error">部分日志未能扫描：{scan.errors.join(' · ')}</div>
      ) : null}
      <div className="note">
        {scan.updatedAt === null
          ? '尚未扫描用量日志。'
          : `扫描了 ${countText(scan.files)} 个文件 · ${clockText(scan.updatedAt)}`}
        {unallocated > 0 ? ` · 另有 ${countText(unallocated)} 次会话级用量未计入` : ''}
      </div>
    </>
  )
}

// 成本、每日用量与最近会话都来自 usage.history；没有 usage-analytics 能力的旧 core 不调用。
function CostReport({
  history,
  range,
  accounts
}: {
  history: UsageHistory
  range: Range
  accounts: readonly AgentAccount[]
}) {
  const totals = history.totals
  const tokens = totals.input + totals.output
  // 协议按请求记录成本，没有单独的“每轮成本”字段；这里仅在已计价时按请求取平均，并标明口径。
  const perRequest = totals.costUsd !== null && totals.requests > 0 ? totals.costUsd / totals.requests : null
  const daysWithCost = history.days.filter((day) => day.costUsd !== null)
  const accountRows = history.accounts.filter((row) => row.requests > 0)
  const missingAccount = accountRows.some((row) => row.account === null && row.identity === null)
  const recentSessions = history.sessions.slice(0, 8)

  if (totals.requests === 0) {
    return (
      <>
        <div className="note">最近 {range} 天没有用量记录。</div>
        <ScanNotes scan={history.scan} unallocated={history.unallocated.requests} />
      </>
    )
  }

  return (
    <>
      <div className="usage-dashboard-metrics">
        <Metric label="请求" value={countText(totals.requests)} />
        <Metric label="Token" value={compact(tokens)} />
        <Metric label="总成本" value={dollars(totals.costUsd)} />
        <Metric label="每轮成本" value={perRequest === null ? '—' : dollars(perRequest)} note="按请求平均" />
      </div>
      <div className="note">
        已计价 {countText(totals.priced)} / {countText(totals.requests)} 次请求
        {totals.costUsd === null
          ? '；当前 core 未提供成本金额'
          : `；已报告 ${dollars(totals.reportedUsd)} · 估算 ${dollars(totals.estimatedUsd)}`}
      </div>

      <h4 className="usage-dashboard-subheading">每日成本</h4>
      {daysWithCost.length === 0 ? (
        <div className="note">当前 core 没有提供每日成本金额。</div>
      ) : (
        <div className="usage-dashboard-table-wrap">
          <table className="usage-dashboard-table">
            <thead>
              <tr>
                <th scope="col">日期</th>
                <th scope="col">请求</th>
                <th scope="col">Token</th>
                <th scope="col">成本</th>
              </tr>
            </thead>
            <tbody>
              {daysWithCost.map((day) => (
                <tr key={day.day}>
                  <td>{dayText(day.day)}</td>
                  <td>{countText(day.requests)}</td>
                  <td>{compact(day.input + day.output)}</td>
                  <td>{dollars(day.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h4 className="usage-dashboard-subheading">按账号成本</h4>
      {accountRows.length === 0 ? (
        <div className="note">没有按账号汇总的用量。</div>
      ) : (
        <>
          <div className="usage-dashboard-table-wrap">
            <table className="usage-dashboard-table">
              <thead>
                <tr>
                  <th scope="col">Agent / 账号</th>
                  <th scope="col">请求</th>
                  <th scope="col">Token</th>
                  <th scope="col">成本</th>
                  <th scope="col">平均每轮（按请求）</th>
                </tr>
              </thead>
              <tbody>
                {accountRows.map((row, index) => {
                  const average = row.costUsd !== null && row.requests > 0 ? row.costUsd / row.requests : null
                  return (
                    <tr key={`${row.agent}/${row.account ?? ''}/${row.identity ?? ''}/${index}`}>
                      <td>
                        {agentDescriptor(row.agent).label} · {historyAccountText(row, accounts)}
                      </td>
                      <td>{countText(row.requests)}</td>
                      <td>{compact(row.input + row.output)}</td>
                      <td>{dollars(row.costUsd)}</td>
                      <td>{dollars(average)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {missingAccount ? (
            <div className="note">部分旧记录没有账号信息，已归入默认账号。</div>
          ) : null}
        </>
      )}

      <h4 className="usage-dashboard-subheading">最近会话</h4>
      {recentSessions.length === 0 ? (
        <div className="note">没有可显示的会话用量。</div>
      ) : (
        <div className="usage-dashboard-sessions">
          {recentSessions.map((row, index) => (
            <div className="usage-dashboard-session" key={`${row.agent}/${row.session ?? ''}/${row.at}/${index}`}>
              <span className="usage-dashboard-session-main" title={row.cwd ?? row.session ?? undefined}>
                <span className="usage-dashboard-session-name">{sessionName(row.cwd, row.session)}</span>
                <span className="usage-dashboard-session-meta">
                  {agentDescriptor(row.agent).label} · {clockText(row.at)} · {countText(row.requests)} 次请求 ·{' '}
                  {compact(row.input + row.output)} token
                </span>
              </span>
              <span className="usage-dashboard-session-cost">{dollars(row.costUsd)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="note">按会话汇总，显示最近 8 条；成本只统计 core 已计价或估算的请求。</div>

      <ScanNotes scan={history.scan} unallocated={history.unallocated.requests} />
    </>
  )
}

// 任务运行汇总来自 agents.stats：只显示已结束的 run，没有 run 时不渲染空表。
function TaskSummary({
  stats,
  loading,
  error
}: {
  stats: AgentStats[] | null
  loading: boolean
  error: string | null
}) {
  if (error) return <div className="note real-error">读取任务用量失败：{error}</div>
  if (stats === null) {
    return <div className="note">{loading ? '正在读取任务用量…' : '当前没有任务用量数据。'}</div>
  }
  const rows = stats.filter((row) => row.runs > 0)
  if (rows.length === 0) return <div className="note">还没有已结束的任务运行。</div>
  return (
    <div className="usage-dashboard-table-wrap">
      <table className="usage-dashboard-table">
        <thead>
          <tr>
            <th scope="col">Agent / 模型</th>
            <th scope="col">运行</th>
            <th scope="col">已验收 / 已判定</th>
            <th scope="col">中位 Token</th>
            <th scope="col">中位耗时</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.agent}/${row.model ?? ''}`}>
              <td>
                {agentDescriptor(row.agent).label} · {row.model ?? '未知模型'}
              </td>
              <td>{countText(row.runs)}</td>
              <td>
                {countText(row.accepted)} / {countText(row.decided)}
              </td>
              <td>{row.medianTokens === null ? '—' : compact(row.medianTokens)}</td>
              <td>{row.medianDurationMs === null ? '—' : durationText(row.medianDurationMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function UsageDashboard({ rpc }: { rpc: RpcConnection }) {
  const [usage, setUsage] = useState<AgentUsage[] | null>(null)
  const [usageError, setUsageError] = useState<string | null>(null)
  const [usageLoading, setUsageLoading] = useState(true)
  const [history, setHistory] = useState<UsageHistory | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [stats, setStats] = useState<AgentStats[] | null>(null)
  const [statsError, setStatsError] = useState<string | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [accounts, setAccounts] = useState<AgentAccount[]>([])
  const [range, setRange] = useState<Range>(7)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(Date.now)

  // 能力标记决定是否调用新增 RPC；旧 core 缺少对应能力时，UI 直接说明而不是反复请求。
  const historySupported = rpc.features.includes('usage-analytics')
  const statsSupported = rpc.features.includes('agent-stats')
  const accountsSupported = rpc.features.includes('agent-accounts')

  const loadUsage = useCallback(
    async (refresh: boolean): Promise<void> => {
      setUsageLoading(true)
      try {
        if (refresh) {
          // 旧 core 可能没有 usage.refresh；刷新失败时仍读取列表，面板仍能显示上次读数。
          await rpc.call('usage.refresh', { windowKinds: [...USAGE_WINDOW_KINDS] }).catch(() => undefined)
        }
        const list = await rpc.call('usage.list', { windowKinds: [...USAGE_WINDOW_KINDS] })
        setUsage(list)
        setUsageError(null)
      } catch (reason) {
        setUsageError(errorText(reason))
      } finally {
        setUsageLoading(false)
      }
    },
    [rpc]
  )

  const loadHistory = useCallback(async (): Promise<void> => {
    if (!rpc.features.includes('usage-analytics')) {
      setHistoryLoading(false)
      return
    }
    setHistoryLoading(true)
    try {
      const report = await rpc.call('usage.history', {
        range,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
      })
      setHistory(report)
      setHistoryError(null)
    } catch (reason) {
      setHistoryError(errorText(reason))
    } finally {
      setHistoryLoading(false)
    }
  }, [rpc, range])

  const loadStats = useCallback(async (): Promise<void> => {
    if (!rpc.features.includes('agent-stats')) {
      setStatsLoading(false)
      return
    }
    setStatsLoading(true)
    try {
      setStats(await rpc.call('agents.stats', {}))
      setStatsError(null)
    } catch (reason) {
      setStatsError(errorText(reason))
    } finally {
      setStatsLoading(false)
    }
  }, [rpc])

  useEffect(() => {
    void loadUsage(false)
    // core 轮询到新额度时会推送；按 Agent 和账号覆盖对应行，其余行保持不变。
    const off = rpc.on('usage.changed', ({ usage: next }) => {
      setUsageError(null)
      setUsage((current) => {
        if (current === null) return [next]
        const key = usageKey(next)
        const index = current.findIndex((entry) => usageKey(entry) === key)
        return index === -1 ? [...current, next] : current.map((entry, at) => (at === index ? next : entry))
      })
    })
    return off
  }, [rpc, loadUsage])

  useEffect(() => {
    void loadHistory()
    void loadStats()
    // 扫描到新的日志时 core 会通知；历史与任务汇总一起重读。
    const off = rpc.on('usage.analyticsChanged', () => {
      void loadHistory()
      void loadStats()
    })
    return off
  }, [rpc, loadHistory, loadStats])

  useEffect(() => {
    if (!accountsSupported) return
    let disposed = false
    void rpc
      .call('accounts.list', {})
      .then((next) => {
        if (!disposed) setAccounts(next.accounts)
      })
      .catch(() => {
        if (!disposed) setAccounts([])
      })
    return () => {
      disposed = true
    }
  }, [rpc, accountsSupported])

  // 重置倒计时每分钟更新一次，与旧壳状态栏的刷新节奏一致。
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const refresh = async (): Promise<void> => {
    if (refreshing) return
    setRefreshing(true)
    try {
      // 成本来自各 Agent 的本地日志：先让 core 扫描一次，再读历史，和旧统计页的刷新一致。
      if (historySupported) {
        await rpc.call('usage.scan', {}).catch(() => undefined)
      }
      await Promise.all([loadUsage(true), loadHistory(), loadStats()])
    } finally {
      setRefreshing(false)
    }
  }

  const quotaRows =
    usage === null
      ? []
      : [...usage].sort((a, b) => {
          const byAgent = AGENT_KINDS.indexOf(a.agent) - AGENT_KINDS.indexOf(b.agent)
          return byAgent !== 0 ? byAgent : usageAccount(a).localeCompare(usageAccount(b))
        })
  const missingAccount = usage !== null && usage.some((entry) => entry.account === undefined)

  return (
    <section className="settings-section usage-dashboard" aria-labelledby="usage-dashboard-title">
      <div className="settings-label">
        <span id="usage-dashboard-title">用量与成本</span>
        {historySupported ? (
          <select
            className="usage-dashboard-range"
            value={String(range)}
            aria-label="用量统计时间范围"
            disabled={refreshing}
            onChange={(event) => {
              const next = RANGES.find((entry) => String(entry) === event.target.value)
              if (next !== undefined) setRange(next)
            }}
          >
            {RANGES.map((entry) => (
              <option key={entry} value={String(entry)}>
                最近 {entry} 天
              </option>
            ))}
          </select>
        ) : null}
        <button type="button" className="tool-btn" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? '刷新中…' : '刷新'}
        </button>
      </div>

      <div className="usage-dashboard-block">
        <h3 className="usage-dashboard-heading">当前额度</h3>
        {usageError ? <div className="note real-error">读取额度失败：{usageError}</div> : null}
        {usageLoading && usage === null ? <div className="note">正在读取额度…</div> : null}
        {!usageLoading && usageError === null && usage !== null && usage.length === 0 ? (
          <div className="note">core 没有返回任何 Agent 的额度。可能是尚未登录，或当前 core 版本不支持用量读取。</div>
        ) : null}
        {missingAccount ? (
          <div className="note">当前 core 未提供账号字段，额度按默认账号显示。</div>
        ) : null}
        {quotaRows.length > 0 ? (
          <div className="usage-dashboard-quotas">
            {quotaRows.map((entry) => {
              const problem = usageProblem(entry)
              const stale = staleText(entry, now)
              return (
                <article className="usage-dashboard-quota" key={usageKey(entry)}>
                  <header className="usage-dashboard-quota-head">
                    <strong>{agentDescriptor(entry.agent).label}</strong>
                    <span className="usage-dashboard-account">{accountText(entry, accounts)}</span>
                    {entry.plan ? <span className="usage-dashboard-plan">{entry.plan}</span> : null}
                  </header>
                  {problem ? <div className="note real-error">{problem}</div> : null}
                  {entry.windows.length > 0 ? (
                    <div className="usage-dashboard-windows">
                      {entry.windows.map((window) => (
                        <div
                          className="usage-dashboard-window"
                          data-level={usageLevel(window.usedPercent)}
                          key={`${window.kind}/${window.model ?? ''}`}
                        >
                          <span className="usage-dashboard-window-label">{windowLabel(window)}</span>
                          <span className="usage-dashboard-meter" aria-hidden="true">
                            <span
                              style={{ width: `${Math.min(100, Math.max(0, window.usedPercent))}%` }}
                            />
                          </span>
                          <span className="usage-dashboard-window-value">
                            已用 {Math.round(window.usedPercent)}%
                          </span>
                          <span className="usage-dashboard-window-reset">{resetText(window, now)}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <footer className="usage-dashboard-meta">
                    <span>更新于 {clockText(entry.updatedAt)}</span>
                    {stale ? <span>{stale}</span> : null}
                  </footer>
                </article>
              )
            })}
          </div>
        ) : null}
      </div>

      <div className="usage-dashboard-block">
        <h3 className="usage-dashboard-heading">成本与用量</h3>
        {!historySupported ? (
          <div className="note">当前 core 不支持用量历史（缺少 usage-analytics 能力），无法显示成本、每日用量和最近会话。</div>
        ) : (
          <>
            {historyError ? <div className="note real-error">读取用量历史失败：{historyError}</div> : null}
            {historyLoading && history === null ? <div className="note">正在读取用量历史…</div> : null}
            {history !== null ? <CostReport history={history} range={range} accounts={accounts} /> : null}
          </>
        )}
      </div>

      <div className="usage-dashboard-block">
        <h3 className="usage-dashboard-heading">任务运行汇总</h3>
        {!statsSupported ? (
          <div className="note">当前 core 不支持任务用量统计（缺少 agent-stats 能力），无法显示任务运行汇总。</div>
        ) : (
          <TaskSummary stats={stats} loading={statsLoading} error={statsError} />
        )}
      </div>
    </section>
  )
}
