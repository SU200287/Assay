import {
  SPLIT_DONE_MEANS_MAX,
  SPLIT_MAX_BRIEF,
  SPLIT_TITLE_MAX,
  checkSplitPlan,
  type AgentKind,
  type ConversationConfiguration,
  type ConversationSplitSource,
  type SplitGroup,
  type SplitPlan
} from '@antumi/protocol'

// 拆分预览里的纯编辑操作：目标项目/已有工作/工作区、完成标准、合并/删除分组、改名，
// 以及校验提示。放在 React 组件外，便于单元测试；最终合法性仍以 core 的 checkSplitPlan 为准。

export function groupQuestionTexts(plan: SplitPlan, group: SplitGroup): string[] {
  const byId = new Map(plan.questions.map((question) => [question.id, question.text]))
  return group.questionIds.flatMap((id) => {
    const text = byId.get(id)
    return text ? [text] : []
  })
}

function projectWorktreeAvailable(plan: SplitPlan, projectPath: string): boolean {
  const option = plan.projects.find((project) => project.path === projectPath)
  return option ? option.worktreeAvailable : plan.worktree.available
}

function validProjectPath(plan: SplitPlan, path: string): string {
  if (plan.projects.length === 0) return ''
  if (plan.projects.some((project) => project.path === path)) return path
  return plan.projects[0]?.path ?? ''
}

function existingWorkById(plan: SplitPlan, id: string | null): SplitPlan['existingWork'][number] | null {
  if (!id) return null
  return plan.existingWork.find((work) => work.id === id) ?? null
}

export function existingWorkIdFor(plan: SplitPlan, group: SplitGroup): string {
  if (group.existingConversationId) {
    return plan.existingWork.find((work) => work.conversationId === group.existingConversationId)?.id ?? ''
  }
  if (group.workspace === 'existing' && group.existingWorktreePath) {
    return (
      plan.existingWork.find(
        (work) => work.kind !== 'conversation' && work.workspacePath === group.existingWorktreePath
      )?.id ?? ''
    )
  }
  return ''
}

export function existingWorkOptionsFor(plan: SplitPlan, projectPath: string): SplitPlan['existingWork'] {
  if (!projectPath || plan.projects.length === 0) return plan.existingWork
  return plan.existingWork.filter((work) => work.projectPath === null || work.projectPath === projectPath)
}

function normalizeGroup(plan: SplitPlan, input: SplitGroup): SplitGroup {
  let projectPath = validProjectPath(plan, input.projectPath)
  let workspace = input.workspace
  let existingConversationId = input.existingConversationId
  let existingWorktreePath = input.existingWorktreePath
  if (input.destination === 'main') {
    workspace = 'shared'
    existingConversationId = null
    existingWorktreePath = null
  } else if (existingConversationId) {
    const work = plan.existingWork.find((entry) => entry.conversationId === existingConversationId)
    if (work?.conversationId) {
      workspace = 'shared'
      existingWorktreePath = null
      if (work.projectPath && plan.projects.some((project) => project.path === work.projectPath)) {
        projectPath = work.projectPath
      }
    } else {
      existingConversationId = null
      workspace = 'shared'
    }
  } else if (workspace === 'existing') {
    const work = existingWorktreePath
      ? plan.existingWork.find(
          (entry) => entry.kind !== 'conversation' && entry.workspacePath === existingWorktreePath
        )
      : undefined
    if (work?.workspacePath) {
      existingWorktreePath = work.workspacePath
      if (work.projectPath && plan.projects.some((project) => project.path === work.projectPath)) {
        projectPath = work.projectPath
      }
    } else {
      workspace = 'shared'
      existingWorktreePath = null
    }
  } else {
    workspace = workspace === 'worktree' && projectWorktreeAvailable(plan, projectPath) ? 'worktree' : 'shared'
    existingWorktreePath = null
  }
  return { ...input, projectPath, workspace, existingConversationId, existingWorktreePath }
}

function mapGroup(plan: SplitPlan, groupId: string, update: (group: SplitGroup) => SplitGroup): SplitPlan {
  return {
    ...plan,
    groups: plan.groups.map((group) => (group.id === groupId ? normalizeGroup(plan, update(group)) : group))
  }
}

export function setSplitSharedBrief(plan: SplitPlan, brief: string): SplitPlan {
  return { ...plan, sharedBrief: brief.slice(0, SPLIT_MAX_BRIEF) }
}

export function renameSplitGroup(plan: SplitPlan, groupId: string, title: string): SplitPlan {
  return {
    ...plan,
    groups: plan.groups.map((group) =>
      group.id === groupId ? { ...group, title: title.slice(0, SPLIT_TITLE_MAX) } : group
    )
  }
}

export function setSplitGroupDoneMeans(plan: SplitPlan, groupId: string, doneMeans: string): SplitPlan {
  return {
    ...plan,
    groups: plan.groups.map((group) =>
      group.id === groupId
        ? { ...group, doneMeans: doneMeans.slice(0, SPLIT_DONE_MEANS_MAX) }
        : group
    )
  }
}

export function setSplitGroupProject(plan: SplitPlan, groupId: string, projectPath: string): SplitPlan {
  if (plan.projects.length > 0 && !plan.projects.some((project) => project.path === projectPath)) return plan
  return mapGroup(plan, groupId, (group) => ({
    ...group,
    projectPath,
    // 换项目后旧的已有工作/会话不再匹配，回到新建目标。
    existingConversationId: null,
    existingWorktreePath: null,
    workspace: group.workspace === 'existing' ? 'shared' : group.workspace
  }))
}

export function setSplitGroupExistingWork(plan: SplitPlan, groupId: string, workId: string | null): SplitPlan {
  return mapGroup(plan, groupId, (group) => {
    if (!workId) {
      return {
        ...group,
        existingConversationId: null,
        existingWorktreePath: null,
        workspace:
          group.needsCodeChange && projectWorktreeAvailable(plan, group.projectPath) ? 'worktree' : 'shared'
      }
    }
    const work = existingWorkById(plan, workId)
    if (!work) return group
    const nextProject =
      work.projectPath && plan.projects.some((project) => project.path === work.projectPath)
        ? work.projectPath
        : group.projectPath
    if (work.conversationId) {
      return {
        ...group,
        projectPath: nextProject,
        existingConversationId: work.conversationId,
        existingWorktreePath: null,
        workspace: 'shared'
      }
    }
    if (work.kind !== 'conversation' && work.workspacePath) {
      return {
        ...group,
        projectPath: nextProject,
        existingConversationId: null,
        existingWorktreePath: work.workspacePath,
        workspace: 'existing'
      }
    }
    return group
  })
}

// 只能有一组留在主会话：把它设为 main 时，原来的 main 自动转为新会话。
export function setSplitGroupDestination(
  plan: SplitPlan,
  groupId: string,
  destination: SplitGroup['destination']
): SplitPlan {
  return {
    ...plan,
    groups: plan.groups.map((group) => {
      if (group.id === groupId) {
        const next = { ...group, destination }
        if (destination === 'main') {
          return normalizeGroup(plan, {
            ...next,
            workspace: 'shared',
            existingConversationId: null,
            existingWorktreePath: null
          })
        }
        return normalizeGroup(plan, {
          ...next,
          workspace:
            group.needsCodeChange && projectWorktreeAvailable(plan, group.projectPath) ? 'worktree' : 'shared'
        })
      }
      if (destination === 'main' && group.destination === 'main') {
        const next = {
          ...group,
          destination: 'new' as const,
          workspace:
            group.needsCodeChange && projectWorktreeAvailable(plan, group.projectPath)
              ? ('worktree' as const)
              : ('shared' as const)
        }
        return normalizeGroup(plan, next)
      }
      return group
    })
  }
}

export function setSplitGroupWorkspace(
  plan: SplitPlan,
  groupId: string,
  workspace: 'shared' | 'worktree'
): SplitPlan {
  const target = plan.groups.find((group) => group.id === groupId)
  if (!target || target.destination !== 'new') return plan
  if (workspace === 'worktree' && !projectWorktreeAvailable(plan, target.projectPath)) return plan
  return mapGroup(plan, groupId, (group) => ({
    ...group,
    workspace,
    existingConversationId: null,
    existingWorktreePath: null
  }))
}

// 合并两组：保留按当前顺序在前那组的标题，问题按原文顺序合并；任一组留在主会话，合并后仍留在主会话。
export function mergeSplitGroups(plan: SplitPlan, groupId: string, otherId: string): SplitPlan {
  if (groupId === otherId) return plan
  const first = plan.groups.find((group) => group.id === groupId)
  const second = plan.groups.find((group) => group.id === otherId)
  if (!first || !second) return plan
  const [keep, drop] = plan.groups.indexOf(first) <= plan.groups.indexOf(second) ? [first, second] : [second, first]
  const ids = new Set([...keep.questionIds, ...drop.questionIds])
  const questionIds = plan.questions.filter((question) => ids.has(question.id)).map((question) => question.id)
  const destination: SplitGroup['destination'] =
    keep.destination === 'main' || drop.destination === 'main' ? 'main' : 'new'
  const needsCodeChange = keep.needsCodeChange || drop.needsCodeChange
  let workspace: SplitGroup['workspace'] = 'shared'
  let existingConversationId: string | null = null
  let existingWorktreePath: string | null = null
  let projectPath = keep.projectPath || drop.projectPath
  if (destination === 'new') {
    existingConversationId = keep.existingConversationId ?? drop.existingConversationId ?? null
    if (existingConversationId) {
      const work = plan.existingWork.find((entry) => entry.conversationId === existingConversationId)
      if (work?.projectPath) projectPath = work.projectPath
    } else if (keep.workspace === 'existing' || drop.workspace === 'existing') {
      existingWorktreePath = keep.existingWorktreePath ?? drop.existingWorktreePath ?? null
      workspace = 'existing'
      const work = plan.existingWork.find(
        (entry) => entry.kind !== 'conversation' && entry.workspacePath === existingWorktreePath
      )
      if (work?.projectPath) projectPath = work.projectPath
    } else {
      workspace =
        needsCodeChange && projectWorktreeAvailable(plan, projectPath) ? 'worktree' : 'shared'
    }
  }
  const merged = normalizeGroup(plan, {
    ...keep,
    questionIds,
    destination,
    needsCodeChange,
    workspace,
    projectPath,
    existingConversationId,
    existingWorktreePath
  })
  return {
    ...plan,
    groups: plan.groups.flatMap((group) => {
      if (group === keep) return [merged]
      if (group === drop) return []
      return [group]
    })
  }
}

// 删除一组时同时移除它的问题，保证剩余计划中每个问题仍恰好属于一个组。
export function removeSplitGroup(plan: SplitPlan, groupId: string): SplitPlan {
  if (plan.groups.length <= 1) return plan
  const target = plan.groups.find((group) => group.id === groupId)
  if (!target) return plan
  const removed = new Set(target.questionIds)
  return {
    ...plan,
    questions: plan.questions.filter((question) => !removed.has(question.id)),
    groups: plan.groups
      .filter((group) => group.id !== groupId)
      .map((group) => normalizeGroup(plan, group))
  }
}

// 把校验错误转成预览底部的提示；返回 null 表示可以提交。
export function splitPlanProblem(plan: SplitPlan): string | null {
  if (plan.groups.length === 0) return '至少保留一个分组'
  if (plan.groups.some((group) => !group.title.trim())) return '每个分组都需要填写标题'
  const error = checkSplitPlan(plan)
  if (error === null) return null
  switch (error) {
    case 'multiple-main-groups':
      return '只能有一组留在主会话'
    case 'worktree-unavailable': {
      const group = plan.groups.find((each) => each.workspace === 'worktree')
      const option = group ? plan.projects.find((project) => project.path === group.projectPath) : undefined
      return option?.worktreeReason ?? plan.worktree.reason ?? '当前配置不能创建独立 worktree'
    }
    case 'worktree-on-main':
      return '留在主会话的组不能使用独立 worktree'
    case 'unknown-project':
      return '请选择有效的目标项目'
    case 'unknown-existing-work':
      return '所选已有工作/会话已失效，请重新选择'
    case 'existing-conversation-conflict':
      return '复用已有会话的组不能同时指定工作区'
    case 'existing-work-on-main':
      return '留在主会话的组不能复用已有工作区'
    case 'missing-existing-worktree':
      return '请选择要复用的已有工作区'
    case 'worktree-conflict':
      return '复用已有工作的组不能同时使用新 worktree'
    case 'main-group-has-target':
      return '留在主会话的组不能复用已有会话或工作区'
    case 'question-unassigned':
      return '有问题没有分配到任何分组'
    case 'question-in-multiple-groups':
      return '同一个问题不能出现在多个分组里'
    default:
      return '分组内容不完整，请检查标题和问题分配'
  }
}

export function draftSplitSource(input: {
  agent: AgentKind
  projectPaths: readonly string[]
  modelProvider: string | null
  permissionMode: string | null
  model: string | null
  effort: string | null
  allowBypass: boolean
}): ConversationSplitSource {
  const configuration: ConversationConfiguration = {
    agent: input.agent,
    projectPaths: [...input.projectPaths],
    modelProvider: input.modelProvider,
    profileId: null,
    account: null,
    permissionMode: input.permissionMode,
    model: input.model,
    effort: input.effort
  }
  return {
    kind: 'draft',
    configuration,
    allowBypass: input.allowBypass
  }
}

export function conversationSplitSource(id: string): ConversationSplitSource {
  return { kind: 'conversation', id }
}
