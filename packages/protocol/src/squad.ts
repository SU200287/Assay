import { z } from 'zod'
import { ModelProviderId } from './model-provider-id'
import { AgentProfile } from './agent-profile'
import { AgentKind } from './agent'
import { agentDescriptor } from './agents'
import { ChatPermissionMode } from './chat'

export const SQUAD_TOOL_NAMES = { roster: 'antumi_squad_roster', dispatch: 'antumi_squad_dispatch', finish: 'antumi_squad_finish' } as const

export const SquadMember = z.object({
  profileId: z.string().uuid().nullable().optional(),
  profile: AgentProfile.optional(),
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(60),
  agent: AgentKind,
  modelProvider: ModelProviderId.nullable().optional(),
  model: z.string().trim().min(1).max(200).nullable().default(null),
  effort: z.string().trim().min(1).max(200).nullable().default(null),
  role: z.string().trim().max(2000).default(''),
  capability: z.enum(['readOnly', 'develop']).default('readOnly')
})
export type SquadMember = z.infer<typeof SquadMember>

export const SquadFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
  instructions: z.string().trim().max(10000).default(''),
  // 开启后，开发工作完成后自动派给只读成员交叉评审，要求修改时自动派回原开发成员修复。
  autoReview: z.boolean().default(false),
  members: z.array(SquadMember).min(2).max(5),
  leaderId: z.string().uuid()
}).superRefine((squad, ctx) => {
  const leader = squad.members.find((member) => member.id === squad.leaderId)
  if (!leader || leader.capability !== 'readOnly') ctx.addIssue({ code: 'custom', message: '队长必须是只读成员', params: { reason: 'squad-leader-read-only' }, path: ['leaderId'] })
  if (!squad.members.some((member) => member.capability === 'develop')) ctx.addIssue({ code: 'custom', message: '至少需要一名开发成员', params: { reason: 'squad-developer-required' }, path: ['members'] })
  if (new Set(squad.members.map((member) => member.id)).size !== squad.members.length || new Set(squad.members.map((member) => member.name.toLowerCase())).size !== squad.members.length) ctx.addIssue({ code: 'custom', message: '成员标识和名称不能重复', params: { reason: 'squad-member-duplicate' }, path: ['members'] })
})
export type SquadFields = z.input<typeof SquadFields>

export const Squad = SquadFields.safeExtend({
  id: z.string().uuid(),
  archivedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type Squad = z.infer<typeof Squad>

export function agentSupportsReadOnly(agent: AgentKind): boolean {
  return agentDescriptor(agent).capabilities.readOnly !== false
}

export function agentSupportsSquadPlanning(agent: AgentKind, backend?: string | null): boolean {
  const descriptor = agentDescriptor(agent)
  if (descriptor.capabilities.squadPlanning === false) return false
  const modes = backend && descriptor.backendModes?.[backend] ? descriptor.backendModes[backend] : Object.keys(descriptor.modes)
  return modes.includes('plan')
}

export type SquadReadOnlyIssue = { memberId: string; memberName: string; agent: AgentKind; leader: boolean }

export function squadReadOnlyIssues(squad: Pick<Squad, 'members' | 'leaderId'>): SquadReadOnlyIssue[] {
  const issues: SquadReadOnlyIssue[] = []
  for (const member of squad.members) {
    const leader = member.id === squad.leaderId
    if ((!leader && member.capability !== 'readOnly') || agentSupportsReadOnly(member.agent)) continue
    const issue = { memberId: member.id, memberName: member.name, agent: member.agent, leader }
    if (leader) issues.unshift(issue)
    else issues.push(issue)
  }
  return issues
}

export const SquadWork = z.object({
  id: z.string().uuid(),
  memberId: z.string().uuid(),
  conversationId: z.string().uuid().nullable(),
  instruction: z.string().trim().min(1).max(20000),
  capability: z.enum(['readOnly', 'develop']),
  state: z.enum(['queued', 'starting', 'running', 'awaiting', 'completed', 'failed', 'cancelled']),
  result: z.string().nullable(),
  error: z.string().nullable(),
  delivered: z.boolean(),
  retryOf: z.string().uuid().nullable().optional(),
  // 前置工作 ID：全部完成后这项工作才会开始；失败或取消可由重试链接续。
  dependsOn: z.array(z.string().uuid()).default([]),
  // 自动评审工作指向被评审的开发工作；自动修复工作指向触发它的评审工作。
  reviewOf: z.string().uuid().nullable().optional(),
  fixOf: z.string().uuid().nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type SquadWork = z.infer<typeof SquadWork>

export const SquadRun = z.object({
  id: z.string().uuid(),
  taskId: z.string(),
  squad: Squad,
  leaderConversationId: z.string().uuid().nullable(),
  state: z.enum(['running', 'paused', 'review', 'cancelled']),
  permissionMode: ChatPermissionMode,
  allowBypass: z.boolean(),
  summary: z.string().nullable(),
  openingPending: z.object({ setup: z.boolean(), worktrees: z.array(z.string()).optional(), handoffPath: z.string().nullable().optional() }).nullable().optional(),
  delivery: z.object({ id: z.string(), workIds: z.array(z.string().uuid()), text: z.string() }).nullable().default(null),
  works: z.array(SquadWork),
  createdAt: z.number(),
  updatedAt: z.number()
})
export type SquadRun = z.infer<typeof SquadRun>

export const SquadPlanRef = z.object({ stageId: z.string().uuid(), requestId: z.string().min(1).max(200) })
export type SquadPlanRef = z.infer<typeof SquadPlanRef>

export function squadModes(squad: Pick<Squad, 'members'>, allowBypass = false): ChatPermissionMode[] {
  return ChatPermissionMode.options.filter((mode) => mode !== 'plan' && mode !== 'readOnly' && (mode !== 'bypass' || allowBypass)
    && squad.members.filter((member) => member.capability === 'develop').every((member) => agentDescriptor(member.agent).startModes.includes(mode) || (mode === 'bypass' && agentDescriptor(member.agent).capabilities.bypass)))
}

export function checkSquadStart(task: { status: string; repos: readonly unknown[]; sourceInvestigationOnly?: boolean }, dependencies: readonly { status: string }[], plan = false): string | null {
  if (task.status !== 'pending' && !(plan && task.status === 'running')) return 'not-pending'
  if (task.sourceInvestigationOnly || !task.repos.length) return 'missing-repo'
  return dependencies.some((dependency) => dependency.status !== 'done') ? 'dependencies-unfinished' : null
}

export function squadWorkOpen(work: Pick<SquadWork, 'state'>): boolean {
  return work.state === 'queued' || squadWorkActive(work)
}

export function squadWorkActive(work: Pick<SquadWork, 'state'>): boolean {
  return work.state === 'starting' || work.state === 'running' || work.state === 'awaiting'
}

// 前置工作全部完成；失败/取消的前置工作沿 retryOf 链找到最新重试，重试完成同样视为满足。
// 自动交叉评审最多自动修复几轮（每次修复完成后会再评审一次）。
export const SQUAD_AUTO_REVIEW_ROUNDS = 2

// 自动评审优先选角色或名字带评审含义的只读成员，否则选第一位非队长只读成员。
export function squadAutoReviewer(squad: Pick<Squad, 'members' | 'leaderId'>): SquadMember | null {
  const readers = squad.members.filter((member) => member.id !== squad.leaderId && member.capability === 'readOnly')
  return readers.find((member) => /review|评审|审查|审核/i.test(`${member.role} ${member.name}`)) ?? readers[0] ?? null
}

// 读取评审结论：只认最后一行显式的 VERDICT/结论 标记，默认通过，避免普通文字里的“问题”误触发修复。
export function squadReviewVerdict(text: string): 'pass' | 'changes' {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /(?:verdict|结论)\s*[:：]\s*(pass|changes?|不通过|通过|需修改)/i.exec(lines[index] ?? '')
    if (!match) continue
    const value = match[1]?.toLowerCase() ?? ''
    return value === 'pass' || value === '通过' ? 'pass' : 'changes'
  }
  return 'pass'
}

export function squadWorkDependenciesMet(
  works: readonly Pick<SquadWork, 'id' | 'state' | 'retryOf' | 'dependsOn'>[],
  work: Pick<SquadWork, 'dependsOn'>
): boolean {
  const done = (id: string): boolean => {
    let current = works.find((entry) => entry.id === id)
    const seen = new Set<string>()
    while (current && (current.state === 'failed' || current.state === 'cancelled')) {
      if (seen.has(current.id)) return false
      seen.add(current.id)
      const retry = works.findLast((entry) => entry.retryOf === current?.id)
      if (!retry) return false
      current = retry
    }
    return current?.state === 'completed'
  }
  return work.dependsOn.every(done)
}
