import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AGENT_KINDS,
  DEFAULT_ACCOUNT,
  activeAccount,
  agentDescriptor,
  isScheduleOpen,
  LANGUAGE_NAMES,
  providerEndpoint,
  providerWireFor,
  TRANSLATE_LANGUAGES,
  type AgentAccount,
  type AgentAccounts,
  type AgentCliStatus,
  type AgentKind,
  type ChatPermissionMode,
  type ChatSettings,
  type TitleNaming,
  type ComputerAuditEntry,
  type ComputerAwakeStatus,
  type ComputerCapabilities,
  type ComputerMonitor,
  type LocalSkillFolder,
  type McpServer,
  type ModelProvider,
  type RpcConnection,
  type ScheduledRun,
  type StorageTarget,
  type StorageUsage,
  type SkillActivation,
  type SkillRepo
} from '@antumi/protocol'
import { useCore, type CoreStatus } from '../core/core'
import { setTranslationPreference, useTranslationPreferences } from '../conversation/translation'
import { Icon } from '../ui/Icon'
import { BrandMark } from '../ui/BrandMark'
import { FieldSelect } from '../ui/FieldSelect'
import { UsageDashboard } from './UsageDashboard'
import { PluginsPanel } from './PluginsPanel'
import { SourcesPanel } from './SourcesPanel'
import { KeybindingsSettings } from './KeybindingsSettings'
import { PERMISSION_SELECT_OPTIONS, permissionModeFromValue } from './permission-mode'
import { useShell, type Palette, type Theme } from './store'
import {
  CARD_ACCOUNTS,
  CARD_AGENT_CLI,
  CARD_APPEARANCE_SCOPE,
  CARD_COMPACTION,
  CARD_COMPUTER,
  CARD_DATA_DIRECTORY,
  CARD_DIAGNOSTICS,
  CARD_ENVIRONMENT,
  CARD_LINK_PREVIEW,
  CARD_MCP,
  CARD_ONBOARDING,
  CARD_PERMISSION,
  CARD_PLUGINS,
  CARD_POWER,
  CARD_PROVIDERS,
  CARD_SCHEDULES,
  CARD_SHORTCUTS,
  CARD_SKILLS,
  CARD_SOURCES,
  CARD_THEME,
  CARD_TRANSLATION,
  CARD_UPDATE,
  CARD_USAGE,
  CATEGORIES,
  CATEGORY_BY_ID,
  SETTINGS_SEARCH_INDEX,
  buildDynamicSettingsSearchDocs,
  mergeSettingsSearchIndex,
  rankSettingsSearch,
  resolveSettingsSearchTarget,
  settingsAccountAnchor,
  settingsDynamicSearchNotice,
  settingsMcpAnchor,
  settingsProviderAnchor,
  settingsSearchSectionIds,
  type CardSpec,
  type CategoryId,
  type SettingsInstanceState,
  type SettingsSearchHit
} from './settings-search'
import { useSettingsDynamicLists } from './settings-dynamic'
import {
  buildExtensionsSearchDocs,
  settingsExtensionsSearchNotice,
  useExtensionsSearchLists
} from './settings-extensions-search'
import {
  OPEN_SETTINGS_EVENT,
  SETTINGS_TARGET_EVENT,
  consumePendingSettingsDeepLink,
  parseSettingsDeepLink,
  type SettingsDeepLink
} from './settings-deeplink'
import { requestOnboarding } from './onboarding-store'
import { confirmAction } from '../ui/confirm'
import { Markdown } from '../ui/Markdown'
import type { UpdateState } from '../../../shared/app-update'
import {
  RELEASES_PAGE,
  checkForUpdate,
  downloadUpdate,
  installUpdate,
  revealUpdate,
  setUpdateAutomatic,
  setUpdateMirror,
  setUpdatePrerelease,
  skipUpdate,
  downloadProgressText,
  updateErrorText,
  useUpdate
} from './update-state'
import {
  absolutePathProblem,
  activatedSkillNamesOf,
  commandProblem,
  mcpDraftFromServer,
  mcpDraftProblem,
  mcpNameProblem,
  mcpProbeLabel,
  mcpProbeTone,
  mcpProbeView,
  mcpSaveInput,
  mergeMcpServer,
  parseMcpSecretLines,
  settingsLocalSkillAnchor,
  settingsSkillAnchor,
  shortCommit,
  skillActivationAfterRepo,
  skillActivationAfterSkill,
  skillActivationSummary,
  skillClonePath,
  skillRepoEnabled,
  skillScopeLabel,
  skillSourceLabel,
  urlProblem,
  type McpDraft,
  type McpProbeView
} from './settings-extensions'
import packageJson from '../../../../package.json'
import './settings.css'
import './settings-redesign.css'
import './settings-extensions.css'
import { AutoGrowTextarea } from '../ui/AutoGrowTextarea'
import { CopyButton } from '../ui/CopyButton'

type BadgeTone = 'ok' | 'warn' | 'bad' | 'neutral' | 'accent'

type CardContent = {
  readonly id: string
  readonly content: ReactNode
}

// 同一个 id 可以在不同 Agent 下重复（每个 Agent 都有 default 账号），更新和删除必须同时比对 agent。
function sameAccount(a: Pick<AgentAccount, 'agent' | 'id'>, b: Pick<AgentAccount, 'agent' | 'id'>): boolean {
  return a.agent === b.agent && a.id === b.id
}

// 行内表单和忙碌状态也按 Agent + 账号区分，避免两个 default 账号共用同一份草稿。
function accountKeyOf(account: Pick<AgentAccount, 'agent' | 'id'>): string {
  return `${account.agent}/${account.id}`
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function storageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

// 行内写操作反馈：busy 表示请求进行中，ok/error 在操作结束后留在原位置直到下一次操作。
type WriteTone = 'busy' | 'ok' | 'error'
type WriteStatus = { readonly tone: WriteTone; readonly message: string }

function failStatus(reason: unknown, prefix: string): WriteStatus {
  return { tone: 'error', message: `${prefix}：${errorText(reason)}` }
}

function withWriteStatus(
  current: Record<string, WriteStatus>,
  key: string,
  status: WriteStatus | null
): Record<string, WriteStatus> {
  const next = { ...current }
  if (status) next[key] = status
  else delete next[key]
  return next
}

function InlineStatus({ status }: { status: WriteStatus | null | undefined }) {
  if (!status) return null
  return (
    <p className={`sr-status ${status.tone}`} role={status.tone === 'error' ? 'alert' : 'status'}>
      {status.message}
    </p>
  )
}

const SKELETON_WIDTHS = ['34%', '68%', '52%', '76%'] as const

// 首次加载的占位骨架：卡片标题和用途说明保持可见，内容区不再整块空白。
function CardSkeleton({ rows = 3, label = '正在加载…' }: { rows?: number; label?: string }) {
  return (
    <div className="sr-skeleton">
      <span className="sr-visually-hidden" role="status">
        {label}
      </span>
      {Array.from({ length: rows }, (_, index) => (
        <span className="sr-skeleton-row" key={index} aria-hidden="true">
          <span className="sr-skeleton-line" style={{ width: SKELETON_WIDTHS[index % SKELETON_WIDTHS.length] }} />
          <span className="sr-skeleton-pill" />
        </span>
      ))}
    </div>
  )
}

// 读取失败时把错误和重试放在同一处，避免用户只能重新打开整个设置页。
function LoadError({
  message,
  busy,
  onRetry
}: {
  message: string
  busy?: boolean
  onRetry: () => void
}) {
  return (
    <div className="sr-load-error">
      <span className="sr-error" role="alert">
        {message}
      </span>
      <button type="button" className="btn ghost small" disabled={busy} onClick={onRetry}>
        {busy ? '重试中…' : '重试'}
      </button>
    </div>
  )
}

// 危险操作统一用行内确认，说明影响和能否恢复，不再弹浏览器原生对话框。
// details 原样展示操作对象、路径与影响范围，方便用户在确认前核对。
function ConfirmBar({
  message,
  details,
  confirmLabel,
  busy,
  irreversible,
  onConfirm,
  onCancel
}: {
  message: string
  details?: string
  confirmLabel: string
  busy?: boolean
  /** 删除、移除等无法恢复的操作在标题区显示红色警示。 */
  irreversible?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="sr-confirm" role="group" aria-label="确认危险操作">
      {irreversible ? <span className="sr-confirm-eyebrow">此操作不可恢复</span> : null}
      <span className="sr-confirm-message">{message}</span>
      {details ? <span className="sr-confirm-details">{details}</span> : null}
      <button type="button" className="btn small danger" disabled={busy} onClick={onConfirm}>
        {busy ? '处理中…' : confirmLabel}
      </button>
      <button type="button" className="btn ghost small" disabled={busy} onClick={onCancel}>
        取消
      </button>
    </div>
  )
}

function accountPath(account: Pick<AgentAccount, 'agent' | 'id'>): string {
  // 账号目录在 core 数据目录下；渲染层拿不到该绝对路径，只给出可核对的相对位置。
  return `core 数据目录/agent-accounts/${account.agent}/${account.id}`
}

// MCP 服务器的连接目标与原样展示的密钥数量，确认删除前能分清删的是哪一个。
function mcpConnectionLabel(server: McpServer): string {
  if (server.transport.type === 'stdio') {
    const args = server.transport.args.length ? ` ${server.transport.args.join(' ')}` : ''
    return `${server.transport.command}${args}`
  }
  return server.transport.url
}

function mcpDetails(server: McpServer): string {
  const transport =
    server.transport.type === 'stdio'
      ? `stdio · ${mcpConnectionLabel(server)}`
      : `HTTP · ${mcpConnectionLabel(server)}`
  const secrets =
    server.transport.type === 'stdio'
      ? `环境变量 ${server.transport.envKeys.length} 项`
      : `请求头 ${server.transport.headerKeys.length} 项`
  return [
    `对象：${server.name}`,
    `连接：${transport}`,
    `凭据：${secrets}`,
    ...(server.transport.type === 'stdio' && server.transport.cwd ? [`工作目录：${server.transport.cwd}`] : []),
    '配置：core 数据目录/mcp-servers.json',
    `影响：${AGENT_KINDS.length} 个 Agent 都不再使用它`
  ].join('\n')
}

function skillTitle(repo: SkillRepo): string {
  return repo.plugin?.name ?? repo.url
}

function skillDetails(repo: SkillRepo, effect = ''): string {
  return [
    `对象：${skillTitle(repo)}`,
    `仓库：${repo.url}`,
    `版本：${shortCommit(repo.commit)}`,
    `克隆：core 数据目录/skills/repos/${repo.id}`,
    `影响：${repo.skills.length} 个技能${effect}`
  ].join('\n')
}

function permissionLabel(value: boolean | null): string {
  return value === true ? '已授权' : value === false ? '未授权' : '不需要'
}

const ACCOUNT_AGENTS = AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.accounts)
// 能使用第三方 Provider 的 Agent；其余 Agent 的 Provider 列表没有意义。
const PROVIDER_AGENTS = AGENT_KINDS.filter((agent) => agentDescriptor(agent).capabilities.modelProviders.length > 0)

const ANTUMI_PREFERENCES_KEY = 'antumi.preferences'
// 强制刷新会让 core 逐个探测本机 CLI；某些环境里探测可能长时间不返回，设置页不能一直停在加载态。
const STATUS_REFRESH_TIMEOUT_MS = 15_000

// 与旧壳共用同一份偏好：只记每个 Agent 的默认 Provider，不记任何会话的模型状态。
function readDefaultProviders(): Partial<Record<AgentKind, string | null>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ANTUMI_PREFERENCES_KEY) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const stored = Reflect.get(parsed, 'defaultProviders')
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
    const result: Partial<Record<AgentKind, string | null>> = {}
    for (const agent of AGENT_KINDS) {
      const value = Reflect.get(stored, agent)
      if (typeof value === 'string' || value === null) result[agent] = value
    }
    return result
  } catch {
    return {}
  }
}

// 合并写入，保留其他窗口和旧壳维护的偏好键；返回是否写成功，设置页据此给出反馈。
function writeDefaultProvider(agent: AgentKind, providerId: string | null): boolean {
  try {
    let parsed: unknown = {}
    try {
      parsed = JSON.parse(localStorage.getItem(ANTUMI_PREFERENCES_KEY) ?? '{}')
    } catch {
      parsed = {}
    }
    const root = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {}
    const stored = Reflect.get(root, 'defaultProviders')
    const defaults = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored : {}
    Reflect.set(root, 'defaultProviders', Object.assign({}, defaults, { [agent]: providerId }))
    localStorage.setItem(ANTUMI_PREFERENCES_KEY, JSON.stringify(root))
    return true
  } catch {
    // 存储被禁用时只丢这次默认选择，不影响会话本身。
    return false
  }
}

const availabilityLabel: Record<string, string> = {
  current: '已安装',
  available: '可安装',
  managed: '由工作台管理',
  unknown: '未知',
  missing: '未安装'
}

function availabilityTone(availability: AgentCliStatus['availability']): BadgeTone {
  if (availability === 'missing') return 'bad'
  if (availability === 'unknown') return 'warn'
  return 'ok'
}

const scheduleStatusLabel: Record<string, string> = {
  waiting: '等待中',
  starting: '启动中',
  started: '已开始',
  failed: '失败',
  cancelled: '已取消'
}

function scheduleTone(status: ScheduledRun['status']): BadgeTone {
  if (status === 'started') return 'ok'
  if (status === 'starting') return 'warn'
  if (status === 'failed') return 'bad'
  return 'neutral'
}

// datetime-local 需要本地时间的 YYYY-MM-DDTHH:mm；空值表示“尽快（等额度允许）”。
function dateTimeValue(ms: number | null): string {
  if (ms === null) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function scheduleTimeLabel(ms: number | null): string {
  if (ms === null) return '尽快（等额度允许）'
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

// 对话定时可编辑消息文本；任务定时只改时间。
function scheduleTextOf(run: ScheduledRun): string {
  return run.target.kind === 'conversation' ? run.target.text : ''
}

// resume 由 core 跟着额度自动排期，任务自动运行由依赖触发，都不应手动改时间。
function canEditScheduleTime(run: ScheduledRun): boolean {
  if (run.target.kind === 'resume') return false
  if (run.target.kind === 'task' && run.target.afterDependencies) return false
  return true
}

const INSTANCE_STATE_LABEL: Record<SettingsInstanceState, string> = {
  ready: '可用',
  disabled: '已停用',
  error: '异常',
  unavailable: '不可用'
}


function matchesText(terms: readonly string[], needle: string): boolean {
  if (!needle) return true
  return terms.some((term) => term.toLowerCase().includes(needle))
}

function cardMatches(card: CardSpec, needle: string): boolean {
  return matchesText([card.title, card.description, ...card.keywords], needle)
}

function Badge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return <span className={`sr-badge ${tone}`}>{children}</span>
}

function Switch({
  checked,
  disabled,
  label,
  onChange
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      className={`sr-switch${checked ? ' on' : ''}`}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="sr-switch-knob" aria-hidden="true" />
    </button>
  )
}

function SettingRow({
  id,
  label,
  description,
  control
}: {
  /** 搜索深链锚点；与 settings-search.ts 的 SETTINGS_ROW_SPECS 一一对应。 */
  id?: string
  label: string
  description?: string
  control?: ReactNode
}) {
  return (
    <div className="sr-row" id={id ? `settings-row-${id}` : undefined}>
      <div className="sr-row-text">
        <span className="sr-row-label">{label}</span>
        {description ? <p className="sr-row-desc">{description}</p> : null}
      </div>
      {control ? <div className="sr-row-control">{control}</div> : null}
    </div>
  )
}

function SettingsCard({ meta, actions, children }: { meta: CardSpec; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="sr-card" id={`settings-${meta.id}`}>
      <header className="sr-card-head">
        <div>
          <h3>{meta.title}</h3>
          {/* 卡片标题下固定给出一句实际用途，搜索命中的也是这句描述。 */}
          <p className="sr-card-purpose">{meta.description}</p>
        </div>
        {actions ? <div className="sr-card-actions">{actions}</div> : null}
      </header>
      <div className="sr-card-body">{children}</div>
    </section>
  )
}

function CategoryCards({
  categoryId,
  query,
  cards,
  actionsById
}: {
  categoryId: CategoryId
  query: string
  cards: readonly CardContent[]
  actionsById?: Readonly<Record<string, ReactNode>>
}) {
  const category = CATEGORY_BY_ID[categoryId]
  const matching = category.cards.filter((card) => cardMatches(card, query))
  // 只搜到分类名时仍展示整组设置，避免“搜得到分类、点进去却空白”。
  const visible =
    matching.length > 0
      ? matching
      : matchesText([category.label, category.description, ...category.keywords], query)
        ? category.cards
        : []
  if (visible.length === 0) return <p className="sr-empty">没有匹配的设置项。</p>
  const byId = new Map<string, ReactNode>()
  for (const card of cards) byId.set(card.id, card.content)
  return (
    <div className="sr-cards">
      {visible.map((card) => (
        <SettingsCard key={card.id} meta={card} actions={actionsById?.[card.id]}>
          {byId.get(card.id)}
        </SettingsCard>
      ))}
    </div>
  )
}

function HighlightedTitle({ hit }: { hit: SettingsSearchHit }) {
  const range = hit.titleRange
  if (!range) return <>{hit.doc.title}</>
  return (
    <>
      {hit.doc.title.slice(0, range.start)}
      <mark>{hit.doc.title.slice(range.start, range.end)}</mark>
      {hit.doc.title.slice(range.end)}
    </>
  )
}

// 搜索结果优先展示命中的具体行；分类与卡片只作为面包屑，点选后跳到真实控件并高亮。
function SettingsSearchResults({
  hits,
  onPick
}: {
  hits: readonly SettingsSearchHit[]
  onPick: (hit: SettingsSearchHit) => void
}) {
  return (
    <div className="sr-search-results">
      {hits.map((hit) => (
        <button
          type="button"
          className="sr-search-result"
          key={hit.doc.id}
          onClick={() => onPick(hit)}
        >
          <span className="sr-search-result-main">
            <span className="sr-search-result-title">
              <HighlightedTitle hit={hit} />
            </span>
            {hit.doc.instance && (hit.doc.instance.active || hit.doc.instance.state !== 'ready') ? (
              <span className={`sr-search-result-state ${hit.doc.instance.state}`}>
                {hit.doc.instance.active ? '当前账号' : INSTANCE_STATE_LABEL[hit.doc.instance.state]}
              </span>
            ) : null}
            <span className="sr-search-result-breadcrumb">
              {hit.doc.sectionLabel}
              {hit.doc.cardTitle ? ` · ${hit.doc.cardTitle}` : ''}
            </span>
          </span>
          <span className="sr-search-result-desc">{hit.doc.description}</span>
        </button>
      ))}
    </div>
  )
}

type JumpTarget = { readonly anchor: string; readonly nonce: number }

// 设置页左侧导航按用途分组，顺序固定，便于肌肉记忆。
const NAV_GROUPS: readonly { readonly label: string; readonly ids: readonly CategoryId[] }[] = [
  { label: '界面', ids: ['appearance', 'shortcuts'] },
  { label: '智能体', ids: ['agent', 'extensions'] },
  { label: '自动化', ids: ['sources', 'automation', 'usage'] },
  { label: '系统', ids: ['general', 'diagnostics'] }
]

export function SettingsRedesign({ rpc, onClose }: { rpc: RpcConnection; onClose: () => void }) {
  const [activeId, setActiveId] = useState<CategoryId>('general')
  const [query, setQuery] = useState('')
  const [jump, setJump] = useState<JumpTarget | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchKey = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘F' : 'Ctrl F'
  // 动态实例在设置壳顶层读取，搜索不依赖当前打开的分类；加载失败也只影响动态条目。
  const dynamicLists = useSettingsDynamicLists(rpc)
  // 技能与插件同样由 core 拥有，和扩展卡片使用同一组 RPC / 事件。
  const extensionLists = useExtensionsSearchLists(rpc)
  const searchIndex = useMemo(
    () =>
      mergeSettingsSearchIndex(SETTINGS_SEARCH_INDEX, [
        ...buildDynamicSettingsSearchDocs(dynamicLists),
        ...buildExtensionsSearchDocs(extensionLists)
      ]),
    [dynamicLists, extensionLists]
  )
  const needle = query.trim()
  const active = CATEGORY_BY_ID[activeId]
  const hits = rankSettingsSearch(needle, searchIndex)
  const dynamicNotice = needle
    ? [settingsDynamicSearchNotice(dynamicLists), settingsExtensionsSearchNotice(extensionLists)]
        .filter(Boolean)
        .join(' ')
    : null
  const matchedSections = settingsSearchSectionIds(hits)
  const visibleCategories = needle
    ? CATEGORIES.filter((category) => matchedSections.includes(category.id))
    : CATEGORIES

  const jumpTo = useCallback((target: SettingsDeepLink) => {
    setActiveId(target.section)
    setQuery('')
    if (target.anchor) setJump({ anchor: target.anchor, nonce: Date.now() })
  }, [])

  const jumpToHit = useCallback(
    (hit: SettingsSearchHit) => {
      const target = resolveSettingsSearchTarget(hit.doc)
      jumpTo({ section: target.sectionId, anchor: target.anchorId })
    },
    [jumpTo]
  )

  // 设置既可能由其他入口带目标打开（消费一次性存储），也可能已经打开时收到跳转事件。
  useEffect(() => {
    const pending = consumePendingSettingsDeepLink()
    if (pending) jumpTo(pending)
    const onTarget = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : null
      const target = parseSettingsDeepLink(detail)
      // 事件已经立即处理，清掉存储，避免下次打开设置又跳回旧位置。
      consumePendingSettingsDeepLink()
      if (target) jumpTo(target)
    }
    window.addEventListener(SETTINGS_TARGET_EVENT, onTarget)
    window.addEventListener(OPEN_SETTINGS_EVENT, onTarget)
    return () => {
      window.removeEventListener(SETTINGS_TARGET_EVENT, onTarget)
      window.removeEventListener(OPEN_SETTINGS_EVENT, onTarget)
    }
  }, [jumpTo])

  // 滚动、聚焦并短暂高亮目标；卡片与单行共用同一套锚点。
  // 动态实例与异步加载的卡片需要等 core 返回数据后才渲染出锚点，所以短时间内重试，
  // 避免搜索结果点进去停在空白/未加载的卡片上。
  useEffect(() => {
    if (!jump) return
    let cancelled = false
    let retryTimer = 0
    let highlightTimer = 0
    let target: HTMLElement | null = null
    let removedTabIndex = false
    const deadline = Date.now() + 5000
    const clearHighlight = () => {
      if (!target) return
      target.classList.remove('sr-jump-hit')
      if (removedTabIndex) target.removeAttribute('tabindex')
      target = null
      removedTabIndex = false
    }
    const focusWhenRendered = () => {
      if (cancelled) return
      const node = document.getElementById(jump.anchor)
      if (!(node instanceof HTMLElement)) {
        if (Date.now() < deadline) retryTimer = window.setTimeout(focusWhenRendered, 80)
        return
      }
      target = node
      const hadTabIndex = node.hasAttribute('tabindex')
      if (!hadTabIndex) {
        node.tabIndex = -1
        removedTabIndex = true
      }
      node.classList.add('sr-jump-hit')
      node.scrollIntoView({ block: 'center' })
      node.focus({ preventScroll: true })
      highlightTimer = window.setTimeout(clearHighlight, 1800)
    }
    const frame = requestAnimationFrame(focusWhenRendered)
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      window.clearTimeout(retryTimer)
      window.clearTimeout(highlightTimer)
      // 连续跳转时上一处的高亮也要撤掉，不能等它自己超时。
      clearHighlight()
    }
  }, [jump])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 菜单等浮层已经处理过 Escape（defaultPrevented）时，不要顺带关掉设置页。
      if (event.defaultPrevented) return
      if (query.trim()) {
        event.preventDefault()
        setQuery('')
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, query])

  useEffect(() => {
    const onFind = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      searchInput.current?.focus()
      searchInput.current?.select()
    }
    window.addEventListener('keydown', onFind)
    return () => window.removeEventListener('keydown', onFind)
  }, [])

  const reopenOnboarding = () => {
    requestOnboarding()
    // 引导对话框由 App 挂载；先关掉设置，避免两层遮罩叠在一起。
    onClose()
  }

  return (
    <div className="settings-redesign-overlay" role="dialog" aria-modal="true" aria-label="设置" onClick={onClose}>
      <div className="settings-redesign" onClick={(event) => event.stopPropagation()}>
        <aside className="sr-rail" aria-label="设置分类">
          <div className="sr-rail-head">
            <div className="sr-brand">
              <span className="sr-brand-mark" aria-hidden="true">
                <BrandMark size={24} />
              </span>
              <div className="sr-brand-text">
                <strong>设置</strong>
                <span>Assay</span>
              </div>
            </div>
            <div className="sr-search">
              <Icon name="search" size={13} />
              <input
                ref={searchInput}
                type="search"
                value={query}
                placeholder="搜索设置项…"
                aria-label="搜索设置项"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation()
                    if (query.trim()) setQuery('')
                    else onClose()
                    return
                  }
                  if (event.key === 'Enter' && hits[0]) {
                    event.preventDefault()
                    jumpToHit(hits[0])
                  }
                }}
              />
              {needle ? (
                <button
                  type="button"
                  className="sr-search-clear"
                  aria-label="清除搜索"
                  onClick={() => setQuery('')}
                >
                  清除
                </button>
              ) : (
                <kbd className="sr-search-key" aria-hidden="true">{searchKey}</kbd>
              )}
            </div>
          </div>

          <nav className="sr-nav-list">
            {NAV_GROUPS.map((group) => {
              const items = visibleCategories.filter((category) => group.ids.includes(category.id))
              if (!items.length) return null
              return (
                <div className="sr-nav-group" key={group.label}>
                  <div className="sr-nav-group-label">{group.label}</div>
                  {items.map((category) => (
                    <button
                      key={category.id}
                      type="button"
                      className="sr-nav-item"
                      aria-current={category.id === activeId ? 'page' : undefined}
                      onClick={() => {
                        setActiveId(category.id)
                        if (needle) setQuery('')
                      }}
                    >
                      <Icon name={category.icon} size={15} />
                      <span>{category.label}</span>
                    </button>
                  ))}
                </div>
              )
            })}
          </nav>
          <div className="sr-nav-foot">
            <span>Assay</span>
            <span>v{packageJson.version}</span>
          </div>
        </aside>

        {/* 关闭按钮挂在弹窗本身，不随右侧内容滚动；右上角始终可点。 */}
        <button type="button" className="icon-btn sr-close" aria-label="关闭设置" title="关闭（Esc）" onClick={onClose}>
          ×
        </button>

        <main className="sr-content">
          <label className="sr-cat-select">
            <span>分类</span>
            <select
              value={activeId}
              aria-label="设置分类"
              onChange={(event) => {
                const chosen = CATEGORIES.find((category) => category.id === event.target.value)
                if (chosen) {
                  setActiveId(chosen.id)
                  if (needle) setQuery('')
                }
              }}
            >
              {CATEGORIES.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.label}
                </option>
              ))}
            </select>
          </label>

          <header className="sr-content-head" id={`settings-section-${activeId}`}>
            <span className="sr-content-icon" aria-hidden="true">
              <Icon name={needle ? 'search' : active.icon} size={20} />
            </span>
            <div className="sr-content-head-text">
              {needle ? (
                <>
                  <h2>搜索结果</h2>
                  <p>
                    {hits.length
                      ? `找到 ${hits.length} 个设置项；选择一项会跳到具体位置并高亮。`
                      : `没有找到与「${needle}」匹配的设置。`}
                  </p>
                </>
              ) : (
                <>
                  <h2>{active.label}</h2>
                  <p>{active.description}</p>
                </>
              )}
            </div>
          </header>

            {needle ? (
              <>
                {/* 动态实例加载/失败只给非阻塞提示，静态设置搜索结果仍然照常显示。 */}
                {dynamicNotice ? (
                  <p className="sr-search-dynamic-note" role="status">
                    {dynamicNotice}
                  </p>
                ) : null}
                {hits.length ? (
                  <SettingsSearchResults hits={hits} onPick={jumpToHit} />
                ) : (
                  <div className="sr-empty-search" role="status">
                    <Icon name="search" size={26} />
                    <p>没有找到与「{needle}」匹配的设置</p>
                    <div className="sr-empty-actions">
                      <button type="button" className="btn small" onClick={() => setQuery('')}>
                        清除搜索
                      </button>
                      <button
                        type="button"
                        className="btn ghost small"
                        onClick={() => {
                          setQuery('')
                          setActiveId('general')
                        }}
                      >
                        回到通用
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <CategoryContent
                id={activeId}
                rpc={rpc}
                query=""
                onReopenOnboarding={reopenOnboarding}
              />
            )}
        </main>
      </div>
    </div>
  )
}

function CategoryContent({
  id,
  rpc,
  query,
  onReopenOnboarding
}: {
  id: CategoryId
  rpc: RpcConnection
  query: string
  onReopenOnboarding: () => void
}) {
  switch (id) {
    case 'general':
      return <GeneralCategory rpc={rpc} query={query} onReopenOnboarding={onReopenOnboarding} />
    case 'shortcuts':
      return <ShortcutsCategory query={query} />
    case 'appearance':
      return <AppearanceCategory query={query} />
    case 'agent':
      return <AgentCategory rpc={rpc} query={query} />
    case 'extensions':
      return <ExtensionsCategory rpc={rpc} query={query} />
    case 'sources':
      return <SourcesCategory rpc={rpc} query={query} />
    case 'automation':
      return <AutomationCategory rpc={rpc} query={query} />
    case 'usage':
      return <UsageCategory rpc={rpc} query={query} />
    case 'diagnostics':
      return <DiagnosticsCategory rpc={rpc} query={query} />
  }
}

const AUDIT_METHOD_LABELS: Record<string, string> = {
  action: '操作',
  launch: '启动',
  snapshot: '快照',
  windows: '列窗口',
  apps: '列应用',
  settings: '设置'
}

const AUDIT_OUTCOME_LABELS = { ok: '成功', refused: '已拒绝', error: '失败' } as const

// 审计行只显示应用、动作类别和结果；输入的文本、按键和截图从不在这里出现。
// 跨天记录较多，时间前带本地日期，避免只看到时分而分不清是哪天。
function auditEntryLabel(entry: ComputerAuditEntry): string {
  const at = new Date(entry.at)
  const invalid = Number.isNaN(at.getTime())
  const pad = (value: number) => String(value).padStart(2, '0')
  const date = invalid ? '' : `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} `
  const clock = invalid
    ? entry.at
    : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const target = [entry.app, entry.action].filter((value): value is string => Boolean(value)).join(' · ')
  const code = entry.code ? `（${entry.code}）` : ''
  return `${date}${clock} ${AUDIT_METHOD_LABELS[entry.method] ?? entry.method}${target ? ` ${target}` : ''}：${AUDIT_OUTCOME_LABELS[entry.outcome]}${code}`
}

function monitorScaleLabel(monitor: ComputerMonitor): string {
  const scale = monitor.scale ?? (monitor.dpi ? monitor.dpi / 96 : null)
  return scale ? `${Math.round(scale * 100)}%` : '缩放未知'
}

// 应用更新状态的完整说明：检查、下载、已下载、安装和失败分别说清下一步。
function updateStatusText(state: UpdateState): string {
  if (state.status === 'checking') return '正在检查更新…'
  if (state.status === 'downloading') return downloadProgressText(state)
  if (state.status === 'installing') return '正在安装更新…'
  if (state.status === 'error' && !state.latest) return `检查更新失败：${updateErrorText(state.error ?? '')}`
  if (state.status === 'error') return `更新失败：${updateErrorText(state.error ?? '')}`
  if (state.status === 'none') return '已是最新版本'
  if (state.status === 'ready') return `新版本 v${state.latest?.version ?? ''} 已下载`
  if (state.status === 'available') return `发现新版本 v${state.latest?.version ?? ''}`
  return '尚未检查'
}

// 设置 → 通用 → 软件更新：手动检查、后台下载状态、安装/跳过、自动更新与测试版选项。
function UpdateCard() {
  const state = useUpdate((s) => s.state)
  const loaded = useUpdate((s) => s.loaded)
  const conversations = useCore((s) => s.conversations)
  const tasks = useCore((s) => s.tasks)
  const [automaticSaving, setAutomaticSaving] = useState(false)
  const [automaticError, setAutomaticError] = useState<string | null>(null)
  const savedMirror = useUpdate((s) => s.state?.mirror ?? '')
  const [mirrorText, setMirrorText] = useState('')
  const [mirrorSaving, setMirrorSaving] = useState(false)
  const [mirrorError, setMirrorError] = useState<string | null>(null)
  useEffect(() => {
    setMirrorText(savedMirror)
  }, [savedMirror])
  const bridge = window.antumi

  const changeAutomatic = async (next: boolean) => {
    setAutomaticSaving(true)
    setAutomaticError(null)
    try {
      await setUpdateAutomatic(next)
    } catch (reason) {
      setAutomaticError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setAutomaticSaving(false)
    }
  }

  const saveMirror = async () => {
    setMirrorSaving(true)
    setMirrorError(null)
    try {
      await setUpdateMirror(mirrorText.trim())
    } catch (reason) {
      setMirrorError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setMirrorSaving(false)
    }
  }

  if (!bridge?.updateState) {
    return (
      <div className="sr-inset">
        <span>当前环境不检查应用更新，可到 GitHub Releases 查看最新版本。</span>
        <div>
          <a className="btn small" href={RELEASES_PAGE} target="_blank" rel="noreferrer">
            打开发布页
          </a>
        </div>
      </div>
    )
  }
  if (!state && !loaded) return <CardSkeleton rows={2} label="正在读取更新状态…" />
  if (!state) {
    return (
      <div className="sr-inset">
        <span>当前环境不检查应用更新（开发模式或未启用更新器），可到 GitHub Releases 查看最新版本。</span>
        <div>
          <a className="btn small" href={RELEASES_PAGE} target="_blank" rel="noreferrer">
            打开发布页
          </a>
        </div>
      </div>
    )
  }

  const latest = state.latest
  const skipped = latest !== null && latest.version === state.skipped
  const statusText = state.status !== 'error' && skipped && latest ? `已跳过版本 v${latest.version}` : updateStatusText(state)
  const busy = state.status === 'checking' || state.status === 'downloading' || state.status === 'installing'
  const checked = state.checkedAt === null ? null : new Date(state.checkedAt).toLocaleString('zh-CN', { hour12: false })
  // 阻塞项来自主进程的会话 id；能在当前会话/任务列表里找到时显示标题，找不到再退回 id。
  const blockerRows = state.blockers.map(({ sessionId, agent }) => {
    const conversation =
      conversations.find((each) => each.sessionId === sessionId) ??
      conversations.find((each) => each.id === sessionId)
    const task = conversation?.taskId ? tasks.find((each) => each.id === conversation.taskId) : undefined
    const label = task?.title ?? conversation?.title ?? `${agent ? agentDescriptor(agent).label : '未知会话'} · ${sessionId}`
    return { sessionId, label }
  })

  const stopAndInstall = async () => {
    const confirmed = await confirmAction({
      title: '停止正在运行的会话并安装更新？',
      description: '正在运行的工作会被中断，尚未保存的改动可能丢失；已保存的任务和会话历史会保留。',
      details: blockerRows.map((row) => `• ${row.label}`).join('\n'),
      confirmLabel: '停止并安装',
      danger: true
    })
    if (confirmed) installUpdate(blockerRows.map((row) => row.sessionId))
  }

  return (
    <>
      <SettingRow
        id="update-check"
        label="检查更新"
        description={`${statusText}${checked ? ` · 上次检查：${checked}` : ''}`}
        control={
          <button
            type="button"
            className="btn small"
            disabled={busy}
            aria-busy={state.status === 'checking'}
            onClick={checkForUpdate}
          >
            {state.status === 'checking' ? '检查中…' : '检查更新'}
          </button>
        }
      />
      {state.status === 'error' ? (
        <p className="sr-error" role="alert">
          {statusText}
        </p>
      ) : null}
      {blockerRows.length > 0 ? (
        <>
          <ul className="sr-update-blockers">
            {blockerRows.map((row) => (
              <li key={row.sessionId}>{row.label}</li>
            ))}
          </ul>
          {bridge.platform === 'win32' && state.error === 'agents-running' ? (
            <div>
              <button type="button" className="btn small danger" onClick={() => void stopAndInstall()}>
                停止这些会话并安装
              </button>
            </div>
          ) : null}
        </>
      ) : null}
      {latest && !skipped ? (
        <div className="sr-update-panel">
          <div className="sr-update-head">
            <strong>新版本 v{latest.version}</strong>
            <span className="sr-meta">当前 v{state.current}</span>
          </div>
          {latest.notes ? (
            <div className="sr-update-notes">
              <Markdown text={latest.notes} fold={false} />
            </div>
          ) : (
            <p className="sr-note">这个版本没有附更新说明。</p>
          )}
          {state.status === 'downloading' ? (
            <div className="sr-update-progress" role="status">
              <span>{downloadProgressText(state)}</span>
              <progress
                max={100}
                value={state.progress !== null ? Math.round(state.progress * 100) : undefined}
                aria-label="下载进度"
              />
            </div>
          ) : null}
          {state.status === 'installing' ? (
            <p className="sr-note" role="status">
              正在安装更新，应用将自动重启…
            </p>
          ) : null}
          {state.downloadedPath ? (
            <div className="sr-update-file">
              <span>下载路径</span>
              <button
                type="button"
                className="sr-update-path"
                title="在资源管理器中显示"
                onClick={revealUpdate}
              >
                {state.downloadedPath}
              </button>
            </div>
          ) : null}
          {state.status === 'ready' && state.canInstall && state.automatic ? (
            <p className="sr-note" role="status">
              已下载完成，下次启动时会自动安装；也可以现在安装并重启。
            </p>
          ) : null}
          {!state.canInstall ? (
            <p className="sr-note">
              {bridge.platform === 'darwin'
                ? '当前 App 所在位置不支持自动替换，可下载安装包后手动安装。'
                : '当前安装方式不支持自动安装，可下载安装包后手动运行。'}
            </p>
          ) : null}
          <div className="sr-update-actions">
            {state.status === 'installing' ? (
              <button type="button" className="btn primary small" disabled>
                正在安装…
              </button>
            ) : state.status === 'ready' ? (
              state.canInstall ? (
                <button type="button" className="btn primary small" onClick={() => installUpdate()}>
                  安装并重启
                </button>
              ) : null
            ) : state.status === 'error' && state.downloadedPath && state.canInstall ? (
              <button type="button" className="btn primary small" onClick={() => installUpdate()}>
                重试安装
              </button>
            ) : latest.download ? (
              <button
                type="button"
                className="btn primary small"
                disabled={busy}
                onClick={downloadUpdate}
              >
                {state.status === 'error'
                  ? '重试下载'
                  : state.status === 'downloading'
                    ? '下载中…'
                    : state.status === 'checking'
                      ? '检查中…'
                      : '下载更新'}
              </button>
            ) : null}
            <a className="btn small" href={latest.page} target="_blank" rel="noreferrer">
              发布页
            </a>
            <button type="button" className="btn ghost small" onClick={() => skipUpdate(latest.version)}>
              跳过此版本
            </button>
          </div>
          {state.canInstall ? (
            <p className="sr-note">
              {bridge.platform === 'darwin'
                ? '安装后应用会自动重启，后台 Agent 与终端继续运行。'
                : bridge.platform === 'win32'
                  ? '安装前会先停止后台核心与运行中的会话，装完自动重启。'
                  : '安装后应用会重启进入新版本。'}
            </p>
          ) : null}
        </div>
      ) : null}
      {latest && skipped ? (
        <div className="sr-inset">
          <span>已跳过版本 v{latest.version}。</span>
          <div>
            <button type="button" className="btn small" onClick={() => skipUpdate(null)}>
              取消跳过
            </button>
          </div>
        </div>
      ) : null}
      <SettingRow
        id="update-automatic"
        label="后台自动更新"
        description="启动 10 秒后及每 6 小时检查一次；自动在后台下载并校验，不打断当前工作，下次启动时安装。"
        control={
          <Switch
            checked={state.automatic}
            disabled={automaticSaving || state.status === 'installing' || !bridge.setUpdateAutomatic}
            label="后台自动更新"
            onChange={(next) => void changeAutomatic(next)}
          />
        }
      />
      {automaticError ? (
        <p className="sr-error" role="alert">
          保存自动更新设置失败：{automaticError}
        </p>
      ) : null}
      <SettingRow
        id="update-prerelease"
        label="接收测试版"
        description="同时接收带 -beta 等后缀的预发布版本。"
        control={
          <Switch
            checked={state.prerelease}
            disabled={!bridge.setUpdatePrerelease}
            label="接收测试版"
            onChange={setUpdatePrerelease}
          />
        }
      />
      <SettingRow
        id="update-mirror"
        label="自定义镜像"
        description="前缀代理（如 https://gh-proxy.com/）或带 {url} 的模板，多个用逗号分隔；留空只用内置镜像。下载前会并发测速，选最快的线路。"
        control={
          <span className="sr-update-mirror">
            <input
              className="real-input"
              value={mirrorText}
              placeholder="https://gh-proxy.com/"
              aria-label="自定义镜像地址"
              onChange={(event) => setMirrorText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void saveMirror()
                }
              }}
            />
            <button
              type="button"
              className="btn small"
              disabled={mirrorSaving || mirrorText.trim() === state.mirror || !bridge.setUpdateMirror}
              onClick={() => void saveMirror()}
            >
              {mirrorSaving ? '保存中…' : '保存'}
            </button>
          </span>
        }
      />
      {mirrorError ? (
        <p className="sr-error" role="alert">
          保存镜像失败：{mirrorError}
        </p>
      ) : null}
      <div className="sr-inset">
        <span>当前版本：v{state.current}</span>
        <span>更新来源：GitHub Releases（SU200287/Assay）；自定义与内置镜像并发测速择优，全部不可用时回退 GitHub 直连，安装包仍按 SHA-256 校验。</span>
      </div>
    </>
  )
}

function GeneralCategory({
  rpc,
  query,
  onReopenOnboarding
}: {
  rpc: RpcConnection
  query: string
  onReopenOnboarding: () => void
}) {
  const notify = useShell((state) => state.notify)
  const [settings, setSettings] = useState<ChatSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [computer, setComputer] = useState<ComputerCapabilities | null>(null)
  const [computerLoading, setComputerLoading] = useState(false)
  const [computerError, setComputerError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [computerStatus, setComputerStatus] = useState<WriteStatus | null>(null)
  const [confirmComputer, setConfirmComputer] = useState(false)
  const [monitorScope, setMonitorScope] = useState<string[] | null>(null)
  const [scopeStatus, setScopeStatus] = useState<WriteStatus | null>(null)
  const [audit, setAudit] = useState<ComputerAuditEntry[] | null>(null)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState<string | null>(null)
  const [awake, setAwake] = useState<ComputerAwakeStatus | null>(null)
  const [awakeBusy, setAwakeBusy] = useState(false)
  const [awakeStatus, setAwakeStatus] = useState<WriteStatus | null>(null)
  const [linkPreviewBusy, setLinkPreviewBusy] = useState(false)
  const [linkPreviewStatus, setLinkPreviewStatus] = useState<WriteStatus | null>(null)
  const keepAwakeSupported = rpc.features.includes('keep-awake')
  const keepScreenSupported = rpc.features.includes('keep-screen-on')
  const linkPreviewsSupported = rpc.features.includes('link-previews')

  const loadComputer = useCallback(async () => {
    setComputerLoading(true)
    setComputerError(null)
    try {
      setComputer(await rpc.call('computer.capabilities', {}))
      // 范围是独立文件；宿主不支持时不影响能力与权限展示。
      try {
        setMonitorScope((await rpc.call('computer.monitorScope', {})).monitors)
      } catch {
        setMonitorScope(null)
      }
    } catch (reason) {
      setComputer(null)
      setComputerError(errorText(reason))
    } finally {
      setComputerLoading(false)
    }
  }, [rpc])

  const loadAudit = useCallback(async () => {
    setAuditLoading(true)
    setAuditError(null)
    try {
      setAudit((await rpc.call('computer.audit', { limit: 20 })).entries)
    } catch (reason) {
      setAuditError(errorText(reason))
    } finally {
      setAuditLoading(false)
    }
  }, [rpc])

  const loadSettings = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const current = await rpc.call('system.chatSettings', {})
      setSettings(current)
      if (current.computerUse) void loadComputer()
      // 关闭桌面控制后仍可查看历史操作，因此审计始终读取。
      void loadAudit()
    } catch (reason) {
      setLoadError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }, [rpc, loadComputer, loadAudit])

  useEffect(() => {
    void loadSettings()
  }, [loadSettings])

  // 保持唤醒状态由 core 维护：打开设置页读取一次，之后跟随 core 的推送更新。
  useEffect(() => {
    if (!keepAwakeSupported) {
      setAwake(null)
      return
    }
    let disposed = false
    void rpc.call('system.awakeStatus', {}).then(
      (status) => { if (!disposed) setAwake(status) },
      (reason: unknown) => { if (!disposed) setAwakeStatus(failStatus(reason, '读取保持唤醒状态失败')) }
    )
    const off = rpc.on('system.awakeChanged', ({ status }) => {
      if (!disposed) setAwake(status)
    })
    return () => {
      disposed = true
      off()
    }
  }, [keepAwakeSupported, rpc])

  const applyAwake = async (patch: { mode?: ComputerAwakeStatus['mode']; keepScreenOn?: boolean }) => {
    if (!awake || awakeBusy) return
    setAwakeBusy(true)
    setAwakeStatus({ tone: 'busy', message: '正在保存保持唤醒设置…' })
    try {
      const updated = await rpc.call('system.setAwakeMode', {
        mode: patch.mode ?? awake.mode,
        ...(keepScreenSupported ? { keepScreenOn: patch.keepScreenOn ?? awake.keepScreenOn === true } : {})
      })
      setAwake(updated)
      setAwakeStatus(null)
    } catch (reason) {
      setAwakeStatus(failStatus(reason, '更新保持唤醒设置失败'))
    } finally {
      setAwakeBusy(false)
    }
  }

  // 应用刚启动或旧宿主退出时，浏览器宿主文件可能还没就绪；桌面控制已开启时静默重试，
  // 宿主一起来就能显示能力，不必让用户手动点重试。
  useEffect(() => {
    if (!settings?.computerUse || !computerError || !computerError.includes('Assay 应用')) return
    const timer = window.setInterval(() => {
      void loadComputer()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [settings?.computerUse, computerError, loadComputer])

  const applyComputer = async (next: boolean) => {
    setBusy(true)
    setComputerStatus({ tone: 'busy', message: next ? '正在开启桌面控制…' : '正在关闭桌面控制…' })
    try {
      const updated = await rpc.call('system.setChatSettings', { computerUse: next })
      setSettings(updated)
      setConfirmComputer(false)
      setComputerStatus({ tone: 'ok', message: next ? '已开启桌面控制' : '已关闭桌面控制' })
      if (next) {
        notify('已开启桌面控制；新启动的 Agent 才会拿到这些工具')
        void loadComputer()
        void loadAudit()
      } else {
        notify('已关闭桌面控制')
        setComputer(null)
      }
    } catch (reason) {
      setComputerStatus(failStatus(reason, '更新桌面控制失败'))
    } finally {
      setBusy(false)
    }
  }

  const toggleLinkPreviews = async (next: boolean) => {
    setLinkPreviewBusy(true)
    setLinkPreviewStatus({ tone: 'busy', message: '正在保存链接预览设置…' })
    try {
      const updated = await rpc.call('system.setChatSettings', { linkPreviews: next })
      setSettings(updated)
      setLinkPreviewStatus({ tone: 'ok', message: next ? '已开启链接预览' : '已关闭网页链接预览' })
    } catch (reason) {
      setLinkPreviewStatus(failStatus(reason, '保存链接预览设置失败'))
    } finally {
      setLinkPreviewBusy(false)
    }
  }

  const toggleComputer = () => {
    if (!settings || busy) return
    const next = settings.computerUse !== true
    // 开启桌面控制会让 Agent 能操作其他窗口，先用行内确认说明影响；关闭不需要确认。
    if (next) {
      setConfirmComputer(true)
      return
    }
    void applyComputer(false)
  }

  // 空数组表示“所有显示器”；勾选所有显示器时也存空数组，避免显示器列表变化后误锁。
  const saveMonitorScope = async (next: string[]) => {
    setScopeStatus({ tone: 'busy', message: '正在保存显示器范围…' })
    try {
      const saved = await rpc.call('computer.setMonitorScope', { monitors: next })
      setMonitorScope(saved.monitors)
      setScopeStatus({
        tone: 'ok',
        message: saved.monitors.length > 0 ? '已限制到所选显示器' : '已允许所有显示器'
      })
      void loadAudit()
    } catch (reason) {
      setScopeStatus(failStatus(reason, '保存显示器范围失败'))
    }
  }

  const toggleMonitor = (monitor: ComputerMonitor) => {
    const monitors = computer?.monitors ?? []
    const all = (monitorScope ?? []).length === 0
    const selected = all ? monitors.map((entry) => entry.id) : monitorScope ?? []
    const isSelected = selected.includes(monitor.id)
    const next = isSelected ? selected.filter((id) => id !== monitor.id) : [...selected, monitor.id]
    // 至少保留一台；取消最后一台会被忽略，用户可勾“所有显示器”恢复。
    if (next.length === 0) return
    void saveMonitorScope(next.length === monitors.length ? [] : next)
  }

  const computerOn = settings?.computerUse === true
  const permissions = computer?.permissions
  const needsPermission = permissions ? permissions.accessibility === false || permissions.screenRecording === false : false
  const monitors = computer?.monitors ?? []
  const monitorScopeIds = monitorScope ?? []
  const allMonitors = monitorScopeIds.length === 0
  const monitorSelected = (monitor: ComputerMonitor): boolean =>
    allMonitors || monitorScopeIds.includes(monitor.id)

  const awakeCount = (awake?.workingAgents ?? 0) + (awake?.scheduledRuns ?? 0)
  const cards: readonly CardContent[] = [
    {
      id: CARD_POWER.id,
      content: keepAwakeSupported ? (
        awake ? (
          <>
            <SettingRow
              id="power-awake"
              label="保持电脑唤醒"
              description="阻止电脑进入休眠，避免正在运行的 Agent 和等待中的预约任务被睡眠打断。"
              control={
                <FieldSelect
                  value={awake.mode}
                  options={[
                    { value: 'on', label: '始终' },
                    { value: 'auto', label: 'Agent 工作或预约任务等待时' },
                    { value: 'off', label: '关闭' }
                  ]}
                  ariaLabel="保持电脑唤醒"
                  disabled={awakeBusy}
                  busy={awakeBusy}
                  onChange={(mode) => void applyAwake({ mode: mode as ComputerAwakeStatus['mode'] })}
                />
              }
            />
            {keepScreenSupported ? (
              <SettingRow
                id="keep-screen-on"
                label="保持屏幕常亮"
                description={
                  awake.screenSupported === false
                    ? '当前系统或后台版本不支持单独保持屏幕常亮，屏幕会随系统设置熄灭。'
                    : '仅在保持电脑唤醒生效时阻止屏幕关闭；默认关闭，屏幕可正常熄灭。'
                }
                control={
                  <Switch
                    checked={awake.keepScreenOn === true && awake.screenSupported !== false}
                    disabled={awakeBusy || awake.screenSupported === false}
                    label="保持屏幕常亮"
                    onChange={(next) => void applyAwake({ keepScreenOn: next })}
                  />
                }
              />
            ) : null}
            <InlineStatus status={awakeStatus} />
            <p className="sr-note">
              {awake.supported
                ? awake.active
                  ? '当前正在阻止休眠' + (awakeCount > 0 ? '（' + awake.workingAgents + ' 个工作中 Agent，' + (awake.scheduledRuns ?? 0) + ' 个等待中的预约）' : '') + '。'
                  : '当前未生效：没有正在工作的 Agent 或等待中的预约任务，或已设为关闭。'
                : '当前环境不支持保持唤醒：' + (awake.problem ?? '未知原因')}
            </p>
          </>
        ) : (
          <CardSkeleton rows={1} label="正在读取保持唤醒状态…" />
        )
      ) : (
        <p className="sr-note">当前 core 不支持保持唤醒设置。</p>
      )
    },
    {
      id: CARD_LINK_PREVIEW.id,
      content: !linkPreviewsSupported ? (
        <p className="sr-note">当前 core 不支持链接预览。</p>
      ) : !settings ? (
        <CardSkeleton rows={1} label="正在读取链接预览设置…" />
      ) : (
        <>
          <SettingRow
            id="link-previews"
            label="链接预览"
            description="悬停终端里的链接约 0.35 秒后显示标题、摘要或 GitHub PR 信息；只访问公网地址。"
            control={
              <Switch
                checked={settings.linkPreviews !== false}
                disabled={linkPreviewBusy}
                label="链接预览"
                onChange={(next) => void toggleLinkPreviews(next)}
              />
            }
          />
          <InlineStatus status={linkPreviewStatus} />
          <p className="sr-note">关闭后悬停不再请求普通网页；GitHub PR/Issue 仍会通过已登录的 gh 或 GitHub 插件读取，读取失败时退回仅显示地址。</p>
        </>
      )
    },
    {
      id: CARD_COMPUTER.id,
      content: (
        <>
          {loading && !settings ? <CardSkeleton rows={2} label="正在读取桌面控制设置…" /> : null}
          {loadError ? (
            <LoadError
              message={`读取桌面控制设置失败：${loadError}`}
              busy={loading}
              onRetry={() => void loadSettings()}
            />
          ) : null}
          {settings ? (
            <>
              <SettingRow
                id="computer-use"
                label="桌面控制"
                description="列出应用、读取界面、截图、点击、输入和按键。密码管理器等敏感应用会被安全策略排除。"
                control={
                  <Switch
                    checked={computerOn}
                    disabled={busy}
                    label="桌面控制"
                    onChange={() => toggleComputer()}
                  />
                }
              />
              <InlineStatus status={computerStatus} />
              {confirmComputer ? (
                <ConfirmBar
                  message="开启后，Agent 可以读取并操作这台电脑上的其他应用窗口（包括点击、输入和截图）。可以随时关闭；关闭后新启动的 Agent 不再拿到这些工具。"
                  details={[
                    '对象：桌面控制',
                    '范围：这台电脑上的其他应用窗口（点击、输入、截图）',
                    '影响：只对新启动的 Agent 生效；关闭后不再提供这些工具'
                  ].join('\n')}
                  confirmLabel="确认开启"
                  busy={busy}
                  onConfirm={() => void applyComputer(true)}
                  onCancel={() => setConfirmComputer(false)}
                />
              ) : null}
              {computerOn ? (
                computerError ? (
                  <LoadError
                    message={`检查桌面控制宿主失败：${computerError}`}
                    busy={computerLoading}
                    onRetry={() => void loadComputer()}
                  />
                ) : computer ? (
                  <div className="sr-inset">
                    <span>{computer.available ? `可用：${computer.provider}（${computer.platform}）` : `不可用：${computer.reason ?? '宿主没有说明原因'}`}</span>
                    {permissions ? (
                      <span>
                        辅助功能：{permissionLabel(permissions.accessibility)}；屏幕录制：{permissionLabel(permissions.screenRecording)}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <CardSkeleton rows={1} label="正在检查桌面控制宿主…" />
                )
              ) : (
                <p className="sr-note">默认关闭；关闭时不会向 Agent 提供这些工具。</p>
              )}
              {computerOn && needsPermission ? (
                <div>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => {
                      setComputerStatus({ tone: 'busy', message: '正在打开系统权限设置…' })
                      void rpc
                        .call('computer.permissions', { open: true })
                        .then(() => {
                          setComputerStatus({ tone: 'ok', message: '已打开系统权限设置' })
                        })
                        .catch((reason: unknown) => setComputerStatus(failStatus(reason, '打开系统权限设置失败')))
                    }}
                  >
                    打开系统权限设置
                  </button>
                </div>
              ) : null}
              {computerOn && monitors.length > 0 ? (
                <div className="sr-inset">
                  <span>允许操作的显示器（范围外的窗口会被直接拒绝）</span>
                  <label>
                    <input
                      type="checkbox"
                      checked={allMonitors}
                      onChange={() => void saveMonitorScope([])}
                    />
                    {' '}所有显示器
                  </label>
                  {monitors.map((monitor) => {
                    const selected = monitorSelected(monitor)
                    // 至少保留一台；最后一台不能取消，点“所有显示器”可恢复。
                    const lastSelected = !allMonitors && monitorScopeIds.length === 1 && selected
                    return (
                      <label key={monitor.id}>
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={lastSelected}
                          onChange={() => toggleMonitor(monitor)}
                        />
                        {' '}显示器 {monitor.index + 1}
                        {monitor.primary ? '（主）' : ''} · {monitor.width}×{monitor.height} · {monitorScaleLabel(monitor)}
                      </label>
                    )
                  })}
                  <InlineStatus status={scopeStatus} />
                </div>
              ) : null}
              <details className="sr-inset sr-audit">
                <summary>最近操作（本机审计；不含输入的文字、按键或截图）</summary>
                <div className="sr-audit-body">
                  {auditLoading && !audit ? <span>正在读取操作记录…</span> : null}
                  {auditError ? <span className="sr-error">{auditError}</span> : null}
                  {!auditLoading && !auditError && audit && audit.length > 0
                    ? audit.map((entry) => <span key={entry.id}>{auditEntryLabel(entry)}</span>)
                    : null}
                  {!auditLoading && !auditError && audit && audit.length === 0 ? <span>还没有操作记录。</span> : null}
                  <div>
                    <button
                      type="button"
                      className="btn small"
                      disabled={auditLoading}
                      onClick={() => void loadAudit()}
                    >
                      刷新记录
                    </button>
                  </div>
                </div>
              </details>
            </>
          ) : null}
        </>
      )
    },
    {
      id: CARD_UPDATE.id,
      content: <UpdateCard />
    },
    {
      id: CARD_ONBOARDING.id,
      content: (
        <SettingRow
          id="onboarding-restart"
          label="重新打开首次使用引导"
          description="检查 Agent 安装与登录、添加或导入项目、选择主题，并确认新会话的默认权限。"
          control={
            <button type="button" className="btn small" onClick={onReopenOnboarding}>
              重新打开
            </button>
          }
        />
      )
    }
  ]

  return <CategoryCards categoryId="general" query={query} cards={cards} />
}

function ShortcutsCategory({ query }: { query: string }) {
  const cards: readonly CardContent[] = [
    {
      id: CARD_SHORTCUTS.id,
      content: <KeybindingsSettings />
    }
  ]

  return <CategoryCards categoryId="shortcuts" query={query} cards={cards} />
}

const THEME_OPTIONS: readonly { value: Theme; label: string; description: string }[] = [
  { value: null, label: '跟随系统', description: '随操作系统的深浅色设置切换' },
  { value: 'light', label: '浅色', description: '始终使用浅色界面' },
  { value: 'dark', label: '深色', description: '始终使用深色界面' }
]

const PALETTE_OPTIONS: readonly { value: Palette; label: string; description: string }[] = [
  { value: 'terracotta', label: '赤陶', description: '默认暖灰与赤陶动作色' },
  { value: 'indigo', label: '靛蓝', description: '冷灰与靛蓝，深色近黑' },
  { value: 'nord', label: '极夜', description: '蓝灰雪夜色调' },
  { value: 'paper', label: '宣纸', description: '暖纸底色与皂金强调' },
  { value: 'catppuccin', label: '猫爪', description: '淡紫灰对夜紫' }
]

function AppearanceCategory({ query }: { query: string }) {
  const theme = useShell((state) => state.theme)
  const setTheme = useShell((state) => state.setTheme)
  const palette = useShell((state) => state.palette)
  const setPalette = useShell((state) => state.setPalette)

  const cards: readonly CardContent[] = [
    {
      id: CARD_THEME.id,
      content: (
        <div className="sr-theme-options" role="group" aria-label="主题">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.label}
              type="button"
              className="sr-theme-option"
              aria-pressed={theme === option.value}
              onClick={() => setTheme(option.value)}
            >
              <span className="sr-theme-icon" aria-hidden="true">
                <Icon name="image" size={14} />
              </span>
              <span className="sr-theme-copy">
                <strong>{option.label}</strong>
                <span>{option.description}</span>
              </span>
              {theme === option.value ? <Badge tone="accent">当前</Badge> : null}
            </button>
          ))}
        </div>
      )
    },
    {
      id: CARD_APPEARANCE_SCOPE.id,
      content: (
        <>
          <div className="sr-appearance-split">
            <div className="sr-palette-block" id="settings-row-appearance-palette">
              <div className="sr-palette-heading">
                <span className="sr-row-label">配色</span>
                <p className="sr-row-desc">只覆盖颜色与能量光谱令牌，圆角、字体和间距不动；浅色与深色共用语义变量。</p>
              </div>
              <div className="sr-palette-options" role="group" aria-label="配色">
                {PALETTE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="sr-palette-option"
                    aria-pressed={palette === option.value}
                    onClick={() => setPalette(option.value)}
                  >
                    <span className="sr-palette-swatch" data-palette-swatch={option.value} aria-hidden="true" />
                    <span className="sr-palette-copy">
                      <strong>{option.label}</strong>
                      <span>{option.description}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="sr-appearance-preview" aria-label="外观实时预览">
              <div className="sr-preview-head">
                <span>实时预览</span>
                <span>{PALETTE_OPTIONS.find((option) => option.value === palette)?.label ?? ''}</span>
              </div>
              <div className="sr-preview-window">
                <div className="sr-preview-user">把权限切换放到输入框下面</div>
                <div className="sr-preview-reply">
                  <strong>已调整。</strong> 底部工具栏现在带权限选择，新会话默认也会沿用。
                </div>
                <div className="sr-preview-code">pnpm test · 通过</div>
                <div className="sr-preview-composer">
                  <span>描述改动，/ 命令，@ 文件</span>
                  <i aria-hidden="true">↑</i>
                </div>
              </div>
            </div>
          </div>
          <SettingRow
            id="appearance-fonts"
            label="阅读与代码字体"
            description="字体、Markdown 主题和终端字号仍在经典设置中调整。"
            control={<Badge tone="neutral">经典设置</Badge>}
          />
        </>
      )
    }
  ]

  return <CategoryCards categoryId="appearance" query={query} cards={cards} />
}

function AgentCategory({ rpc, query }: { rpc: RpcConnection; query: string }) {
  const notify = useShell((state) => state.notify)
  const translateTo = useTranslationPreferences((state) => state.translateTo)
  const autoTranslate = useTranslationPreferences((state) => state.autoTranslate)
  const [statuses, setStatuses] = useState<AgentCliStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [installing, setInstalling] = useState<AgentKind | null>(null)
  const [opening, setOpening] = useState<AgentKind | null>(null)
  const [cliFeedback, setCliFeedback] = useState<Record<string, WriteStatus>>({})
  const [accounts, setAccounts] = useState<AgentAccounts | null>(null)
  const [accountsError, setAccountsError] = useState<string | null>(null)
  const [providers, setProviders] = useState<ModelProvider[]>([])
  const [providersError, setProvidersError] = useState<string | null>(null)
  const [providerBusy, setProviderBusy] = useState<string | null>(null)
  const [providerFeedback, setProviderFeedback] = useState<Record<string, WriteStatus>>({})
  const [defaultProviders, setDefaultProviders] = useState<Partial<Record<AgentKind, string | null>>>(() => readDefaultProviders())
  const [defaultStatus, setDefaultStatus] = useState<WriteStatus | null>(null)
  const [defaultPermission, setDefaultPermission] = useState<ChatPermissionMode | null>(null)
  const [permissionBusy, setPermissionBusy] = useState(false)
  const [permissionLoading, setPermissionLoading] = useState(true)
  const [permissionLoadError, setPermissionLoadError] = useState<string | null>(null)
  const [permissionStatus, setPermissionStatus] = useState<WriteStatus | null>(null)
  const [compaction, setCompaction] = useState(false)
  const [titleNaming, setTitleNaming] = useState<TitleNaming>('first')
  const [titleNamingBusy, setTitleNamingBusy] = useState(false)
  const [titleNamingStatus, setTitleNamingStatus] = useState<WriteStatus | null>(null)
  const [mcpToolExposure, setMcpToolExposure] = useState<'auto' | 'full'>('auto')
  const [mcpToolExposureBusy, setMcpToolExposureBusy] = useState(false)
  const [mcpToolExposureStatus, setMcpToolExposureStatus] = useState<WriteStatus | null>(null)
  const mcpGatewaySupported = rpc.features.includes('mcp-tool-gateway')
  const [compactionBusy, setCompactionBusy] = useState(false)
  const [compactionStatus, setCompactionStatus] = useState<WriteStatus | null>(null)
  const compactionSupported = rpc.features.includes('background-compaction')
  const [accountBusy, setAccountBusy] = useState<string | null>(null)
  const [accountFeedback, setAccountFeedback] = useState<Record<string, WriteStatus>>({})
  const [confirmAccount, setConfirmAccount] = useState<string | null>(null)
  const [autoSwitchStatus, setAutoSwitchStatus] = useState<WriteStatus | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameLabel, setRenameLabel] = useState('')
  const [rekeying, setRekeying] = useState<string | null>(null)
  const [rekeyEdition, setRekeyEdition] = useState('')
  const [rekeyApiKey, setRekeyApiKey] = useState('')
  const [addAgent, setAddAgent] = useState<AgentKind>(ACCOUNT_AGENTS[0] ?? 'claude')
  const [addLabel, setAddLabel] = useState('')
  const [addSite, setAddSite] = useState('')
  const [addEdition, setAddEdition] = useState('')
  const [addApiKey, setAddApiKey] = useState('')
  const [addStatus, setAddStatus] = useState<WriteStatus | null>(null)

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true)
      setError(null)
      setAccountsError(null)
      setProvidersError(null)
      try {
        const statusCall = refresh
          ? Promise.race([
              rpc.call('system.agentCliStatus', { refresh: true }),
              new Promise<AgentCliStatus[]>((_, reject) => {
                setTimeout(() => reject(new Error('Agent CLI 检查超时')), STATUS_REFRESH_TIMEOUT_MS)
              })
            ])
          : rpc.call('system.agentCliStatus', {})
        // Provider 读取失败时 catch 返回空数组，不能据此当作“读取成功”再清掉错误。
        let providerError: string | null = null
        const providerCall = rpc.features.includes('model-providers')
          ? rpc.call('modelProviders.list', {}).catch((reason: unknown) => {
              providerError = errorText(reason)
              return []
            })
          : Promise.resolve<ModelProvider[]>([])
        const [list, accountList, providerList] = await Promise.all([
          statusCall.catch((reason: unknown) => {
            setError(errorText(reason))
            return null
          }),
          rpc.call('accounts.list', {}).catch((reason: unknown) => {
            setAccountsError(errorText(reason))
            return null
          }),
          providerCall
        ])
        if (list) setStatuses(list)
        if (accountList) {
          setAccounts(accountList)
          setAccountsError(null)
        }
        if (providerError) {
          setProvidersError(providerError)
        } else {
          setProviders(providerList)
          setProvidersError(null)
        }
      } catch (reason) {
        setError(errorText(reason))
      } finally {
        setLoading(false)
      }
    },
    [rpc]
  )

  useEffect(() => {
    // 首次进入用缓存状态，避免 refresh 触发的 CLI 探测拖住整个 Agent 页；刷新按钮再强制重查。
    void load()
  }, [load])

  // 账号登录完成、Provider 变更都可能在面板打开期间发生，跟随 core 推送即时更新。
  useEffect(() => {
    const offAccounts = rpc.on('accounts.changed', ({ accounts: next }) => setAccounts(next))
    const offProviders = rpc.on('modelProviders.changed', ({ providers: next }) => setProviders(next))
    return () => {
      offAccounts()
      offProviders()
    }
  }, [rpc])

  const accountKeysSupported = rpc.features.includes('account-keys')
  const addKeys = agentDescriptor(addAgent).accountKeys
  const addKeyEdition = addEdition || addKeys?.editions[0]?.id || ''
  const addSites = agentDescriptor(addAgent).accountSites ?? []
  const addSiteValue = addSite || addSites[0]?.id || ''

  const install = async (agent: AgentKind) => {
    setInstalling(agent)
    setCliFeedback((current) => withWriteStatus(current, agent, { tone: 'busy', message: '正在启动安装…' }))
    try {
      await rpc.call('system.installAgentCli', { agent })
      setCliFeedback((current) =>
        withWriteStatus(current, agent, { tone: 'ok', message: `已在终端启动 ${agentDescriptor(agent).label} 的安装` })
      )
      notify(`已在终端启动 ${agentDescriptor(agent).label} 的安装`)
      await load(true)
    } catch (reason) {
      setCliFeedback((current) => withWriteStatus(current, agent, failStatus(reason, '启动安装失败')))
    } finally {
      setInstalling(null)
    }
  }

  const openTerminal = async (agent: AgentKind) => {
    setOpening(agent)
    setCliFeedback((current) => withWriteStatus(current, agent, { tone: 'busy', message: '正在打开终端…' }))
    try {
      await rpc.call('terminals.open', {
        command: agentDescriptor(agent).cli,
        title: `${agentDescriptor(agent).label} 登录`
      })
      setCliFeedback((current) =>
        withWriteStatus(current, agent, { tone: 'ok', message: `已在终端打开 ${agentDescriptor(agent).label}，请在终端完成登录` })
      )
      notify(`已在终端打开 ${agentDescriptor(agent).label}；在终端里完成登录`)
    } catch (reason) {
      setCliFeedback((current) => withWriteStatus(current, agent, failStatus(reason, '打开终端失败')))
    } finally {
      setOpening(null)
    }
  }

  const addAccount = async () => {
    const keyRequired = Boolean(addKeys?.only)
    if (keyRequired && !addApiKey.trim()) {
      setAddStatus({ tone: 'error', message: '这个 Agent 只支持 API Key 登录，请填写 API Key。' })
      return
    }
    setAccountBusy('add')
    setAddStatus({ tone: 'busy', message: '正在添加账号…' })
    try {
      // 有 API Key 时由 core 立即用 Key 登录；留空则回到原有流程，由 core 打开登录终端。
      const key =
        addKeys && accountKeysSupported && addApiKey.trim() && addKeyEdition
          ? { apiKey: addApiKey.trim(), edition: addKeyEdition }
          : null
      const { account } = await rpc.call('accounts.add', {
        agent: addAgent,
        label: addLabel.trim() || null,
        ...(key ? { key } : {}),
        ...(!key && addSites.length && addSiteValue ? { site: addSiteValue } : {})
      })
      // core 同时会推送 accounts.changed；按 Agent + 账号 id 合并，避免两条路径先后到达时出现重复行。
      setAccounts((current) => {
        if (!current) return current
        const exists = current.accounts.some((each) => sameAccount(each, account))
        return {
          ...current,
          accounts: exists
            ? current.accounts.map((each) => (sameAccount(each, account) ? account : each))
            : [account, ...current.accounts]
        }
      })
      setAddLabel('')
      setAddApiKey('')
      setAddSite('')
      setAddStatus({
        tone: 'ok',
        message: key
          ? `已用 API Key 添加 ${agentDescriptor(addAgent).label} 账号`
          : `已添加 ${agentDescriptor(addAgent).label} 账号，请按终端提示完成登录`
      })
      notify(key ? `已用 API Key 添加 ${agentDescriptor(addAgent).label} 账号` : `已添加 ${agentDescriptor(addAgent).label} 账号；按提示完成登录`)
    } catch (reason) {
      setAddStatus(failStatus(reason, '添加账号失败'))
    } finally {
      setAccountBusy(null)
    }
  }

  // 未登录账号重新走登录终端；登录完成后 core 通过 accounts.changed 推送新状态。
  const signInAccount = async (account: AgentAccount) => {
    const key = accountKeyOf(account)
    setAccountBusy(key)
    setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'busy', message: '正在打开登录终端…' }))
    try {
      await rpc.call('accounts.login', { agent: account.agent, id: account.id })
      setAccountFeedback((current) =>
        withWriteStatus(current, key, { tone: 'ok', message: '已打开登录终端；完成登录后账号会自动更新' })
      )
      notify(`已打开 ${account.label ?? account.email ?? '默认账号'} 的登录终端；完成登录后账号会自动更新`)
    } catch (reason) {
      setAccountFeedback((current) => withWriteStatus(current, key, failStatus(reason, '登录失败')))
    } finally {
      setAccountBusy(null)
    }
  }

  const startRekey = (account: AgentAccount) => {
    const editions = agentDescriptor(account.agent).accountKeys?.editions ?? []
    setRekeying(accountKeyOf(account))
    setRekeyEdition(account.edition ?? editions[0]?.id ?? '')
    setRekeyApiKey('')
  }

  const saveRekey = async (account: AgentAccount) => {
    const editions = agentDescriptor(account.agent).accountKeys?.editions ?? []
    const edition = rekeyEdition || editions[0]?.id || ''
    const key = accountKeyOf(account)
    if (!rekeyApiKey.trim() || !edition) {
      setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'error', message: '请填写新的 API Key。' }))
      return
    }
    setAccountBusy(key)
    setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'busy', message: '正在更新 API Key…' }))
    try {
      const next = await rpc.call('accounts.setKey', {
        agent: account.agent,
        id: account.id,
        key: { apiKey: rekeyApiKey.trim(), edition }
      })
      setAccounts((current) =>
        current ? { ...current, accounts: current.accounts.map((each) => (sameAccount(each, next) ? next : each)) } : current
      )
      setRekeying(null)
      setRekeyApiKey('')
      setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'ok', message: 'API Key 已更新' }))
      notify('API Key 已更新')
    } catch (reason) {
      setAccountFeedback((current) => withWriteStatus(current, key, failStatus(reason, '更新 API Key 失败')))
    } finally {
      setAccountBusy(null)
    }
  }

  const saveRename = async (account: AgentAccount) => {
    const key = accountKeyOf(account)
    setAccountBusy(key)
    setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'busy', message: '正在保存名称…' }))
    try {
      const next = await rpc.call('accounts.rename', {
        agent: account.agent,
        id: account.id,
        label: renameLabel.trim() || null
      })
      setAccounts((current) =>
        current ? { ...current, accounts: current.accounts.map((each) => (sameAccount(each, next) ? next : each)) } : current
      )
      setRenaming(null)
      setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'ok', message: '名称已保存' }))
    } catch (reason) {
      setAccountFeedback((current) => withWriteStatus(current, key, failStatus(reason, '改名失败')))
    } finally {
      setAccountBusy(null)
    }
  }

  // 删除账号不可恢复，先展示行内确认；真正删除时才调用 core。
  const removeAccount = async (account: AgentAccount) => {
    const key = accountKeyOf(account)
    setAccountBusy(key)
    setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'busy', message: '正在删除账号…' }))
    try {
      await rpc.call('accounts.remove', { agent: account.agent, id: account.id })
      setAccounts((current) =>
        current ? { ...current, accounts: current.accounts.filter((each) => !sameAccount(each, account)) } : current
      )
      setConfirmAccount(null)
      setAccountFeedback((current) =>
        withWriteStatus(current, 'list', {
          tone: 'ok',
          message: `已删除账号「${account.label ?? account.email ?? account.id}」`
        })
      )
    } catch (reason) {
      setAccountFeedback((current) => withWriteStatus(current, key, failStatus(reason, '删除失败')))
    } finally {
      setAccountBusy(null)
    }
  }

  const activate = async (account: AgentAccount) => {
    const key = accountKeyOf(account)
    setAccountBusy(key)
    setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'busy', message: '正在切换账号…' }))
    try {
      setAccounts(await rpc.call('accounts.activate', { agent: account.agent, id: account.id }))
      setAccountFeedback((current) => withWriteStatus(current, key, { tone: 'ok', message: '已切换为当前账号' }))
    } catch (reason) {
      setAccountFeedback((current) => withWriteStatus(current, key, failStatus(reason, '切换失败')))
    } finally {
      setAccountBusy(null)
    }
  }

  const setAutoSwitch = async (autoSwitch: boolean) => {
    setAutoSwitchStatus({ tone: 'busy', message: '正在保存自动换号设置…' })
    try {
      setAccounts(await rpc.call('accounts.setAutoSwitch', { autoSwitch }))
      setAutoSwitchStatus({ tone: 'ok', message: autoSwitch ? '已开启额度用尽时自动换号' : '已关闭额度用尽时自动换号' })
    } catch (reason) {
      setAutoSwitchStatus(failStatus(reason, '更新自动换号失败'))
    }
  }

  // 只改 Provider 服务的 Agent 列表，其余字段原样回传；apiKey 为 null 表示沿用已存的密钥。
  const setProviderAgent = async (provider: ModelProvider, agent: AgentKind, enabled: boolean) => {
    setProviderBusy(provider.id)
    setProviderFeedback((current) =>
      withWriteStatus(current, provider.id, { tone: 'busy', message: enabled ? '正在启用…' : '正在停用…' })
    )
    try {
      const agents = enabled
        ? [...provider.agents.filter((each) => each !== agent), agent]
        : provider.agents.filter((each) => each !== agent)
      const input = {
        id: provider.id,
        name: provider.name,
        preset: provider.preset,
        ...(provider.preset === 'custom'
          ? { anthropic: provider.anthropic, openai: provider.openai, gemini: provider.gemini ?? null }
          : {}),
        models: provider.models,
        defaultModel: provider.defaultModel,
        smallModel: provider.smallModel,
        agents,
        apiKey: null,
        ...(provider.headers ? { headers: provider.headers } : {}),
        ...(provider.smallJobs ? { smallJobs: provider.smallJobs } : {}),
        ...(provider.newApiThreshold !== undefined ? { newApiThreshold: provider.newApiThreshold } : {})
      }
      const saved = await rpc.call('modelProviders.save', input)
      setProviders((current) => current.map((each) => (each.id === saved.id ? saved : each)))
      setProviderFeedback((current) =>
        withWriteStatus(current, saved.id, {
          tone: 'ok',
          message: enabled ? `已让 ${agentDescriptor(agent).label} 使用 ${saved.name}` : `已停止 ${agentDescriptor(agent).label} 使用 ${saved.name}`
        })
      )
      notify(`已更新 ${saved.name} 的启用范围`)
    } catch (reason) {
      setProviderFeedback((current) => withWriteStatus(current, provider.id, failStatus(reason, '更新 Provider 失败')))
    } finally {
      setProviderBusy(null)
    }
  }

  const chooseDefaultProvider = (agent: AgentKind, value: string) => {
    const providerId = value || null
    const written = writeDefaultProvider(agent, providerId)
    if (written) setDefaultProviders((current) => ({ ...current, [agent]: providerId }))
    setDefaultStatus(
      written
        ? { tone: 'ok', message: `${agentDescriptor(agent).label} 的新会话默认 Provider 已更新` }
        : { tone: 'error', message: '无法保存默认 Provider，请检查浏览器存储权限。' }
    )
  }

  const loadDefaultPermission = useCallback(async () => {
    setPermissionLoading(true)
    setPermissionLoadError(null)
    try {
      const current = await rpc.call('system.chatSettings', {})
      setDefaultPermission(current.defaultPermissionMode ?? null)
      setCompaction(current.backgroundCompaction === true)
      setTitleNaming(current.titleNaming ?? 'first')
      setMcpToolExposure(current.mcpToolExposure ?? 'auto')
    } catch (reason) {
      setPermissionLoadError(errorText(reason))
    } finally {
      setPermissionLoading(false)
    }
  }, [rpc])

  useEffect(() => {
    void loadDefaultPermission()
  }, [loadDefaultPermission])

  // 输入框下面的权限选择也会写这个默认值；设置页打开时跟着 core 推送同步。
  useEffect(() => {
    const stop = rpc.on('system.chatSettingsChanged', ({ settings }) => {
      setDefaultPermission(settings.defaultPermissionMode ?? null)
      setCompaction(settings.backgroundCompaction === true)
      setTitleNaming(settings.titleNaming ?? 'first')
      setMcpToolExposure(settings.mcpToolExposure ?? 'auto')
    })
    return stop
  }, [rpc])

  const chooseDefaultPermission = async (value: string) => {
    const mode = permissionModeFromValue(value)
    setPermissionBusy(true)
    setPermissionStatus({ tone: 'busy', message: '正在保存默认权限…' })
    try {
      const updated = await rpc.call('system.setChatSettings', { defaultPermissionMode: mode })
      setDefaultPermission(updated.defaultPermissionMode ?? null)
      setPermissionStatus({ tone: 'ok', message: '已更新新会话的默认权限' })
    } catch (reason) {
      setPermissionStatus({ tone: 'error', message: reason instanceof Error ? reason.message : String(reason) })
    } finally {
      setPermissionBusy(false)
    }
  }

  const chooseBackgroundCompaction = async (next: boolean) => {
    setCompactionBusy(true)
    setCompactionStatus({ tone: 'busy', message: '正在保存后台压缩设置…' })
    try {
      const updated = await rpc.call('system.setChatSettings', { backgroundCompaction: next })
      setCompaction(updated.backgroundCompaction === true)
      setCompactionStatus({
        tone: 'ok',
        message: next ? '已开启后台压缩；空闲会话会在下次发消息时按新设置启动' : '已关闭后台压缩；空闲会话会在下次发消息时按新设置启动'
      })
    } catch (reason) {
      setCompactionStatus(failStatus(reason, '保存后台压缩设置失败'))
    } finally {
      setCompactionBusy(false)
    }
  }

  const chooseMcpToolExposure = async (value: 'auto' | 'full') => {
    setMcpToolExposureBusy(true)
    setMcpToolExposureStatus({ tone: 'busy', message: '正在保存 MCP 工具设置…' })
    try {
      const updated = await rpc.call('system.setChatSettings', { mcpToolExposure: value })
      setMcpToolExposure(updated.mcpToolExposure ?? 'auto')
      setMcpToolExposureStatus({
        tone: 'ok',
        message: value === 'auto'
          ? '已开启按需显示：不常用工具改用 tool_search / tool_call 调用'
          : '已开启全部直接列出：Agent 下次启动时列出全部工具'
      })
    } catch (reason) {
      setMcpToolExposureStatus(failStatus(reason, '保存 MCP 工具设置失败'))
    } finally {
      setMcpToolExposureBusy(false)
    }
  }

  const chooseTitleNaming = async (value: TitleNaming) => {
    setTitleNamingBusy(true)
    setTitleNamingStatus({ tone: 'busy', message: '正在保存标题生成设置…' })
    try {
      const updated = await rpc.call('system.setChatSettings', { titleNaming: value })
      setTitleNaming(updated.titleNaming ?? 'first')
      setTitleNamingStatus({
        tone: 'ok',
        message: value === 'off'
          ? '已关闭模型标题生成；新会话直接截取第一条用户消息作标题'
          : value === 'latest'
            ? '已开启：每轮完成后按最新用户消息更新标题'
            : '已开启：第一次回复完成后生成标题'
      })
    } catch (reason) {
      setTitleNamingStatus(failStatus(reason, '保存标题生成设置失败'))
    } finally {
      setTitleNamingBusy(false)
    }
  }

  const activeAccountId = (agent: AgentKind): string => (accounts ? activeAccount(accounts, agent) : DEFAULT_ACCOUNT)
  const accountList = accounts?.accounts ?? []
  const autoSwitch = accounts?.autoSwitch ?? false

  const cards: readonly CardContent[] = [
    {
      id: CARD_AGENT_CLI.id,
      content: (
        <>
          {error ? <LoadError message={error} busy={loading} onRetry={() => void load()} /> : null}
          {loading && statuses.length === 0 ? (
            <CardSkeleton rows={Math.min(AGENT_KINDS.length, 5)} label="正在检查本机 Agent…" />
          ) : (
            <div className="sr-list">
              {AGENT_KINDS.map((agent) => {
                const status = statuses.find((each) => each.agent === agent)
                return (
                  <div className="sr-stack" key={agent}>
                    <div className="sr-list-row">
                      <div className="sr-list-main">
                        <span className="sr-list-title">
                          {agentDescriptor(agent).label}
                          <span className="sr-mono">{agent}</span>
                        </span>
                        <span className="sr-list-meta" title={status?.path ?? undefined}>
                          {status
                            ? `${status.currentVersion ? `v${status.currentVersion}` : '版本未知'}${status.path ? ` · ${status.path}` : ''}`
                            : '尚未检测'}
                        </span>
                      </div>
                      <div className="sr-list-side">
                        {status ? (
                          <Badge tone={availabilityTone(status.availability)}>
                            {availabilityLabel[status.availability] ?? status.availability}
                          </Badge>
                        ) : (
                          <Badge tone="neutral">未检测</Badge>
                        )}
                        {status?.availability === 'missing' ? (
                          <button type="button" className="btn small" disabled={installing === agent} onClick={() => void install(agent)}>
                            {installing === agent ? '启动中…' : '安装'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn ghost small"
                            disabled={opening === agent}
                            title="在终端里运行 CLI，完成登录或检查"
                            onClick={() => void openTerminal(agent)}
                          >
                            {opening === agent ? '打开中…' : '终端'}
                          </button>
                        )}
                      </div>
                    </div>
                    <InlineStatus status={cliFeedback[agent]} />
                  </div>
                )
              })}
            </div>
          )}
        </>
      )
    },
    {
      id: CARD_ACCOUNTS.id,
      content: accounts ? (
        <>
          <SettingRow
            id="accounts-auto-switch"
            label="额度用尽时自动换号"
            description="某个账号触发用量上限时，core 把该 Agent 的下一次运行换到还有额度的账号。"
            control={
              <Switch
                checked={autoSwitch}
                disabled={autoSwitchStatus?.tone === 'busy'}
                label="额度用尽时自动换号"
                onChange={(next) => void setAutoSwitch(next)}
              />
            }
          />
          <InlineStatus status={autoSwitchStatus} />
          {accountsError ? (
            <LoadError message={`刷新账号失败：${accountsError}`} busy={loading} onRetry={() => void load()} />
          ) : null}
          <InlineStatus status={accountFeedback.list} />
          <div className="sr-list">
            {accountList.length ? (
              accountList.map((account) => {
                const keys = agentDescriptor(account.agent).accountKeys
                const keyed = Boolean(account.edition)
                const active = activeAccountId(account.agent) === account.id
                return (
                  <div className="sr-stack" key={`${account.agent}/${account.id}`}>
                    {/* 搜索深链锚点：与 settings-search.ts 的 settingsAccountAnchor 一致。 */}
                    <div className="sr-list-row" id={settingsAccountAnchor(account.agent, account.id)}>
                      <div className="sr-list-main">
                        {renaming === accountKeyOf(account) ? (
                          <input
                            className="real-input"
                            value={renameLabel}
                            autoFocus
                            aria-label="账号名称"
                            onChange={(event) => setRenameLabel(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') {
                                event.stopPropagation()
                                setRenaming(null)
                              }
                              if (event.key === 'Enter') void saveRename(account)
                            }}
                          />
                        ) : (
                          <span className="sr-list-title" title={account.email ?? undefined}>
                            {account.label ?? account.email ?? '默认账号'}
                            <span className="sr-mono">{agentDescriptor(account.agent).label}</span>
                          </span>
                        )}
                        <span className="sr-list-meta">
                          {account.plan ? `${account.plan} · ` : ''}
                          {account.id === DEFAULT_ACCOUNT ? '默认账号' : account.id}
                        </span>
                      </div>
                      <div className="sr-list-side">
                        <Badge tone={account.signedIn ? 'ok' : 'warn'}>{account.signedIn ? '已登录' : '未登录'}</Badge>
                        {active ? <Badge tone="accent">当前</Badge> : null}
                        {renaming === accountKeyOf(account) ? (
                          <>
                            <button type="button" className="btn small primary" disabled={accountBusy === accountKeyOf(account)} onClick={() => void saveRename(account)}>
                              保存
                            </button>
                            <button type="button" className="btn ghost small" onClick={() => setRenaming(null)}>
                              取消
                            </button>
                          </>
                        ) : (
                          <>
                            {/* 只有协议明确支持 Key 登录时才提供改 Key；终端登录仍走 accounts.login。 */}
                            {keyed && keys && accountKeysSupported ? (
                              <button type="button" className="btn ghost small" disabled={accountBusy === accountKeyOf(account)} onClick={() => startRekey(account)}>
                                改 Key
                              </button>
                            ) : !account.signedIn && !keyed ? (
                              <button type="button" className="btn ghost small" disabled={accountBusy === accountKeyOf(account)} onClick={() => void signInAccount(account)}>
                                {accountBusy === accountKeyOf(account) ? '登录中…' : '登录'}
                              </button>
                            ) : null}
                            {!active ? (
                              <button type="button" className="btn ghost small" disabled={accountBusy === accountKeyOf(account)} onClick={() => void activate(account)}>
                                切换
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => {
                                setRenaming(accountKeyOf(account))
                                setRenameLabel(account.label ?? '')
                              }}
                            >
                              改名
                            </button>
                            {/* 默认账号是用户自己的配置目录，不允许删除。 */}
                            {account.id !== DEFAULT_ACCOUNT ? (
                              <button
                                type="button"
                                className="btn ghost small"
                                disabled={accountBusy === accountKeyOf(account)}
                                onClick={() => setConfirmAccount(accountKeyOf(account))}
                              >
                                删除
                              </button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                    <InlineStatus status={accountFeedback[accountKeyOf(account)]} />
                    {confirmAccount === accountKeyOf(account) ? (
                      <ConfirmBar
                        message={`删除账号「${account.label ?? account.email ?? account.id}」会清除它的登录凭据和本地目录，无法恢复；仍有会话在运行该账号时需要先停止。`}
                        details={[
                          `对象：${agentDescriptor(account.agent).label} · ${account.label ?? account.email ?? '默认账号'}（${account.id}）`,
                          `登录：${account.signedIn ? '已登录' : '未登录'}${account.email ? ` · ${account.email}` : ''}`,
                          `路径：${accountPath(account)}`,
                          `影响：登录凭据与本地账号目录一并删除${keyed ? '，API Key 同时失效' : ''}`
                        ].join('\n')}
                        confirmLabel="确认删除"
                        irreversible
                        busy={accountBusy === accountKeyOf(account)}
                        onConfirm={() => void removeAccount(account)}
                        onCancel={() => setConfirmAccount(null)}
                      />
                    ) : null}
                    {rekeying === accountKeyOf(account) && keys ? (
                      <div className="sr-form">
                        <select
                          value={rekeyEdition || keys.editions[0]?.id || ''}
                          aria-label={`${account.label ?? '账号'} 的 API Key 版本`}
                          onChange={(event) => setRekeyEdition(event.target.value)}
                        >
                          {keys.editions.map((edition) => (
                            <option key={edition.id} value={edition.id}>
                              {edition.label}
                            </option>
                          ))}
                        </select>
                        <input
                          className="real-input"
                          type="password"
                          autoComplete="new-password"
                          spellCheck={false}
                          autoFocus
                          value={rekeyApiKey}
                          placeholder="新的 API Key"
                          aria-label={`${account.label ?? '账号'} 的新 API Key`}
                          aria-invalid={rekeyApiKey.trim() ? undefined : true}
                          onChange={(event) => setRekeyApiKey(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== 'Escape') return
                            event.stopPropagation()
                            setRekeying(null)
                          }}
                        />
                        {!rekeyApiKey.trim() ? <p className="sr-field-hint">新的 API Key 必填</p> : null}
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={accountBusy === accountKeyOf(account) || !rekeyApiKey.trim()}
                          onClick={() => void saveRekey(account)}
                        >
                          保存
                        </button>
                        <button type="button" className="btn ghost small" onClick={() => setRekeying(null)}>
                          取消
                        </button>
                      </div>
                    ) : null}
                  </div>
                )
              })
            ) : (
              <p className="sr-note">没有可切换的账号。</p>
            )}
          </div>
          {ACCOUNT_AGENTS.length && (!addKeys?.only || accountKeysSupported) ? (
            <div className="sr-form">
              <select
                value={addAgent}
                aria-label="要添加账号的 Agent"
                onChange={(event) => {
                  const chosen = ACCOUNT_AGENTS.find((agent) => agent === event.target.value)
                  if (chosen) {
                    setAddAgent(chosen)
                    // 换 Agent 后站点、版本和 Key 都属于另一个服务，必须清空。
                    setAddSite('')
                    setAddEdition('')
                    setAddApiKey('')
                  }
                }}
              >
                {ACCOUNT_AGENTS.map((agent) => (
                  <option key={agent} value={agent}>
                    {agentDescriptor(agent).label}
                  </option>
                ))}
              </select>
              {addSites.length > 1 ? (
                <select value={addSiteValue} aria-label="登录站点" onChange={(event) => setAddSite(event.target.value)}>
                  {addSites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.label}
                    </option>
                  ))}
                </select>
              ) : null}
              <input
                className="real-input"
                value={addLabel}
                maxLength={60}
                placeholder="账号名称（可选）"
                aria-label="账号名称"
                onChange={(event) => setAddLabel(event.target.value)}
              />
              {addKeys && accountKeysSupported ? (
                <>
                  <select value={addKeyEdition} aria-label="API Key 版本" onChange={(event) => setAddEdition(event.target.value)}>
                    {addKeys.editions.map((edition) => (
                      <option key={edition.id} value={edition.id}>
                        {edition.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="real-input"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={addApiKey}
                    placeholder={addKeys.only ? 'API Key（必填）' : 'API Key（可选，填了直接登录）'}
                    aria-label="API Key"
                    aria-invalid={addKeys.only && !addApiKey.trim() ? true : undefined}
                    onChange={(event) => setAddApiKey(event.target.value)}
                  />
                  {addKeys.only && !addApiKey.trim() ? <p className="sr-field-hint">这个 Agent 只支持 API Key 登录，API Key 必填</p> : null}
                </>
              ) : null}
              <button
                type="button"
                className="btn small"
                disabled={accountBusy === 'add' || (Boolean(addKeys?.only) && !addApiKey.trim())}
                onClick={() => void addAccount()}
              >
                {accountBusy === 'add' ? '添加中…' : '添加账号'}
              </button>
              <InlineStatus status={addStatus} />
            </div>
          ) : addKeys?.only ? (
            <p className="sr-note">这个 Agent 只支持 API Key 登录，当前 core 不支持该功能。</p>
          ) : null}
        </>
      ) : accountsError ? (
        <LoadError message={`读取账号失败：${accountsError}`} busy={loading} onRetry={() => void load()} />
      ) : loading ? (
        <CardSkeleton rows={3} label="正在读取账号…" />
      ) : (
        <p className="sr-note">当前 core 不支持账号管理。</p>
      )
    },
    {
      id: CARD_PROVIDERS.id,
      content: !rpc.features.includes('model-providers') ? (
        <p className="sr-note">当前 core 不支持模型 Provider。</p>
      ) : loading && providers.length === 0 ? (
        <CardSkeleton rows={3} label="正在读取 Provider…" />
      ) : providersError && providers.length === 0 ? (
        <LoadError
          message={`读取 Provider 失败：${providersError}`}
          busy={loading}
          onRetry={() => void load()}
        />
      ) : providers.length === 0 ? (
        <p className="sr-note">还没有配置 Provider。请先在经典设置里添加并填写密钥。</p>
      ) : (
        <>
          {providersError ? (
            <LoadError
              message={`刷新 Provider 失败：${providersError}`}
              busy={loading}
              onRetry={() => void load()}
            />
          ) : null}
          <div className="sr-list">
            {providers.map((provider) => (
              <div className="sr-stack" key={provider.id}>
                {/* 搜索深链锚点：与 settings-search.ts 的 settingsProviderAnchor 一致。 */}
                <div className="sr-list-row" id={settingsProviderAnchor(provider.id)}>
                  <div className="sr-list-main">
                    <span className="sr-list-title">{provider.name}</span>
                    <span className="sr-list-meta">
                      默认模型 {provider.defaultModel} · 服务 {provider.agents.length} 个 Agent
                    </span>
                  </div>
                  <div className="sr-list-side">
                    <Badge tone={provider.hasKey ? 'ok' : 'warn'}>{provider.hasKey ? '已配置密钥' : '未配置密钥'}</Badge>
                  </div>
                </div>
                <div className="sr-checks" role="group" aria-label={`${provider.name} 服务的 Agent`}>
                  {PROVIDER_AGENTS.map((agent) => {
                    const servable = providerWireFor(provider, agent) !== null
                    return (
                      <label
                        key={agent}
                        className="sr-check"
                        title={servable ? undefined : `${agentDescriptor(agent).label} 的接口类型不受这个 Provider 支持`}
                      >
                        <input
                          type="checkbox"
                          checked={servable && provider.agents.includes(agent)}
                          disabled={!provider.hasKey || !servable || providerBusy === provider.id}
                          onChange={(event) => void setProviderAgent(provider, agent, event.target.checked)}
                        />
                        {agentDescriptor(agent).label}
                      </label>
                    )
                  })}
                </div>
                <InlineStatus status={providerFeedback[provider.id]} />
              </div>
            ))}
          </div>
          <div className="sr-defaults">
            <span className="sr-subheading">新会话默认 Provider</span>
            {PROVIDER_AGENTS.map((agent) => {
              const value = defaultProviders[agent] ?? ''
              const serving = providers.filter((provider) => provider.hasKey && providerEndpoint(provider, agent) !== null)
              const missing = Boolean(value && !serving.some((provider) => provider.id === value))
              return (
                <label key={agent} className="sr-default-row">
                  <span>{agentDescriptor(agent).label}</span>
                  <select value={value} aria-label={`${agentDescriptor(agent).label} 的默认 Provider`} onChange={(event) => chooseDefaultProvider(agent, event.target.value)}>
                    <option value="">本机账号</option>
                    {missing ? (
                      <option value={value} disabled>
                        已不可用
                      </option>
                    ) : null}
                    {serving.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.name}
                      </option>
                    ))}
                  </select>
                </label>
              )
            })}
          </div>
          <InlineStatus status={defaultStatus} />
          <p className="sr-note">默认 Provider 只影响新建会话；会话内的切换由 core 保存，不在本地另存模型状态。</p>
        </>
      )
    },
    {
      id: CARD_PERMISSION.id,
      content: permissionLoading ? (
        <CardSkeleton rows={1} label="正在读取默认权限…" />
      ) : (
        <>
          {permissionLoadError ? (
            <LoadError
              message={`读取默认权限失败：${permissionLoadError}`}
              busy={permissionLoading}
              onRetry={() => void loadDefaultPermission()}
            />
          ) : null}
          <div className="sr-default-row" id="settings-row-default-permission">
            <span>新会话默认权限</span>
            <FieldSelect
              value={defaultPermission ?? ''}
              options={PERMISSION_SELECT_OPTIONS}
              ariaLabel="新会话默认权限"
              disabled={Boolean(permissionLoadError)}
              busy={permissionBusy}
              onChange={(value) => void chooseDefaultPermission(value)}
            />
          </div>
          <InlineStatus status={permissionStatus} />
          <p className="sr-note">
            这只决定之后新建的普通会话。输入框输入 <code>/plan</code> 只让这一条消息使用规划模式，结束后恢复原权限。
          </p>
          <div className="sr-default-row" id="settings-row-title-naming">
            <span>会话标题生成</span>
            <FieldSelect
              value={titleNaming}
              options={[
                { value: 'off', label: '关闭（截取第一条消息）' },
                { value: 'first', label: '第一次回复后概括' },
                { value: 'latest', label: '每轮后按最新消息更新' }
              ]}
              ariaLabel="会话标题生成"
              disabled={Boolean(permissionLoadError)}
              busy={titleNamingBusy}
              onChange={(value) => void chooseTitleNaming(value as TitleNaming)}
            />
          </div>
          <InlineStatus status={titleNamingStatus} />
          <p className="sr-note">
            开启后用这个会话的 Agent 小模型概括用户消息，只改自动生成的标题；手动改过的标题、任务、群聊和例程会话不会被自动改名。
          </p>
          {mcpGatewaySupported ? (
            <>
              <div className="sr-default-row" id="settings-row-mcp-tools">
                <span>MCP 工具列表</span>
                <FieldSelect
                  value={mcpToolExposure}
                  options={[
                    { value: 'auto', label: '按需显示（推荐）' },
                    { value: 'full', label: '全部直接列出' }
                  ]}
                  ariaLabel="MCP 工具列表"
                  disabled={Boolean(permissionLoadError)}
                  busy={mcpToolExposureBusy}
                  onChange={(value) => void chooseMcpToolExposure(value as 'auto' | 'full')}
                />
              </div>
              <InlineStatus status={mcpToolExposureStatus} />
              <p className="sr-note">
                按需显示时，常用工具直接列出；本机桌面控制、Assay 界面操作、管理配置、历史、书签、图片视频、PR 和浏览器高级操作通过 tool_search / tool_call 调用，减少每次请求的工具定义。改动在 Agent 下次启动时生效。
              </p>
            </>
          ) : null}
        </>
      )
    },
    {
      id: CARD_TRANSLATION.id,
      content: (
        <>
          {!rpc.features.includes('translate') ? (
            <p className="sr-note">当前 core 版本不支持回复翻译。</p>
          ) : null}
          <SettingRow
            id="translate-to"
            label="翻译目标语言"
            description="回复和计划不是这种语言时显示翻译按钮，也可从原文切回译文。"
            control={
              <FieldSelect
                value={translateTo}
                options={TRANSLATE_LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }))}
                ariaLabel="翻译目标语言"
                onChange={(value) => {
                  const next = TRANSLATE_LANGUAGES.find((language) => language === value)
                  if (next) setTranslationPreference('translateTo', next)
                }}
              />
            }
          />
          <SettingRow
            id="auto-translate"
            label="自动翻译"
            description="开启后，回复和计划出现在屏幕上时自动翻译；可随时切回原文。"
            control={
              <Switch
                checked={autoTranslate}
                label="自动翻译"
                onChange={(next) => setTranslationPreference('autoTranslate', next)}
              />
            }
          />
          <p className="sr-note">
            翻译由会话 Agent 的轻量模型完成，不进入会话上下文，但会计入用量。目标语言与自动翻译沿用旧版设置。
          </p>
        </>
      )
    },
    {
      id: CARD_COMPACTION.id,
      content: !compactionSupported ? (
        <p className="sr-note">当前 core 不支持后台压缩设置。</p>
      ) : (
        <>
          <SettingRow
            id="background-compaction"
            label="后台压缩"
            description="Claude Code、Codex、OpenCode 工作中提前准备上下文摘要；Pi 暂未接入。默认关闭，避免提前消耗额度。"
            control={
              <Switch
                checked={compaction}
                disabled={compactionBusy}
                label="后台压缩"
                onChange={(next) => void chooseBackgroundCompaction(next)}
              />
            }
          />
          <InlineStatus status={compactionStatus} />
          <p className="sr-note">开启后会在 Agent 工作时额外调用模型预生成摘要，可能消耗更多额度；空闲会话会在下次发消息时按新设置重新启动。</p>
        </>
      )
    }
  ]

  const refresh = (
    <button type="button" className="btn ghost small" disabled={loading} onClick={() => void load(true)}>
      {loading ? '刷新中…' : '刷新'}
    </button>
  )

  const readyAgents = statuses.filter((status) => status.availability === 'current' || status.availability === 'managed').length
  const defaultPermissionLabel =
    PERMISSION_SELECT_OPTIONS.find((option) => option.value === (defaultPermission ?? ''))?.label ?? '跟随 Agent 默认'

  // CLI 与 Provider 共用同一次刷新；账号列表也会跟着 core 推送更新。
  return (
    <>
      {!query ? (
        <div className="sr-overview-strip" aria-label="Agent 概览">
          <div className="sr-overview-cell">
            <span>已就绪 Agent</span>
            <strong>{readyAgents}<small> / {AGENT_KINDS.length}</small></strong>
          </div>
          <div className="sr-overview-cell">
            <span>模型服务商</span>
            <strong>{providers.length}</strong>
          </div>
          <div className="sr-overview-cell">
            <span>新会话默认权限</span>
            <strong>{defaultPermissionLabel}</strong>
          </div>
        </div>
      ) : null}
      <CategoryCards
        categoryId="agent"
        query={query}
        cards={cards}
        actionsById={{ [CARD_AGENT_CLI.id]: refresh, [CARD_PROVIDERS.id]: refresh }}
      />
    </>
  )
}

function ExtensionsCategory({ rpc, query }: { rpc: RpcConnection; query: string }) {
  const notify = useShell((state) => state.notify)
  const [loading, setLoading] = useState(true)
  const [mcpLoadError, setMcpLoadError] = useState<string | null>(null)
  const [skillLoadError, setSkillLoadError] = useState<string | null>(null)
  const mcpSupported = rpc.features.includes('mcp-servers')
  const skillsSupported = rpc.features.includes('skills-library')
  const skillsActivationSupported = rpc.features.includes('skills-activation')
  const skillsLocalSupported = rpc.features.includes('skills-local')
  const [mcpServers, setMcpServers] = useState<McpServer[]>([])
  const [mcpAdding, setMcpAdding] = useState(false)
  // 非空表示表单正在编辑这个服务器；保存时作为 previousName，让 core 迁移已保存的密钥。
  const [mcpEditing, setMcpEditing] = useState<string | null>(null)
  const [mcpName, setMcpName] = useState('')
  const [mcpKind, setMcpKind] = useState<'stdio' | 'http'>('stdio')
  const [mcpCommand, setMcpCommand] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpArgs, setMcpArgs] = useState('')
  const [mcpCwd, setMcpCwd] = useState('')
  const [mcpEnv, setMcpEnv] = useState('')
  const [mcpHeaders, setMcpHeaders] = useState('')
  const [mcpFormStatus, setMcpFormStatus] = useState<WriteStatus | null>(null)
  const [mcpRowFeedback, setMcpRowFeedback] = useState<Record<string, WriteStatus>>({})
  const [mcpListStatus, setMcpListStatus] = useState<WriteStatus | null>(null)
  const [mcpBusy, setMcpBusy] = useState<string | null>(null)
  const [confirmMcp, setConfirmMcp] = useState<string | null>(null)
  // 探针结果按服务器保存：连接状态、工具数、失败原因和 stderr 都留在行内。
  const [mcpProbes, setMcpProbes] = useState<Record<string, McpProbeView>>({})
  const [mcpProbeBusy, setMcpProbeBusy] = useState<string | null>(null)
  // MCP 配置只在 Agent 启动时下发；改过之后标记“待重启”，避免用户以为运行中的 Agent 已换配置。
  const [mcpRestart, setMcpRestart] = useState<Record<string, true>>({})
  const [skills, setSkills] = useState<SkillRepo[]>([])
  const [extSection, setExtSection] = useState<'mcp' | 'skills' | 'plugins'>('mcp')
  // 展开某个仓库的技能清单，逐项启用；同一时间只展开一个，保持卡片紧凑。
  const [skillOpen, setSkillOpen] = useState<string | null>(null)
  const [skillUrl, setSkillUrl] = useState('')
  const [skillFormStatus, setSkillFormStatus] = useState<WriteStatus | null>(null)
  const [skillFeedback, setSkillFeedback] = useState<Record<string, WriteStatus>>({})
  const [skillBusy, setSkillBusy] = useState<string | null>(null)
  const [confirmSkill, setConfirmSkill] = useState<string | null>(null)
  const [confirmRollback, setConfirmRollback] = useState<string | null>(null)
  const [readmeOpen, setReadmeOpen] = useState<string | null>(null)
  const [readmeText, setReadmeText] = useState<Record<string, string | null>>({})
  const [readmeError, setReadmeError] = useState<Record<string, string>>({})
  const [readmeBusy, setReadmeBusy] = useState<string | null>(null)
  // 用户自己的技能目录只读展示；core 每次读取都重新扫描，所以“刷新”就是再调一次。
  const [localSkills, setLocalSkills] = useState<LocalSkillFolder[] | null>(null)
  const [localSkillsError, setLocalSkillsError] = useState<string | null>(null)
  const [localSkillsLoading, setLocalSkillsLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    // 不支持的能力不请求，也不把“能力缺失”显示成读取失败。
    if (mcpSupported) setMcpLoadError(null)
    if (skillsSupported) setSkillLoadError(null)
    try {
      // 分别保留 MCP 与技能的读取错误，某一份失败时另一份仍能正常显示。
      const [mcp, skillList] = await Promise.all([
        mcpSupported
          ? rpc.call('mcpServers.list', {}).catch((reason: unknown) => {
              setMcpLoadError(errorText(reason))
              return []
            })
          : Promise.resolve([]),
        skillsSupported
          ? rpc.call('skills.list', {}).catch((reason: unknown) => {
              setSkillLoadError(errorText(reason))
              return []
            })
          : Promise.resolve([])
      ])
      if (mcpSupported) setMcpServers(mcp)
      if (skillsSupported) setSkills(skillList)
    } catch (reason) {
      const message = errorText(reason)
      if (mcpSupported) setMcpLoadError(message)
      if (skillsSupported) setSkillLoadError(message)
    } finally {
      setLoading(false)
    }
  }, [rpc, mcpSupported, skillsSupported])

  const loadLocalSkills = useCallback(async () => {
    if (!skillsLocalSupported) {
      setLocalSkills([])
      return
    }
    setLocalSkillsLoading(true)
    setLocalSkillsError(null)
    try {
      setLocalSkills(await rpc.call('skills.local', {}))
    } catch (reason) {
      setLocalSkills([])
      setLocalSkillsError(errorText(reason))
    } finally {
      setLocalSkillsLoading(false)
    }
  }, [rpc, skillsLocalSupported])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    void loadLocalSkills()
  }, [loadLocalSkills])

  useEffect(() => {
    const unsubscribes: Array<() => void> = []
    if (mcpSupported) unsubscribes.push(rpc.on('mcpServers.changed', ({ servers }) => setMcpServers(servers)))
    if (skillsSupported) unsubscribes.push(rpc.on('skills.changed', ({ repos }) => setSkills(repos)))
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe()
    }
  }, [rpc, mcpSupported, skillsSupported])

  // 当前表单值组装成草稿；编辑时沿用原服务器的启用状态和 Agent 范围，避免只改命令却把它重置。
  const currentMcpDraft = (previousName: string | null): McpDraft => {
    const existing = previousName ? mcpServers.find((each) => each.name === previousName) : undefined
    return {
      previousName,
      name: mcpName,
      kind: mcpKind,
      command: mcpCommand,
      args: mcpArgs,
      cwd: mcpCwd,
      url: mcpUrl,
      env: mcpEnv,
      headers: mcpHeaders,
      enabled: existing?.enabled ?? true,
      agents: existing?.agents ?? [...AGENT_KINDS]
    }
  }

  const resetMcpForm = () => {
    setMcpAdding(false)
    setMcpEditing(null)
    setMcpName('')
    setMcpCommand('')
    setMcpUrl('')
    setMcpArgs('')
    setMcpCwd('')
    setMcpEnv('')
    setMcpHeaders('')
    setMcpFormStatus(null)
  }

  const startMcpEdit = (server: McpServer) => {
    const draft = mcpDraftFromServer(server)
    setMcpEditing(server.name)
    setMcpAdding(true)
    setMcpName(draft.name)
    setMcpKind(draft.kind)
    setMcpCommand(draft.command)
    setMcpUrl(draft.url)
    setMcpArgs(draft.args)
    setMcpCwd(draft.cwd)
    setMcpEnv(draft.env)
    setMcpHeaders(draft.headers)
    setMcpFormStatus(null)
  }

  // 配置改完后标记待重启：MCP 只在 Agent 启动时下发，运行中的会话不会即时换服务器。
  const markMcpRestart = (name: string, previousName: string | null) => {
    setMcpRestart((current) => {
      const next = { ...current }
      if (previousName && previousName !== name) delete next[previousName]
      next[name] = true
      return next
    })
    setMcpProbes((current) => {
      const next = { ...current }
      delete next[name]
      if (previousName && previousName !== name) delete next[previousName]
      return next
    })
  }

  const saveMcp = async () => {
    const previousName = mcpEditing
    const draft = currentMcpDraft(previousName)
    const problem = mcpDraftProblem(draft)
    if (problem) {
      setMcpFormStatus({ tone: 'error', message: problem })
      return
    }
    setMcpBusy('save')
    setMcpFormStatus({ tone: 'busy', message: previousName ? '正在保存 MCP 服务器…' : '正在添加 MCP 服务器…' })
    try {
      const server = await rpc.call('mcpServers.save', mcpSaveInput(draft))
      setMcpServers((current) => mergeMcpServer(current, server, previousName))
      markMcpRestart(server.name, previousName)
      resetMcpForm()
      setMcpListStatus({
        tone: 'ok',
        message: previousName ? `已保存 MCP 服务器 ${server.name}；重启 Agent 后生效` : `已添加 MCP 服务器 ${server.name}；重启 Agent 后生效`
      })
      notify(`已保存 MCP 服务器 ${server.name}`)
    } catch (reason) {
      setMcpFormStatus(failStatus(reason, previousName ? '保存 MCP 服务器失败' : '添加 MCP 服务器失败'))
    } finally {
      setMcpBusy(null)
    }
  }

  const removeMcp = async (name: string) => {
    setMcpBusy(name)
    setMcpRowFeedback((current) => withWriteStatus(current, name, { tone: 'busy', message: '正在删除…' }))
    try {
      await rpc.call('mcpServers.remove', { name })
      setMcpServers((current) => current.filter((each) => each.name !== name))
      setMcpProbes((current) => {
        const next = { ...current }
        delete next[name]
        return next
      })
      setMcpRestart((current) => {
        const next = { ...current }
        delete next[name]
        return next
      })
      setMcpRowFeedback((current) => withWriteStatus(current, name, null))
      setConfirmMcp(null)
      setMcpListStatus({ tone: 'ok', message: `已删除 MCP 服务器 ${name}` })
    } catch (reason) {
      setMcpRowFeedback((current) => withWriteStatus(current, name, failStatus(reason, '删除失败')))
    } finally {
      setMcpBusy(null)
    }
  }

  const setMcpEnabled = async (server: McpServer, enabled: boolean) => {
    setMcpBusy(server.name)
    setMcpRowFeedback((current) =>
      withWriteStatus(current, server.name, { tone: 'busy', message: enabled ? '正在启用…' : '正在停用…' })
    )
    try {
      const next = await rpc.call('mcpServers.setEnabled', { name: server.name, enabled })
      setMcpServers((current) => current.map((each) => (each.name === next.name ? next : each)))
      markMcpRestart(next.name, server.name)
      setMcpRowFeedback((current) =>
        withWriteStatus(current, server.name, {
          tone: 'ok',
          message: next.enabled ? '已启用；重启 Agent 后生效' : '已停用；重启 Agent 后生效'
        })
      )
    } catch (reason) {
      setMcpRowFeedback((current) => withWriteStatus(current, server.name, failStatus(reason, '更新失败')))
    } finally {
      setMcpBusy(null)
    }
  }

  // 探针会真的启动进程或发 HTTP 请求，可能接近一分钟；期间只允许一个检测，按钮显示进行中。
  const probeMcp = async (server: McpServer) => {
    if (mcpProbeBusy) return
    setMcpProbeBusy(server.name)
    setMcpProbes((current) => ({ ...current, [server.name]: { state: 'probing' } }))
    try {
      const probe = await rpc.call('mcpServers.probe', { name: server.name })
      setMcpProbes((current) => ({ ...current, [server.name]: mcpProbeView(probe) }))
    } catch (reason) {
      setMcpProbes((current) => ({
        ...current,
        [server.name]: { state: 'error', error: errorText(reason), stderr: null, at: Date.now() }
      }))
    } finally {
      setMcpProbeBusy(null)
    }
  }

  const refreshAll = () => {
    void load()
    void loadLocalSkills()
  }

  const installSkill = async () => {
    const url = skillUrl.trim()
    const problem = urlProblem(url, true)
    if (problem) {
      setSkillFormStatus({ tone: 'error', message: problem })
      return
    }
    setSkillBusy('install')
    setSkillFormStatus({ tone: 'busy', message: '正在安装技能仓库…' })
    try {
      const repo = await rpc.call('skills.install', { url })
      setSkills((current) => [...current.filter((each) => each.id !== repo.id), repo])
      setSkillUrl('')
      setSkillFormStatus({ tone: 'ok', message: '技能仓库已安装' })
      notify('技能仓库已安装')
    } catch (reason) {
      setSkillFormStatus(failStatus(reason, '安装失败'))
    } finally {
      setSkillBusy(null)
    }
  }

  const loadReadme = async (id: string) => {
    setReadmeBusy(id)
    setReadmeError((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    try {
      const readme = await rpc.call('skills.readme', { id })
      setReadmeText((current) => ({ ...current, [id]: readme.text }))
    } catch (reason) {
      setReadmeError((current) => ({ ...current, [id]: errorText(reason) }))
      setReadmeText((current) => ({ ...current, [id]: null }))
    } finally {
      setReadmeBusy(null)
    }
  }

  // 展开/收起 README；同一时间只展开一个，首次展开才请求正文。
  const toggleReadme = (id: string) => {
    if (readmeOpen === id) {
      setReadmeOpen(null)
      return
    }
    setReadmeOpen(id)
    if (!(id in readmeText)) void loadReadme(id)
  }

  // 更新或回滚会换到新的 commit，缓存的 README 必须失效并在展开时重新读取。
  const invalidateReadme = (id: string) => {
    setReadmeText((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setReadmeError((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    if (readmeOpen === id) void loadReadme(id)
  }

  const updateSkill = async (repo: SkillRepo) => {
    setSkillBusy(repo.id)
    setSkillFeedback((current) => withWriteStatus(current, repo.id, { tone: 'busy', message: '正在检查更新…' }))
    try {
      const check = await rpc.call('skills.checkUpdate', { id: repo.id })
      if (check.behind === 0) {
        setSkillFeedback((current) => withWriteStatus(current, repo.id, { tone: 'ok', message: '已是最新' }))
        notify('已是最新')
        return
      }
      setSkillFeedback((current) => withWriteStatus(current, repo.id, { tone: 'busy', message: '正在更新…' }))
      const next = await rpc.call('skills.update', { id: repo.id, commit: check.latest })
      setSkills((current) => current.map((each) => (each.id === next.id ? next : each)))
      invalidateReadme(next.id)
      setSkillFeedback((current) =>
        withWriteStatus(current, next.id, { tone: 'ok', message: `已更新到 ${shortCommit(check.latest)}` })
      )
      notify(`已更新 ${skillSourceLabel(next)}`)
    } catch (reason) {
      setSkillFeedback((current) => withWriteStatus(current, repo.id, failStatus(reason, '更新失败')))
    } finally {
      setSkillBusy(null)
    }
  }

  const rollbackSkill = async (repo: SkillRepo) => {
    setSkillBusy(repo.id)
    setSkillFeedback((current) => withWriteStatus(current, repo.id, { tone: 'busy', message: '正在回滚…' }))
    try {
      const next = await rpc.call('skills.rollback', { id: repo.id })
      setSkills((current) => current.map((each) => (each.id === next.id ? next : each)))
      invalidateReadme(next.id)
      setConfirmRollback(null)
      setSkillFeedback((current) => withWriteStatus(current, next.id, { tone: 'ok', message: '已回滚到上一个版本' }))
    } catch (reason) {
      setSkillFeedback((current) => withWriteStatus(current, repo.id, failStatus(reason, '回滚失败')))
    } finally {
      setSkillBusy(null)
    }
  }

  const removeSkill = async (id: string) => {
    setSkillBusy(id)
    setSkillFeedback((current) => withWriteStatus(current, id, { tone: 'busy', message: '正在移除…' }))
    try {
      await rpc.call('skills.remove', { id })
      setSkills((current) => current.filter((each) => each.id !== id))
      setConfirmSkill(null)
      setSkillFeedback((current) => withWriteStatus(current, id, null))
    } catch (reason) {
      setSkillFeedback((current) => withWriteStatus(current, id, failStatus(reason, '移除失败')))
    } finally {
      setSkillBusy(null)
    }
  }

  // 启用/停用只改 core 的激活策略；Agent 在下次启动时才拿到新的技能包。
  const saveSkillActivation = async (repo: SkillRepo, activation: SkillActivation) => {
    if (!skillsActivationSupported || skillBusy) return
    setSkillBusy(repo.id)
    setSkillFeedback((current) => withWriteStatus(current, repo.id, { tone: 'busy', message: '正在保存启用状态…' }))
    try {
      const next = await rpc.call('skills.setActivation', { id: repo.id, activation })
      setSkills((current) => current.map((each) => (each.id === next.id ? next : each)))
      setSkillFeedback((current) =>
        withWriteStatus(current, next.id, { tone: 'ok', message: '启用状态已保存；重启 Agent 后生效' })
      )
    } catch (reason) {
      setSkillFeedback((current) => withWriteStatus(current, repo.id, failStatus(reason, '保存启用状态失败')))
    } finally {
      setSkillBusy(null)
    }
  }

  const toggleSkillRepo = (repo: SkillRepo, enabled: boolean) => {
    void saveSkillActivation(repo, skillActivationAfterRepo(repo, enabled))
  }

  const toggleSkill = (repo: SkillRepo, name: string, enabled: boolean) => {
    void saveSkillActivation(repo, skillActivationAfterSkill(repo, name, enabled))
  }

  const mcpNameError = mcpNameProblem(mcpName)
  const mcpTransportError =
    mcpKind === 'stdio' ? commandProblem(mcpCommand) ?? absolutePathProblem(mcpCwd) : urlProblem(mcpUrl, false)
  const mcpSecretProblem =
    mcpKind === 'stdio'
      ? parseMcpSecretLines(mcpEnv, '=', mcpEditing !== null).problem
      : parseMcpSecretLines(mcpHeaders, ':', mcpEditing !== null).problem
  const mcpFormInvalid = Boolean(mcpDraftProblem(currentMcpDraft(mcpEditing)))
  const skillUrlError = urlProblem(skillUrl, true)
  const hasMcpRestart = Object.keys(mcpRestart).length > 0

  const cards: readonly CardContent[] = [
    {
      id: CARD_MCP.id,
      content: (
        <>
          {!mcpSupported ? (
            <p className="sr-note">当前 core 不支持 MCP 服务器设置。升级 core 后可以在这里添加、编辑和检测服务器。</p>
          ) : (
            <>
              {loading && mcpServers.length === 0 ? <CardSkeleton rows={3} label="正在读取 MCP 服务器…" /> : null}
              {mcpLoadError ? (
                <LoadError
                  message={`读取 MCP 服务器失败：${mcpLoadError}`}
                  busy={loading}
                  onRetry={() => void load()}
                />
              ) : null}
              <InlineStatus status={mcpListStatus} />
              {hasMcpRestart ? (
                <p className="sr-note" role="status">
                  MCP 配置只在 Agent 启动时下发；运行中的 Agent 需要重启后才会使用新配置。
                </p>
              ) : null}
              {mcpAdding ? (
                <div className="sr-form">
                  <p className="sr-note">
                    {mcpEditing
                      ? `正在编辑 ${mcpEditing}。密钥行留空表示保留已保存的值；删除整行则移除该项。`
                      : '新增服务器默认启用并交给全部 Agent；保存后重启 Agent 生效。'}
                  </p>
                  <input
                    className="real-input"
                    value={mcpName}
                    aria-invalid={mcpNameError ? true : undefined}
                    onChange={(event) => setMcpName(event.target.value)}
                    placeholder="名称，如 github"
                  />
                  {mcpNameError ? (
                    <p className={`sr-field-hint${mcpName.trim() ? ' error' : ''}`}>{mcpNameError}</p>
                  ) : null}
                  <select
                    value={mcpKind}
                    onChange={(event) => setMcpKind(event.target.value === 'http' ? 'http' : 'stdio')}
                    aria-label="传输方式"
                  >
                    <option value="stdio">stdio</option>
                    <option value="http">HTTP</option>
                  </select>
                  {mcpKind === 'stdio' ? (
                    <>
                      <input
                        className="real-input"
                        value={mcpCommand}
                        aria-invalid={mcpTransportError ? true : undefined}
                        onChange={(event) => setMcpCommand(event.target.value)}
                        placeholder="命令，如 npx"
                      />
                      <input
                        className="real-input"
                        value={mcpArgs}
                        onChange={(event) => setMcpArgs(event.target.value)}
                        placeholder="参数，空格分隔；含空格的参数用引号"
                      />
                      <input
                        className="real-input"
                        value={mcpCwd}
                        aria-invalid={absolutePathProblem(mcpCwd) ? true : undefined}
                        onChange={(event) => setMcpCwd(event.target.value)}
                        placeholder="工作目录（可选，必须是绝对路径）"
                      />
                      <AutoGrowTextarea
                        className="real-input"
                        rows={2}
                        value={mcpEnv}
                        aria-invalid={mcpSecretProblem ? true : undefined}
                        onChange={(event) => setMcpEnv(event.target.value)}
                        placeholder="环境变量，每行 KEY=value"
                      />
                    </>
                  ) : (
                    <>
                      <input
                        className="real-input"
                        value={mcpUrl}
                        aria-invalid={mcpTransportError ? true : undefined}
                        onChange={(event) => setMcpUrl(event.target.value)}
                        placeholder="https://…"
                      />
                      <AutoGrowTextarea
                        className="real-input"
                        rows={2}
                        value={mcpHeaders}
                        aria-invalid={mcpSecretProblem ? true : undefined}
                        onChange={(event) => setMcpHeaders(event.target.value)}
                        placeholder="请求头，每行 Name: value"
                      />
                    </>
                  )}
                  {mcpTransportError ? <p className="sr-field-hint error">{mcpTransportError}</p> : null}
                  {mcpSecretProblem ? <p className="sr-field-hint error">{mcpSecretProblem}</p> : null}
                  <div className="sr-ext-actions">
                    <button
                      type="button"
                      className="btn small primary"
                      disabled={mcpBusy === 'save' || mcpFormInvalid}
                      onClick={() => void saveMcp()}
                    >
                      {mcpBusy === 'save' ? '保存中…' : mcpEditing ? '保存' : '添加'}
                    </button>
                    <button type="button" className="btn ghost small" disabled={mcpBusy === 'save'} onClick={resetMcpForm}>
                      取消
                    </button>
                  </div>
                  <InlineStatus status={mcpFormStatus} />
                </div>
              ) : null}
              {mcpServers.length ? (
                <div className="sr-list">
                  {mcpServers.map((server) => {
                    const probe = mcpProbes[server.name] ?? { state: 'unknown' as const }
                    const rowBusy = mcpBusy === 'save' || mcpBusy === server.name || mcpProbeBusy === server.name
                    const transport =
                      server.transport.type === 'stdio'
                        ? `stdio · ${server.transport.command}`
                        : `HTTP · ${server.transport.url}`
                    const agents =
                      server.agents.map((agent) => agentDescriptor(agent).label).join('、') || '未分配给任何 Agent'
                    return (
                      <div className="sr-stack" key={server.name}>
                        {/* 搜索深链锚点：与 settings-search.ts 的 settingsMcpAnchor 一致。 */}
                        <div className="sr-list-row" id={settingsMcpAnchor(server.name)}>
                          <div className="sr-list-main">
                            <span className="sr-list-title mono">{server.name}</span>
                            <span className="sr-list-meta" title={transport}>{transport}</span>
                            <span className="sr-list-meta">
                              服务 {agents}
                            </span>
                            <span className="sr-ext-badges">
                              <Badge tone={server.enabled ? 'ok' : 'neutral'}>{server.enabled ? '已启用' : '已停用'}</Badge>
                              <Badge tone={mcpProbeTone(probe)}>{mcpProbeLabel(probe)}</Badge>
                              {mcpRestart[server.name] ? <Badge tone="warn">待重启</Badge> : null}
                            </span>
                          </div>
                          <div className="sr-list-side">
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={mcpProbeBusy !== null || rowBusy}
                              onClick={() => void probeMcp(server)}
                            >
                              {probe.state === 'probing' ? '检测中…' : '检测连接'}
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={mcpBusy === 'save' || rowBusy}
                              onClick={() => (mcpEditing === server.name ? resetMcpForm() : startMcpEdit(server))}
                            >
                              {mcpEditing === server.name ? '取消编辑' : '编辑'}
                            </button>
                            <Switch
                              checked={server.enabled}
                              disabled={rowBusy}
                              label={`启用 ${server.name}`}
                              onChange={(next) => void setMcpEnabled(server, next)}
                            />
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={rowBusy}
                              onClick={() => setConfirmMcp(server.name)}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                        <InlineStatus status={mcpRowFeedback[server.name]} />
                        {probe.state === 'ok' ? (
                          <p className="sr-note">连接正常，服务器列出了 {probe.tools} 个工具。</p>
                        ) : null}
                        {probe.state === 'auth' || probe.state === 'error' ? (
                          <div className="sr-probe-detail" role="alert">
                            <p className="sr-error">
                              {probe.state === 'auth' ? '服务器要求登录或授权：' : '连接失败：'}
                              {probe.error}
                            </p>
                            {probe.stderr ? <pre className="sr-probe-stderr">{probe.stderr}</pre> : null}
                            {probe.state === 'auth' ? (
                              <p className="sr-note">补好环境变量或请求头后重新保存并检测；Assay 不会代替服务器完成登录。</p>
                            ) : null}
                          </div>
                        ) : null}
                        {confirmMcp === server.name ? (
                          <ConfirmBar
                            message={`删除 MCP 服务器「${server.name}」后，所有 Agent 都不再使用它，已保存的环境变量或请求头会一并删除，无法恢复。`}
                            details={mcpDetails(server)}
                            confirmLabel="确认删除"
                            irreversible
                            busy={rowBusy}
                            onConfirm={() => void removeMcp(server.name)}
                            onCancel={() => setConfirmMcp(null)}
                          />
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ) : !loading && !mcpLoadError ? (
                <p className="sr-note">没有配置 MCP 服务器。</p>
              ) : null}
            </>
          )}
        </>
      )
    },
    {
      id: CARD_SKILLS.id,
      content: (
        <>
          {!skillsSupported ? (
            <p className="sr-note">当前 core 不支持技能库。升级 core 后可以在这里安装、启用和移除技能仓库。</p>
          ) : (
            <>
              {loading && skills.length === 0 ? <CardSkeleton rows={3} label="正在读取技能…" /> : null}
              {skillLoadError ? (
                <LoadError
                  message={`读取技能失败：${skillLoadError}`}
                  busy={loading}
                  onRetry={() => void load()}
                />
              ) : null}
              <div className="sr-form">
                <input
                  className="real-input"
                  value={skillUrl}
                  aria-invalid={skillUrlError ? true : undefined}
                  onChange={(event) => setSkillUrl(event.target.value)}
                  placeholder="技能仓库地址（必填），如 https://github.com/…"
                />
                {skillUrlError ? (
                  <p className={`sr-field-hint${skillUrl.trim() ? ' error' : ''}`}>{skillUrlError}</p>
                ) : null}
                <button
                  type="button"
                  className="btn small primary"
                  disabled={skillBusy === 'install' || Boolean(skillUrlError)}
                  onClick={() => void installSkill()}
                >
                  {skillBusy === 'install' ? '安装中…' : '安装'}
                </button>
                <InlineStatus status={skillFormStatus} />
              </div>
              {skills.length ? (
                <div className="sr-list">
                  {skills.map((repo) => {
                    const active = activatedSkillNamesOf(repo)
                    const usable = repo.skills.filter((skill) => skill.problem === null).length
                    const broken = repo.skills.length - usable
                    const enabled = skillRepoEnabled(repo)
                    const readOnly = !skillsActivationSupported
                    return (
                      <div className="sr-stack" key={repo.id}>
                        {/* 搜索深链锚点：动态技能行生成搜索文档后可直接跳到这里。 */}
                        <div className="sr-list-row" id={settingsSkillAnchor(repo.id)}>
                          <div className="sr-list-main">
                            <span className="sr-list-title" title={repo.url}>
                              {skillSourceLabel(repo)}
                            </span>
                            <span className="sr-list-meta" title={repo.url}>{repo.url}</span>
                            <span className="sr-list-meta" title={skillClonePath(repo.id)}>
                              {skillClonePath(repo.id)} · {shortCommit(repo.commit)}
                            </span>
                            <span className="sr-list-meta">
                              {skillActivationSummary(repo)} · {skillScopeLabel(repo, (agent) => agentDescriptor(agent).label)}
                            </span>
                            <span className="sr-ext-badges">
                              <Badge tone={repo.activation ? (enabled ? 'ok' : 'neutral') : 'neutral'}>
                                {repo.activation ? (enabled ? '已启用' : '未启用') : '旧版策略'}
                              </Badge>
                              {broken > 0 ? <Badge tone="warn">{broken} 个技能不可用</Badge> : null}
                              {readOnly ? <Badge tone="neutral">只读加载</Badge> : null}
                            </span>
                          </div>
                          <div className="sr-list-side">
                            {readOnly ? null : (
                              <Switch
                                checked={enabled}
                                disabled={skillBusy === repo.id}
                                label={`启用技能仓库 ${skillSourceLabel(repo)}`}
                                onChange={(next) => toggleSkillRepo(repo, next)}
                              />
                            )}
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={skillBusy === repo.id}
                              aria-expanded={skillOpen === repo.id}
                              onClick={() => setSkillOpen(skillOpen === repo.id ? null : repo.id)}
                            >
                              {skillOpen === repo.id ? '收起技能' : `技能 · ${active.length}/${usable}`}
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={skillBusy === repo.id}
                              aria-expanded={readmeOpen === repo.id}
                              onClick={() => toggleReadme(repo.id)}
                            >
                              {readmeOpen === repo.id ? '收起 README' : 'README'}
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={skillBusy === repo.id}
                              onClick={() => void updateSkill(repo)}
                            >
                              {skillBusy === repo.id ? '更新中…' : '更新'}
                            </button>
                            {repo.previousCommit ? (
                              <button
                                type="button"
                                className="btn ghost small"
                                disabled={skillBusy === repo.id}
                                onClick={() => setConfirmRollback(repo.id)}
                              >
                                回滚
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn ghost small"
                              disabled={skillBusy === repo.id}
                              onClick={() => setConfirmSkill(repo.id)}
                            >
                              移除
                            </button>
                          </div>
                        </div>
                        <InlineStatus status={skillFeedback[repo.id]} />
                        {skillOpen === repo.id ? (
                          <div className="sr-ext-skill-list">
                            <p className="sr-note">
                              勾选只改变 core 的启用策略；Agent 在下次启动时生效。
                              {repo.activation ? '' : ' 这个仓库来自旧版本，第一次勾选会建立新的启用策略。'}
                            </p>
                            {repo.skills.map((skill) => (
                              <label className="sr-ext-skill" key={skill.dir}>
                                <input
                                  type="checkbox"
                                  checked={active.includes(skill.name)}
                                  disabled={readOnly || skill.problem !== null || skillBusy === repo.id}
                                  onChange={(event) => toggleSkill(repo, skill.name, event.target.checked)}
                                />
                                <span className="sr-ext-skill-text">
                                  <span className="mono">{skill.name}</span>
                                  {skill.problem ? (
                                    <span className="sr-error"> {skill.problem}</span>
                                  ) : skill.description ? (
                                    <span className="sr-list-meta"> {skill.description}</span>
                                  ) : null}
                                </span>
                              </label>
                            ))}
                            {readOnly ? (
                              <p className="sr-note">当前 core 不支持技能启用策略，技能按 core 的默认策略加载。</p>
                            ) : null}
                          </div>
                        ) : null}
                        {confirmRollback === repo.id ? (
                          <ConfirmBar
                            message="回滚会用上一个提交替换当前技能文件；当前版本仍留在仓库历史里，可以再次更新回来。"
                            details={[
                              `对象：${skillTitle(repo)}`,
                              `仓库：${repo.url}`,
                              `版本：${shortCommit(repo.commit)} → ${repo.previousCommit ? shortCommit(repo.previousCommit) : '上一个提交'}`,
                              `影响：${repo.skills.length} 个技能；当前版本仍可再次更新回来`
                            ].join('\n')}
                            confirmLabel="确认回滚"
                            busy={skillBusy === repo.id}
                            onConfirm={() => void rollbackSkill(repo)}
                            onCancel={() => setConfirmRollback(null)}
                          />
                        ) : null}
                        {confirmSkill === repo.id ? (
                          <ConfirmBar
                            message="移除后会删除这个仓库的本地克隆和已生成给 Agent 的技能目录，无法恢复；需要时可以重新安装。"
                            details={skillDetails(repo, '；本地克隆与 Agent 技能目录一并删除')}
                            confirmLabel="确认移除"
                            irreversible
                            busy={skillBusy === repo.id}
                            onConfirm={() => void removeSkill(repo.id)}
                            onCancel={() => setConfirmSkill(null)}
                          />
                        ) : null}
                        {/* README 在设置卡片内展开，给用户安装第三方技能前核对用途与权限。 */}
                        {readmeOpen === repo.id ? (
                          <div className="sr-readme">
                            {readmeBusy === repo.id || (readmeError[repo.id] === undefined && readmeText[repo.id] === undefined) ? (
                              <span className="sr-note">正在读取 README…</span>
                            ) : readmeError[repo.id] ? (
                              <div className="sr-error">
                                读取 README 失败：{readmeError[repo.id]}{' '}
                                <button type="button" className="btn ghost small" onClick={() => void loadReadme(repo.id)}>
                                  重试
                                </button>
                              </div>
                            ) : readmeText[repo.id] ? (
                              <pre>{readmeText[repo.id]}</pre>
                            ) : (
                              <span className="sr-note">这个仓库没有 README。</span>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ) : !loading && !skillLoadError ? (
                <p className="sr-note">没有安装技能仓库。</p>
              ) : null}
            </>
          )}
          {skillsLocalSupported ? (
            <div className="sr-ext-local">
              <div className="sr-ext-subhead">
                <span>本机技能（只读）</span>
                <button
                  type="button"
                  className="btn ghost small"
                  disabled={localSkillsLoading}
                  onClick={() => void loadLocalSkills()}
                >
                  {localSkillsLoading ? '读取中…' : '刷新'}
                </button>
              </div>
              <p className="sr-note">各 Agent 自己加载的技能目录；Assay 只读取展示，不会修改这些文件。</p>
              {localSkillsError ? (
                <LoadError
                  message={`读取本机技能失败：${localSkillsError}`}
                  busy={localSkillsLoading}
                  onRetry={() => void loadLocalSkills()}
                />
              ) : null}
              {localSkillsLoading && localSkills === null ? (
                <p className="sr-note" role="status">正在读取本机技能…</p>
              ) : null}
              {localSkills !== null &&
              localSkills.every((folder) => folder.skills.length === 0) ? (
                <p className="sr-note">各 Agent 的技能目录里还没有本机技能。</p>
              ) : null}
              {localSkills
                ?.filter((folder) => folder.skills.length > 0)
                .map((folder, index) => (
                  <div className="sr-stack" key={folder.dir} id={settingsLocalSkillAnchor(index)}>
                    <span className="sr-list-title mono" title={folder.dir}>{folder.dir}</span>
                    <span className="sr-list-meta">
                      由 {folder.agents.map((agent) => agentDescriptor(agent).label).join('、')} 加载 · {folder.skills.length} 个技能
                    </span>
                    <span className="sr-ext-badges">
                      {folder.skills.map((skill) => (
                        <span className="sr-ext-chip" key={skill.dir} title={skill.description || skill.dir}>
                          {skill.name}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
            </div>
          ) : null}
        </>
      )
    },
    {
      id: CARD_PLUGINS.id,
      content: (
        <div className="sr-plugins">
          <PluginsPanel rpc={rpc} />
        </div>
      )
    }
  ]

  const jumpToExtension = (section: 'mcp' | 'skills' | 'plugins') => {
    setExtSection(section)
    const target = document.getElementById(`settings-${section}`)
    if (!target) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' })
    target.classList.add('sr-jump-hit')
    window.setTimeout(() => target.classList.remove('sr-jump-hit'), 1200)
  }

  return (
    <>
      {!query ? (
        <div className="sr-ext-tabs" role="tablist" aria-label="扩展类型">
          {([
            { id: 'mcp' as const, label: 'MCP', count: mcpServers.length },
            { id: 'skills' as const, label: '技能', count: skills.length },
            { id: 'plugins' as const, label: '插件', count: null }
          ]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={extSection === tab.id}
              className="sr-ext-tab"
              onClick={() => jumpToExtension(tab.id)}
            >
              {tab.label}
              {tab.count !== null ? <span className="sr-ext-tab-count">{tab.count}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      <CategoryCards
        categoryId="extensions"
        query={query}
        cards={cards}
        actionsById={{
          [CARD_MCP.id]: (
          <>
            <button
              type="button"
              className="btn ghost small"
              disabled={!mcpSupported || loading}
              onClick={() => void load()}
            >
              {loading ? '刷新中…' : '刷新'}
            </button>
            <button
              type="button"
              className="btn ghost small"
              disabled={!mcpSupported}
              onClick={() => {
                if (mcpAdding) {
                  resetMcpForm()
                  return
                }
                // 打开新增表单前清掉上一次编辑的草稿，避免把旧服务器名当成新服务器提交。
                resetMcpForm()
                setMcpAdding(true)
              }}
            >
              {mcpAdding ? '取消' : '+ 添加'}
            </button>
          </>
        ),
          [CARD_SKILLS.id]: (
            <button
              type="button"
              className="btn ghost small"
              disabled={(!skillsSupported && !skillsLocalSupported) || loading || localSkillsLoading}
              onClick={refreshAll}
            >
              {loading || localSkillsLoading ? '刷新中…' : '刷新'}
            </button>
          )
        }}
      />
    </>
  )
}

function SourcesCategory({ rpc, query }: { rpc: RpcConnection; query: string }) {
  const cards: readonly CardContent[] = [{ id: CARD_SOURCES.id, content: <SourcesPanel rpc={rpc} /> }]
  return <CategoryCards categoryId="sources" query={query} cards={cards} />
}

function AutomationCategory({ rpc, query }: { rpc: RpcConnection; query: string }) {
  const notify = useShell((state) => state.notify)
  const activeId = useCore((state) => state.activeId)
  const [schedules, setSchedules] = useState<ScheduledRun[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [scheduleAt, setScheduleAt] = useState('')
  const [scheduleText, setScheduleText] = useState('')
  const [editingSchedule, setEditingSchedule] = useState<string | null>(null)
  const [editScheduleAt, setEditScheduleAt] = useState('')
  const [editScheduleText, setEditScheduleText] = useState('')
  const [scheduleBusy, setScheduleBusy] = useState<string | null>(null)
  const [createStatus, setCreateStatus] = useState<WriteStatus | null>(null)
  const [scheduleFeedback, setScheduleFeedback] = useState<Record<string, WriteStatus>>({})
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setSchedules(await rpc.call('schedules.list', {}))
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }, [rpc])

  useEffect(() => {
    void load()
    const off = rpc.on('schedules.changed', ({ runs }) => setSchedules(runs))
    return off
  }, [rpc, load])

  const createSchedule = async () => {
    const text = scheduleText.trim()
    const dateProblem = scheduleAt && Number.isNaN(new Date(scheduleAt).getTime()) ? '时间格式不正确' : null
    if (!activeId || !text || dateProblem) {
      setCreateStatus({
        tone: 'error',
        message: !activeId ? '先打开一个会话，再添加定时。' : !text ? '发送的消息不能为空。' : dateProblem ?? '无法添加定时。'
      })
      return
    }
    setScheduleBusy('create')
    setCreateStatus({ tone: 'busy', message: '正在添加定时…' })
    try {
      const run = await rpc.call('schedules.create', {
        target: { kind: 'conversation', conversationId: activeId, text },
        notBefore: scheduleAt ? new Date(scheduleAt).getTime() : null
      })
      setSchedules((current) => [run, ...current])
      setScheduleText('')
      setCreateStatus({ tone: 'ok', message: '已加入定时' })
      notify('已加入定时')
    } catch (reason) {
      setCreateStatus(failStatus(reason, '添加定时失败'))
    } finally {
      setScheduleBusy(null)
    }
  }

  const startScheduleEdit = (run: ScheduledRun) => {
    setEditingSchedule(run.id)
    setEditScheduleAt(dateTimeValue(run.notBefore))
    setEditScheduleText(scheduleTextOf(run))
    setScheduleFeedback((current) => withWriteStatus(current, run.id, null))
  }

  // 只允许改仍在等待的定时；时间留空表示尽快，任务定时没有可编辑的文本。
  const saveSchedule = async (run: ScheduledRun) => {
    const textEditable = run.target.kind === 'conversation' && run.target.plan === undefined
    if (textEditable && !editScheduleText.trim()) {
      setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'error', message: '发送的消息不能为空。' }))
      return
    }
    if (editScheduleAt && Number.isNaN(new Date(editScheduleAt).getTime())) {
      setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'error', message: '时间格式不正确。' }))
      return
    }
    setScheduleBusy(run.id)
    setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'busy', message: '正在保存定时…' }))
    try {
      const patch: { id: string; notBefore?: number | null; text?: string } = { id: run.id }
      // 未改动时间就不回传，避免把原来的秒/毫秒截断到分钟。
      if (editScheduleAt !== dateTimeValue(run.notBefore)) {
        patch.notBefore = editScheduleAt ? new Date(editScheduleAt).getTime() : null
      }
      if (textEditable) {
        patch.text = editScheduleText.trim()
      }
      const next = await rpc.call('schedules.update', patch)
      setSchedules((current) => current.map((each) => (each.id === next.id ? next : each)))
      setEditingSchedule(null)
      setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'ok', message: '定时已更新' }))
      notify('定时已更新')
    } catch (reason) {
      setScheduleFeedback((current) => withWriteStatus(current, run.id, failStatus(reason, '更新定时失败')))
    } finally {
      setScheduleBusy(null)
    }
  }

  // core 只会删掉已结束且不属于例程的定时；重新拉取一次列表保证与 core 一致。
  const clearSchedules = async () => {
    setScheduleBusy('clear')
    setScheduleFeedback((current) => withWriteStatus(current, 'clear', { tone: 'busy', message: '正在清理…' }))
    try {
      await rpc.call('schedules.clear', {})
      setSchedules(await rpc.call('schedules.list', {}))
      setEditingSchedule(null)
      setScheduleFeedback((current) => withWriteStatus(current, 'clear', { tone: 'ok', message: '已清理结束的定时任务' }))
      notify('已清理结束的定时任务')
    } catch (reason) {
      setScheduleFeedback((current) => withWriteStatus(current, 'clear', failStatus(reason, '清理失败')))
    } finally {
      setScheduleBusy(null)
    }
  }

  const runScheduleNow = async (run: ScheduledRun) => {
    setScheduleBusy(run.id)
    setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'busy', message: '正在启动…' }))
    try {
      const next = await rpc.call('schedules.runNow', { id: run.id })
      setSchedules((current) => current.map((each) => (each.id === next.id ? next : each)))
      setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'ok', message: '已开始运行' }))
    } catch (reason) {
      setScheduleFeedback((current) => withWriteStatus(current, run.id, failStatus(reason, '运行失败')))
    } finally {
      setScheduleBusy(null)
    }
  }

  const cancelSchedule = async (run: ScheduledRun) => {
    setScheduleBusy(run.id)
    setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'busy', message: '正在取消…' }))
    try {
      const next = await rpc.call('schedules.cancel', { id: run.id })
      setSchedules((current) => current.map((each) => (each.id === next.id ? next : each)))
      setConfirmCancel(null)
      setScheduleFeedback((current) => withWriteStatus(current, run.id, { tone: 'ok', message: '已取消' }))
    } catch (reason) {
      setScheduleFeedback((current) => withWriteStatus(current, run.id, failStatus(reason, '取消失败')))
    } finally {
      setScheduleBusy(null)
    }
  }

  // 例程的 run 归例程页管理，这里只展示用户自己的定时。
  const visibleSchedules = schedules.filter((run) => !run.routineId)
  const openSchedules = visibleSchedules.filter(isScheduleOpen)
  const settledSchedules = visibleSchedules.filter((run) => !isScheduleOpen(run))
  const clearableSchedules = settledSchedules.length > 0
  const scheduleDateProblem = scheduleAt && Number.isNaN(new Date(scheduleAt).getTime()) ? '时间格式不正确' : null
  const scheduleTextProblem = scheduleText.trim() ? null : '消息必填'
  const editDateProblem = editScheduleAt && Number.isNaN(new Date(editScheduleAt).getTime()) ? '时间格式不正确' : null
  const editTextProblem = editScheduleText.trim() ? null : '消息必填'

  const cards: readonly CardContent[] = [
    {
      id: CARD_SCHEDULES.id,
      content: (
        <>
          {error ? <LoadError message={`读取定时失败：${error}`} busy={loading} onRetry={() => void load()} /> : null}
          {loading && visibleSchedules.length === 0 ? <CardSkeleton rows={2} label="正在读取定时…" /> : null}
          <div className="sr-form">
            <input
              type="datetime-local"
              value={scheduleAt}
              aria-label="定时时间"
              aria-invalid={scheduleDateProblem ? true : undefined}
              onChange={(event) => setScheduleAt(event.target.value)}
            />
            {scheduleDateProblem ? <p className="sr-field-hint error">{scheduleDateProblem}</p> : null}
            <input
              className="real-input"
              value={scheduleText}
              placeholder={activeId ? '到时间发给当前会话的消息' : '先打开一个会话'}
              disabled={!activeId}
              aria-label="定时消息"
              aria-invalid={activeId && scheduleTextProblem ? true : undefined}
              onChange={(event) => setScheduleText(event.target.value)}
            />
            {!activeId ? (
              <p className="sr-field-hint">先打开一个会话，才能添加定时。</p>
            ) : scheduleTextProblem ? (
              <p className="sr-field-hint">{scheduleTextProblem}</p>
            ) : null}
            <button
              type="button"
              className="btn small primary"
              disabled={!activeId || Boolean(scheduleTextProblem) || Boolean(scheduleDateProblem) || scheduleBusy === 'create'}
              onClick={() => void createSchedule()}
            >
              {scheduleBusy === 'create' ? '添加中…' : '添加'}
            </button>
            <InlineStatus status={createStatus} />
          </div>
          {visibleSchedules.length ? (
            <>
              {openSchedules.length ? (
                <div className="sr-schedule-group">
                  <span className="sr-schedule-heading">等待中 · {openSchedules.length}</span>
                  {openSchedules.map((run) => (
                    <div className="sr-stack" key={run.id}>
                      <div className="sr-list-row">
                        <div className="sr-list-main">
                          <span className="sr-schedule-title" title={scheduleTextOf(run) || run.title}>
                            {run.title}
                          </span>
                          <span className="sr-schedule-meta">
                            {agentDescriptor(run.agent).label} · {scheduleTimeLabel(run.notBefore)} ·{' '}
                            <Badge tone={scheduleTone(run.status)}>{scheduleStatusLabel[run.status] ?? run.status}</Badge>
                          </span>
                        </div>
                        <div className="sr-list-side">
                          {/* 只有 waiting 的定时能改时间和消息；starting 已经交给 core，不再编辑。 */}
                          {run.status === 'waiting' ? (
                            <>
                              {canEditScheduleTime(run) ? (
                                <button type="button" className="btn ghost small" disabled={scheduleBusy === run.id} onClick={() => startScheduleEdit(run)}>
                                  编辑
                                </button>
                              ) : null}
                              <button type="button" className="btn ghost small" disabled={scheduleBusy === run.id} onClick={() => void runScheduleNow(run)}>
                                {scheduleBusy === run.id ? '运行中…' : '立即运行'}
                              </button>
                              <button
                                type="button"
                                className="btn ghost small"
                                disabled={scheduleBusy === run.id}
                                onClick={() => setConfirmCancel(run.id)}
                              >
                                取消
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <InlineStatus status={scheduleFeedback[run.id]} />
                      {confirmCancel === run.id ? (
                        <ConfirmBar
                          message="取消后这条定时不再执行，已等待的消息不会发送；取消不能恢复，需要时可以重新添加。"
                          details={[
                            `对象：${run.title}`,
                            `Agent：${agentDescriptor(run.agent).label}`,
                            `时间：${scheduleTimeLabel(run.notBefore)}`,
                            run.target.kind === 'conversation' && run.target.text
                              ? `影响：消息「${run.target.text.length > 40 ? `${run.target.text.slice(0, 40)}…` : run.target.text}」不会发送`
                              : '影响：到点不再启动或继续该会话'
                          ].join('\n')}
                          confirmLabel="确认取消"
                          busy={scheduleBusy === run.id}
                          onConfirm={() => void cancelSchedule(run)}
                          onCancel={() => setConfirmCancel(null)}
                        />
                      ) : null}
                      {editingSchedule === run.id ? (
                        <div className="sr-form sr-schedule-edit">
                          <input
                            type="datetime-local"
                            value={editScheduleAt}
                            aria-label="新的定时时间"
                            aria-invalid={editDateProblem ? true : undefined}
                            onChange={(event) => setEditScheduleAt(event.target.value)}
                          />
                          {editDateProblem ? <p className="sr-field-hint error">{editDateProblem}</p> : null}
                          {run.target.kind === 'conversation' && run.target.plan === undefined ? (
                            <>
                              <input
                                className="real-input"
                                value={editScheduleText}
                                placeholder="到时间发给该会话的消息"
                                aria-label="定时消息"
                                aria-invalid={editTextProblem ? true : undefined}
                                onChange={(event) => setEditScheduleText(event.target.value)}
                              />
                              {editTextProblem ? <p className="sr-field-hint">{editTextProblem}</p> : null}
                            </>
                          ) : (
                            <span className="sr-note">这条定时只允许修改时间。</span>
                          )}
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={
                              scheduleBusy === run.id ||
                              Boolean(editDateProblem) ||
                              (run.target.kind === 'conversation' && run.target.plan === undefined && Boolean(editTextProblem))
                            }
                            onClick={() => void saveSchedule(run)}
                          >
                            {scheduleBusy === run.id ? '保存中…' : '保存'}
                          </button>
                          <button type="button" className="btn ghost small" disabled={scheduleBusy === run.id} onClick={() => setEditingSchedule(null)}>
                            取消
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="sr-note">没有等待中的定时。</p>
              )}
              {settledSchedules.length ? (
                <div className="sr-schedule-group">
                  <span className="sr-schedule-heading">
                    已开始或已结束 · {settledSchedules.length}
                    {/* 例程 run 归例程页管理，core 不会清理它们。 */}
                    {clearableSchedules ? (
                      <button type="button" className="btn ghost small" disabled={scheduleBusy === 'clear'} onClick={() => void clearSchedules()}>
                        {scheduleBusy === 'clear' ? '清理中…' : '清理已结束'}
                      </button>
                    ) : null}
                  </span>
                  <InlineStatus status={scheduleFeedback.clear} />
                  {settledSchedules.map((run) => (
                    <div className="sr-list-row" key={run.id}>
                      <div className="sr-list-main">
                        <span className="sr-schedule-title" title={scheduleTextOf(run) || run.title}>
                          {run.title}
                        </span>
                        <span className="sr-schedule-meta">
                          {agentDescriptor(run.agent).label} ·{' '}
                          <Badge tone={scheduleTone(run.status)}>{scheduleStatusLabel[run.status] ?? run.status}</Badge>
                          {run.settledAt ? ` · ${scheduleTimeLabel(run.settledAt)}` : ''}
                          {run.status === 'failed' && run.error ? ` · ${run.error}` : ''}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : loading ? (
            <p className="sr-note">正在读取定时…</p>
          ) : (
            <p className="sr-note">没有定时任务。</p>
          )}
        </>
      )
    }
  ]

  return (
    <>
      {!query ? (
        <div className="sr-overview-strip" aria-label="自动化概览">
          <div className="sr-overview-cell">
            <span>等待中</span>
            <strong>{openSchedules.length}</strong>
          </div>
          <div className="sr-overview-cell">
            <span>已开始或已结束</span>
            <strong>{settledSchedules.length}</strong>
          </div>
          <div className="sr-overview-cell">
            <span>当前会话</span>
            <strong>{activeId ? '已打开' : '未打开'}</strong>
          </div>
        </div>
      ) : null}
      <CategoryCards categoryId="automation" query={query} cards={cards} />
    </>
  )
}

function UsageCategory({ rpc, query }: { rpc: RpcConnection; query: string }) {
  if (!cardMatches(CARD_USAGE, query)) return <p className="sr-empty">没有匹配的设置项。</p>
  return (
    <div className="sr-usage">
      <UsageDashboard rpc={rpc} />
    </div>
  )
}

const CONNECTION_LABEL: Record<CoreStatus, string> = {
  demo: '演示模式',
  connecting: '正在连接',
  connected: '已连接',
  error: '连接失败'
}

function connectionTone(status: CoreStatus): BadgeTone {
  if (status === 'connected') return 'ok'
  if (status === 'error') return 'bad'
  return 'warn'
}

function DiagnosticsCategory({ rpc, query }: { rpc: RpcConnection; query: string }) {
  const notify = useShell((state) => state.notify)
  const status = useCore((state) => state.status)
  const error = useCore((state) => state.error)
  const [statuses, setStatuses] = useState<AgentCliStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null)
  const [storageBusy, setStorageBusy] = useState<StorageTarget | 'refresh' | null>(null)
  const storageSupported = rpc.features.includes('storage-maintenance')
  const [statusError, setStatusError] = useState<string | null>(null)

  const loadStatuses = useCallback(async () => {
    setLoading(true)
    setStatusError(null)
    try {
      setStatuses(await rpc.call('system.agentCliStatus', {}))
    } catch (reason) {
      setStatuses([])
      setStatusError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }, [rpc])

  useEffect(() => {
    void loadStatuses()
  }, [loadStatuses])

  const diagnosticsText = () =>
    JSON.stringify(
      {
        app: 'Assay',
        version: packageJson.version,
        home: rpc.home?.path ?? null,
        platform: navigator.userAgent,
        features: rpc.features.length,
        agents: statuses.map((each) => ({
          agent: each.agent,
          availability: each.availability,
          version: each.currentVersion
        }))
      },
      null,
      2
    )

  // The report is written by core beside the data directory; reveal it so the user can attach it
  // to a bug report without hunting through the home folder.
  const exportDiagnostics = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const result = await rpc.call('diagnostics.export', {})
      notify(`诊断包已导出：${result.path}`)
      try {
        await window.antumi?.revealFile?.([result.path])
      } catch {
        // The report is written; failing to open the file manager does not undo that.
      }
    } catch (reason) {
      notify(`导出诊断包失败：${errorText(reason)}`)
    } finally {
      setExporting(false)
    }
  }

  const refreshStorage = useCallback(async () => {
    if (!rpc.features.includes('storage-maintenance')) return
    try {
      setStorageUsage(await rpc.call('system.storageStatus', {}))
    } catch (reason) {
      notify(`读取存储占用失败：${errorText(reason)}`)
    }
  }, [rpc, notify])

  useEffect(() => {
    void refreshStorage()
  }, [refreshStorage])

  const cleanupStorage = async (target: StorageTarget, label: string) => {
    if (!storageSupported || storageBusy) return
    const confirmed = await confirmAction({
      title: `清理${label}？`,
      description: target === 'wire'
        ? '删除所有会话的 Wire 调试日志；聊天记录不受影响。开启 Wire 日志后会重新生成。'
        : target === 'spills'
          ? '删除所有会话的溢出缓存文件。之前被裁剪过的工具结果无法再从缓存路径读取，完整结果需要重新获取。'
          : '删除导出目录里的全部 Markdown / ZIP 文件，删除后不可恢复。',
      confirmLabel: `清理${label}`,
      danger: true
    })
    if (!confirmed) return
    setStorageBusy(target)
    try {
      const result = await rpc.call('system.cleanupStorage', { targets: [target] })
      setStorageUsage(result.status)
      notify(`已清理${label}，释放 ${storageSize(result.freedBytes)}`)
    } catch (reason) {
      notify(`清理${label}失败：${errorText(reason)}`)
    } finally {
      setStorageBusy(null)
    }
  }

  const openDataDirectory = () => {
    const reveal = window.antumi?.revealFile
    if (!reveal) {
      notify('当前环境无法打开文件管理器')
      return
    }
    void reveal([rpc.home?.path ?? '']).catch((reason: unknown) => notify(`打开失败：${errorText(reason)}`))
  }

  const cards: readonly CardContent[] = [
    {
      id: CARD_DATA_DIRECTORY.id,
      content: rpc.home?.path ? (
        <>
          <div className="sr-inset">
            <span className="mono">{rpc.home.path}</span>
          </div>
          <div>
            <button type="button" className="btn small" onClick={openDataDirectory}>
              打开数据目录
            </button>
          </div>
          {storageSupported ? (
            <>
              {storageUsage ? (
                <div className="sr-inset" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                  <span>会话数据：{storageSize(storageUsage.sessionsBytes)}（阶段日志 {storageSize(storageUsage.stagesBytes)} · Wire 调试日志 {storageSize(storageUsage.wireBytes)} · 溢出缓存 {storageSize(storageUsage.spillBytes)}）</span>
                  <span>导出：{storageSize(storageUsage.exportsBytes)} · 数据库备份：{storageSize(storageUsage.backupsBytes)} · 附件：{storageSize(storageUsage.attachmentsBytes)}</span>
                  <span>合计：{storageSize(storageUsage.totalBytes)}</span>
                </div>
              ) : (
                <p className="sr-note">正在读取存储占用…</p>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button type="button" className="btn small" onClick={() => { setStorageBusy('refresh'); void refreshStorage().finally(() => setStorageBusy(null)) }} disabled={storageBusy !== null}>
                  {storageBusy === 'refresh' ? '刷新中…' : '刷新占用'}
                </button>
                <button type="button" className="btn small" onClick={() => void cleanupStorage('wire', '调试日志')} disabled={storageBusy !== null || (storageUsage?.wireBytes ?? 0) === 0}>
                  清理调试日志
                </button>
                <button type="button" className="btn small" onClick={() => void cleanupStorage('spills', '溢出缓存')} disabled={storageBusy !== null || (storageUsage?.spillBytes ?? 0) === 0}>
                  清理溢出缓存
                </button>
                <button type="button" className="btn small" onClick={() => void cleanupStorage('exports', '导出')} disabled={storageBusy !== null || (storageUsage?.exportsBytes ?? 0) === 0}>
                  清理导出
                </button>
              </div>
              <p className="sr-note">
                自动清理：Wire 调试日志保留 7 天且总量不超过 256MB；溢出缓存保留 14 天；导出保留 30 天；对话删除时会一并删除它的溢出缓存。阶段日志、附件与数据库备份不在自动清理范围内。
              </p>
            </>
          ) : null}
        </>
      ) : (
        <p className="sr-note">core 没有提供数据目录。</p>
      )
    },
    {
      id: CARD_DIAGNOSTICS.id,
      content: (
        <>
          {rpc.features.includes('diagnostics') ? (
            <SettingRow
              id="diagnostics-export"
              label="导出诊断包"
              description="包含版本、Agent CLI 版本、数据库版本、最近错误和 RPC 统计；不含密钥。"
              control={
                <button type="button" className="btn small" onClick={() => void exportDiagnostics()} disabled={exporting}>
                  {exporting ? '导出中…' : '导出'}
                </button>
              }
            />
          ) : null}
          <SettingRow
            id="diagnostics-copy"
            label="复制诊断信息"
            description="包含应用版本、数据目录、平台、能力数量与各 Agent 的检测结果；不含密钥。"
            control={<CopyButton text={diagnosticsText} label="复制" className="btn small" />}
          />
          <div className="sr-inset">
            <span>版本：v{packageJson.version}</span>
            <span>能力：{rpc.features.length} 项</span>
            <span>平台：{navigator.platform || navigator.userAgent}</span>
          </div>
        </>
      )
    },
    {
      id: CARD_ENVIRONMENT.id,
      content: (
        <>
          <SettingRow
            id="environment-connection"
            label="core 连接"
            description={error ?? '本地 core 负责会话、任务和持久化。'}
            control={<Badge tone={connectionTone(status)}>{CONNECTION_LABEL[status]}</Badge>}
          />
          {statusError ? (
            <LoadError
              message={`读取 Agent 状态失败：${statusError}`}
              busy={loading}
              onRetry={() => void loadStatuses()}
            />
          ) : null}
          <div className="sr-list">
            {statuses.length ? (
              statuses.map((each) => (
                <div className="sr-list-row" key={each.agent}>
                  <div className="sr-list-main">
                    <span className="sr-list-title">
                      {agentDescriptor(each.agent).label}
                      <span className="sr-mono">{each.agent}</span>
                    </span>
                    <span className="sr-list-meta" title={each.path ?? undefined}>
                      {each.currentVersion ? `v${each.currentVersion}` : '版本未知'}
                      {each.path ? ` · ${each.path}` : ''}
                    </span>
                  </div>
                  <div className="sr-list-side">
                    <Badge tone={availabilityTone(each.availability)}>{availabilityLabel[each.availability] ?? each.availability}</Badge>
                  </div>
                </div>
              ))
            ) : loading ? (
              <CardSkeleton rows={Math.min(AGENT_KINDS.length, 5)} label="正在读取 Agent 状态…" />
            ) : statusError ? null : (
              <p className="sr-note">core 还没有返回 Agent 状态。</p>
            )}
          </div>
        </>
      )
    }
  ]

  return (
    <>
      {!query ? (
        <div className="sr-overview-strip" aria-label="诊断概览">
          <div className="sr-overview-cell">
            <span>core 连接</span>
            <strong>{CONNECTION_LABEL[status]}</strong>
          </div>
          <div className="sr-overview-cell">
            <span>版本</span>
            <strong>v{packageJson.version}</strong>
          </div>
          <div className="sr-overview-cell">
            <span>已检测 Agent</span>
            <strong>{statuses.length}</strong>
          </div>
        </div>
      ) : null}
      <div className="sr-diagnostics">
        <CategoryCards categoryId="diagnostics" query={query} cards={cards} />
      </div>
    </>
  )
}
