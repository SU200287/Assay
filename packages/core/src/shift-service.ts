import { DatabaseSync } from 'node:sqlite'
import {
  agentDescriptor,
  quotaVerdict,
  rankAgents,
  type AgentUsage,
  type Conversation,
  type ShiftAction,
  type ShiftDigest,
  type ShiftPatch,
  type ShiftSettings,
  type Task
} from '@antumi/protocol'

const SELECT = 'SELECT data FROM shift_settings WHERE id = 1'

const defaults = (): ShiftSettings => ({
  enabled: false,
  startMinute: 9 * 60,
  endMinute: 18 * 60,
  lastSeenAt: null
})

function clockOf(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

// 值班时间窗按本机本地时间判断；跨午夜班次用 OR 判断。
export function onDutyShift(settings: Pick<ShiftSettings, 'enabled' | 'startMinute' | 'endMinute'>, now: number): boolean {
  if (!settings.enabled) return false
  const date = new Date(now)
  const minute = date.getHours() * 60 + date.getMinutes()
  if (settings.startMinute === settings.endMinute) return true
  return settings.startMinute < settings.endMinute
    ? minute >= settings.startMinute && minute < settings.endMinute
    : minute >= settings.startMinute || minute < settings.endMinute
}

const QUOTA_LABEL: Record<ShiftDigest['quota'][number]['state'], string> = {
  ok: '额度充足',
  tight: '额度偏紧',
  exhausted: '额度用尽',
  unknown: '暂无读数'
}

export type ShiftDeps = {
  tasks: { list(): Task[] }
  conversations: { list(includeTasks?: boolean): Conversation[] }
  usage: { list(): AgentUsage[] }
}

// 值班班次与交班摘要：把当前任务、会话、额度与需要人工处理的事项整理成一段可复制的摘要。
export class ShiftService {
  private readonly db: DatabaseSync

  constructor(
    file: string,
    private readonly deps: ShiftDeps,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000')
    this.db.exec('CREATE TABLE IF NOT EXISTS shift_settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)')
  }

  close(): void {
    this.db.close()
  }

  settings(): ShiftSettings {
    const row = this.db.prepare(SELECT).get()
    if (!row || typeof row.data !== 'string') return defaults()
    try {
      const parsed = JSON.parse(row.data) as Partial<ShiftSettings>
      return {
        enabled: Boolean(parsed.enabled),
        startMinute: Number.isInteger(parsed.startMinute) && (parsed.startMinute ?? -1) >= 0 && (parsed.startMinute ?? 1440) <= 1439 ? Number(parsed.startMinute) : 9 * 60,
        endMinute: Number.isInteger(parsed.endMinute) && (parsed.endMinute ?? -1) >= 0 && (parsed.endMinute ?? 1440) <= 1439 ? Number(parsed.endMinute) : 18 * 60,
        lastSeenAt: typeof parsed.lastSeenAt === 'number' && Number.isFinite(parsed.lastSeenAt) ? parsed.lastSeenAt : null
      }
    } catch {
      return defaults()
    }
  }

  update(patch: ShiftPatch): ShiftDigest {
    const before = this.settings()
    const next: ShiftSettings = {
      enabled: patch.enabled ?? before.enabled,
      startMinute: patch.startMinute ?? before.startMinute,
      endMinute: patch.endMinute ?? before.endMinute,
      lastSeenAt: patch.markSeen ? this.now() : before.lastSeenAt
    }
    this.db.prepare('INSERT INTO shift_settings (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
      .run(JSON.stringify(next))
    return this.digest()
  }

  digest(): ShiftDigest {
    const settings = this.settings()
    const now = this.now()
    const since = settings.lastSeenAt
    const tasks = this.deps.tasks.list()
    const conversations = this.deps.conversations.list(false)
    const runningTasks = tasks.filter((task) => task.status === 'running')
    const reviewTasks = tasks.filter((task) => task.status === 'review')
    const awaitingTasks = runningTasks.filter((task) => task.awaitingInput)
    const doneSince = since === null ? 0 : tasks.filter((task) => task.status === 'done' && task.updatedAt >= since).length
    const abandonedSince = since === null ? 0 : tasks.filter((task) => task.status === 'abandoned' && task.updatedAt >= since).length
    const runningConversations = conversations.filter((conversation) => conversation.chat?.turn === 'running')
    const awaitingConversations = conversations.filter((conversation) => conversation.chat?.turn === 'awaiting' || conversation.chat?.request != null)

    const usages = this.deps.usage.list()
    const agents = [...new Set(usages.map((entry) => entry.agent))]
    const quota = rankAgents(usages, agents, now).map((agent) => {
      const verdict = quotaVerdict(usages.find((entry) => entry.agent === agent), now)
      return {
        agent,
        state: verdict.state,
        usedPercent: verdict.window?.usedPercent ?? null,
        resetsAt: verdict.window?.resetsAt ?? null
      }
    })
    const recommendedAgent = quota.find((entry) => entry.state === 'ok' || entry.state === 'tight')?.agent ?? null

    const seen = new Set<string>()
    const actions: ShiftAction[] = []
    const addAction = (action: ShiftAction) => {
      if (seen.has(`${action.kind}:${action.id}`)) return
      seen.add(`${action.kind}:${action.id}`)
      actions.push(action)
    }
    for (const task of reviewTasks) addAction({ kind: 'task', id: task.id, title: task.title, reason: '待验收' })
    for (const task of awaitingTasks) addAction({ kind: 'task', id: task.id, title: task.title, reason: '等待你回答' })
    for (const conversation of awaitingConversations) {
      addAction({
        kind: 'conversation',
        id: conversation.id,
        title: conversation.title,
        reason: conversation.chat?.request?.kind === 'approval' ? '等待批准' : '等待你回答'
      })
    }

    const active = onDutyShift(settings, now)
    const lines: string[] = [
      `交班摘要 · ${new Date(now).toLocaleString()}`,
      `值班时间：${clockOf(settings.startMinute)}–${clockOf(settings.endMinute)}（${active ? '当前值班中' : settings.enabled ? '不在值班时间' : '未启用值班班次'}）`,
      since === null ? '这是第一次交班摘要。' : `自上次交班以来：任务完成 ${doneSince}，放弃 ${abandonedSince}`,
      `任务：运行中 ${runningTasks.length} · 待验收 ${reviewTasks.length} · 等待你回答 ${awaitingTasks.length}`,
      `会话：运行中 ${runningConversations.length} · 等你处理 ${awaitingConversations.length}`
    ]
    if (quota.length) {
      lines.push('额度：', ...quota.map((entry) =>
        `- ${agentDescriptor(entry.agent).label}：${QUOTA_LABEL[entry.state]}${entry.usedPercent !== null ? `（${Math.round(entry.usedPercent)}%）` : ''}${entry.resetsAt !== null && entry.state === 'exhausted' ? `，约 ${new Date(entry.resetsAt).toLocaleTimeString()} 重置` : ''}`
      ))
      if (recommendedAgent) {
        const best = quota.find((entry) => entry.agent === recommendedAgent)
        lines.push(`建议优先使用：${agentDescriptor(recommendedAgent).label}${best && best.state ? `（${QUOTA_LABEL[best.state]}）` : ''}`)
      }
    }
    if (actions.length) {
      lines.push('需要你处理：', ...actions.slice(0, 12).map((action, index) => `${index + 1}. [${action.reason}] ${action.title}`))
      if (actions.length > 12) lines.push(`…另有 ${actions.length - 12} 项`)
    } else {
      lines.push('目前没有需要你处理的事项。')
    }

    return {
      generatedAt: now,
      active,
      settings,
      since,
      summary: lines.join('\n'),
      tasks: {
        running: runningTasks.length,
        review: reviewTasks.length,
        awaiting: awaitingTasks.length,
        doneSince,
        abandonedSince
      },
      conversations: {
        running: runningConversations.length,
        awaiting: awaitingConversations.length
      },
      quota,
      recommendedAgent,
      actions: actions.slice(0, 50)
    }
  }
}
