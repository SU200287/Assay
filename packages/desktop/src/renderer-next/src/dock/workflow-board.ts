import {
  agentDescriptor,
  workflowStageDependencies,
  type AgentCall,
  type WorkflowRun,
  type WorkflowStage,
  type WorkflowStageRun
} from '@antumi/protocol'

// 编排图的纯计算部分：只依赖 protocol，方便单测，不把布局规则散在 JSX 里。
export type WorkflowStageLayer = {
  // 0 为起始层；同层阶段互不依赖，可以同时运行。
  depth: number
  stages: WorkflowStage[]
}

// 按依赖深度分层画图。保存时已保证依赖只指向更早阶段，因此不会成环。
export function workflowStageLayers(stages: readonly WorkflowStage[]): WorkflowStageLayer[] {
  const deps = workflowStageDependencies(stages)
  const depths = new Map<string, number>()
  for (const stage of stages) {
    const dependencies = deps.get(stage.id) ?? []
    depths.set(stage.id, dependencies.reduce((max, dependency) => Math.max(max, (depths.get(dependency) ?? -1) + 1), 0))
  }
  const layers: WorkflowStageLayer[] = []
  for (const stage of stages) {
    const depth = depths.get(stage.id) ?? 0
    const layer = layers.find((each) => each.depth === depth)
    if (layer) layer.stages.push(stage)
    else layers.push({ depth, stages: [stage] })
  }
  return layers.sort((left, right) => left.depth - right.depth)
}

export function workflowDependencyNames(run: WorkflowRun, stageId: string): string[] {
  const deps = workflowStageDependencies(run.stages).get(stageId) ?? []
  return deps.map((id) => run.stages.find((stage) => stage.id === id)?.name ?? id)
}

export function workflowRunProgress(run: WorkflowRun): { completed: number; total: number; failed: number } {
  return {
    completed: run.stageRuns.filter((stage) => stage.status === 'completed').length,
    total: run.stageRuns.length,
    failed: run.stageRuns.filter((stage) => stage.status === 'failed' || stage.status === 'cancelled').length
  }
}

export function workflowRunLive(run: WorkflowRun): boolean {
  return run.status === 'running' || run.status === 'awaiting_approval'
}

export function formatWorkflowDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest ? `${minutes}m ${rest}s` : `${minutes}m`
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

// 先按阶段自己的起止时间；重启后仍在运行的阶段没有 endedAt，按当前时间持续计时。
export function workflowStageElapsed(stage: WorkflowStageRun, call: AgentCall | null, now: number): string {
  if (stage.startedAt === null) return '—'
  const end = stage.endedAt ?? (call && call.endedAt !== null ? call.endedAt : now)
  return formatWorkflowDuration(end - stage.startedAt)
}

export function workflowStageAgent(stage: WorkflowStage, call: AgentCall | null): string {
  return agentDescriptor(call?.profile.agent ?? stage.agent).label
}

// 只显示实际发生过的模型：有委派时用委派记录里的模型，没有再退回阶段配置。
export function workflowStageModel(stage: WorkflowStage, call: AgentCall | null): string {
  if (call) return call.profile.model ?? '默认模型'
  return stage.profileId ? '智能体默认模型' : stage.model ?? '默认模型'
}

export function workflowStagePermission(stage: WorkflowStage, call: AgentCall | null): string {
  if (call) {
    const mode = call.permissionMode || '默认'
    return call.readOnly ? `只读 · ${mode}` : `可修改 · ${mode}`
  }
  return stage.profileId ? '智能体默认权限' : stage.permission === 'readOnly' ? '只读' : '可修改'
}

export function workflowStageWorkspace(stage: WorkflowStage, call: AgentCall | null): string {
  if (call?.workspace === 'worktree') {
    if (!call.worktree) return 'worktree · 创建中'
    return call.worktree.removed ? `worktree ${call.worktree.branch} · 已清理` : `worktree ${call.worktree.branch}`
  }
  return stage.workspace === 'worktree' ? 'worktree · 待创建' : '共享目录'
}
