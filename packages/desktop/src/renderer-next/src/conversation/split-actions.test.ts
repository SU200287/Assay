import { describe, expect, it } from 'vitest'
import { SplitPlan, type SplitExistingWork, type SplitGroup, type SplitPlan as SplitPlanValue } from '@antumi/protocol'
import {
  conversationSplitSource,
  draftSplitSource,
  existingWorkIdFor,
  existingWorkOptionsFor,
  groupQuestionTexts,
  mergeSplitGroups,
  removeSplitGroup,
  renameSplitGroup,
  setSplitGroupDestination,
  setSplitGroupDoneMeans,
  setSplitGroupExistingWork,
  setSplitGroupProject,
  setSplitSharedBrief,
  splitPlanProblem
} from './split-actions'

const REPO = '/repo'
const OTHER = '/other'
const WORKTREE = '/worktree/a'

const existingWork: SplitExistingWork[] = [
  {
    id: 'conversation:old',
    kind: 'conversation',
    title: '已有会话',
    projectPath: REPO,
    workspacePath: null,
    branch: null,
    state: 'idle',
    conversationId: '4a4c3b1e-6f37-4a3c-9d1e-4f14e7c1a111'
  },
  {
    id: 'task:old',
    kind: 'task',
    title: '已有任务',
    projectPath: REPO,
    workspacePath: WORKTREE,
    branch: 'fix/a',
    state: 'running',
    conversationId: null
  }
]

function group(overrides: Partial<SplitGroup> = {}): SplitGroup {
  return {
    id: 'g1',
    title: '主组',
    questionIds: ['q1'],
    destination: 'main',
    needsCodeChange: false,
    workspace: 'shared',
    projectPath: REPO,
    existingConversationId: null,
    existingWorktreePath: null,
    doneMeans: '完成标准',
    ...overrides
  }
}

function plan(overrides: Partial<SplitPlanValue> = {}): SplitPlanValue {
  return SplitPlan.parse({
    questions: [
      { id: 'q1', text: '问题一？' },
      { id: 'q2', text: '问题二？' },
      { id: 'q3', text: '问题三？' }
    ],
    groups: [
      group({ id: 'g1', title: '主组', questionIds: ['q1'], doneMeans: '主组完成标准' }),
      group({ id: 'g2', title: '只读组', questionIds: ['q2'], destination: 'new', doneMeans: '只读组完成标准' }),
      group({
        id: 'g3',
        title: '改代码组',
        questionIds: ['q3'],
        destination: 'new',
        needsCodeChange: true,
        workspace: 'shared',
        doneMeans: '改代码组完成标准'
      })
    ],
    sharedBrief: '背景',
    needsSplit: true,
    worktree: { available: true, reason: null },
    projects: [
      { path: REPO, name: 'repo', worktreeAvailable: true, worktreeReason: null },
      { path: OTHER, name: 'other', worktreeAvailable: false, worktreeReason: '只读模式' }
    ],
    existingWork,
    projectBrief: null,
    sourceRevision: 'rev-1',
    ...overrides
  })
}

describe('split plan editing', () => {
  it('merges groups in order, keeps main when either was main, and preserving done criteria', () => {
    const merged = mergeSplitGroups(plan(), 'g1', 'g2')
    expect(merged.groups).toHaveLength(2)
    expect(merged.groups[0]).toMatchObject({
      id: 'g1',
      title: '主组',
      destination: 'main',
      questionIds: ['q1', 'q2'],
      doneMeans: '主组完成标准'
    })
    expect(merged.groups[1]?.id).toBe('g3')

    const mergedBackwards = mergeSplitGroups(plan(), 'g3', 'g2')
    expect(mergedBackwards.groups.map((each) => each.id)).toEqual(['g1', 'g2'])
    expect(mergedBackwards.groups[1]).toMatchObject({
      title: '只读组',
      questionIds: ['q2', 'q3'],
      needsCodeChange: true,
      workspace: 'shared'
    })
  })

  it('removes a group and its questions together', () => {
    const removed = removeSplitGroup(plan(), 'g2')
    expect(removed.groups.map((each) => each.id)).toEqual(['g1', 'g3'])
    expect(removed.questions.map((question) => question.id)).toEqual(['q1', 'q3'])
    expect(splitPlanProblem(removed)).toBeNull()
    const single = removeSplitGroup(removed, 'g1')
    expect(single.groups).toHaveLength(1)
    expect(removeSplitGroup(single, 'g3').groups).toHaveLength(1)
  })

  it('renames a group, trims title length and edits done criteria', () => {
    const renamed = renameSplitGroup(plan(), 'g2', '长'.repeat(80))
    expect(renamed.groups[1]?.title.length).toBeLessThanOrEqual(40)
    expect(groupQuestionTexts(renameSplitGroup(plan(), 'g1', '新标题'), renamed.groups[0]!)).toEqual(['问题一？'])
    const withDone = setSplitGroupDoneMeans(plan(), 'g2', '新完成标准')
    expect(withDone.groups[1]?.doneMeans).toBe('新完成标准')
    expect(setSplitGroupDoneMeans(plan(), 'g2', '长'.repeat(1000)).groups[1]?.doneMeans.length).toBe(600)
  })

  it('keeps at most one main group and clears reuse targets when leaving main/new', () => {
    const moved = setSplitGroupDestination(plan(), 'g2', 'main')
    expect(moved.groups.find((each) => each.id === 'g2')).toMatchObject({ destination: 'main', workspace: 'shared' })
    expect(moved.groups.find((each) => each.id === 'g1')).toMatchObject({ destination: 'new', workspace: 'shared' })

    const toNew = setSplitGroupDestination(plan(), 'g1', 'new')
    expect(toNew.groups[0]).toMatchObject({ destination: 'new', workspace: 'shared' })
  })

  it('changes project and resets reuse/worktree compatibility', () => {
    const moved = setSplitGroupProject(plan(), 'g3', OTHER)
    expect(moved.groups[2]).toMatchObject({ projectPath: OTHER, workspace: 'shared' })
    expect(setSplitGroupProject(plan(), 'g2', '/not-allowed').groups[1]?.projectPath).toBe(REPO)
  })

  it('selects existing conversations/workspaces and clears them back to a new target', () => {
    const reuseConversation = setSplitGroupExistingWork(plan(), 'g2', 'conversation:old')
    expect(reuseConversation.groups[1]).toMatchObject({
      existingConversationId: existingWork[0]?.conversationId,
      workspace: 'shared',
      existingWorktreePath: null
    })
    expect(existingWorkIdFor(reuseConversation, reuseConversation.groups[1]!)).toBe('conversation:old')

    const reuseWorkspace = setSplitGroupExistingWork(reuseConversation, 'g2', 'task:old')
    expect(reuseWorkspace.groups[1]).toMatchObject({
      existingConversationId: null,
      workspace: 'existing',
      existingWorktreePath: WORKTREE
    })
    expect(existingWorkIdFor(reuseWorkspace, reuseWorkspace.groups[1]!)).toBe('task:old')
    expect(splitPlanProblem(reuseWorkspace)).toBeNull()

    const cleared = setSplitGroupExistingWork(reuseWorkspace, 'g2', null)
    expect(cleared.groups[1]).toMatchObject({
      existingConversationId: null,
      workspace: 'shared',
      existingWorktreePath: null
    })
    expect(existingWorkOptionsFor(plan(), REPO)).toHaveLength(2)
    expect(existingWorkOptionsFor(plan(), OTHER)).toHaveLength(0)
  })

  it('normalizes legacy worktree groups to the shared workspace', () => {
    const legacy = plan({
      groups: [
        group({ id: 'g1', title: '主组', questionIds: ['q1'], doneMeans: '主组完成标准' }),
        group({ id: 'g2', title: '只读组', questionIds: ['q2'], destination: 'new', doneMeans: '只读组完成标准' }),
        group({
          id: 'g3',
          title: '改代码组',
          questionIds: ['q3'],
          destination: 'new',
          needsCodeChange: true,
          workspace: 'worktree',
          doneMeans: '改代码组完成标准'
        })
      ]
    })
    expect(mergeSplitGroups(legacy, 'g2', 'g3').groups[1]).toMatchObject({
      workspace: 'shared',
      existingConversationId: null,
      existingWorktreePath: null
    })
    expect(setSplitGroupExistingWork(legacy, 'g3', 'conversation:old').groups[2]).toMatchObject({
      workspace: 'shared',
      existingConversationId: existingWork[0]?.conversationId,
      existingWorktreePath: null
    })
  })

  it('reports readable problems for the confirm button', () => {
    expect(splitPlanProblem(plan())).toBeNull()
    expect(splitPlanProblem(renameSplitGroup(plan(), 'g1', '   '))).toBe('每个分组都需要填写标题')
    const legacyWorktree = plan({
      groups: [
        group({ id: 'g1', questionIds: ['q1'] }),
        group({ id: 'g2', questionIds: ['q2'], destination: 'new', workspace: 'worktree' }),
        group({ id: 'g3', questionIds: ['q3'], destination: 'new' })
      ]
    })
    expect(splitPlanProblem(legacyWorktree)).toBe('子会话沿用主会话的工作区与分支，不能新建 worktree')
    const unknown = plan({
      groups: [
        group({ id: 'g1', questionIds: ['q1'], projectPath: '/missing' }),
        group({ id: 'g2', questionIds: ['q2'], projectPath: '/missing', destination: 'new' }),
        group({ id: 'g3', questionIds: ['q3'], projectPath: '/missing', destination: 'new' })
      ]
    })
    expect(splitPlanProblem(unknown)).toBe('请选择有效的目标项目')
  })

  it('caps the shared brief and builds draft/conversation sources', () => {
    expect(setSplitSharedBrief(plan(), 'x'.repeat(5000)).sharedBrief).toHaveLength(4000)
    expect(conversationSplitSource('1b3b1c4e-45d9-4e66-8c56-6a2e0f4e6f43')).toEqual({
      kind: 'conversation',
      id: '1b3b1c4e-45d9-4e66-8c56-6a2e0f4e6f43'
    })
    expect(
      draftSplitSource({
        agent: 'claude',
        projectPaths: ['/repo'],
        modelProvider: null,
        permissionMode: 'bypass',
        model: null,
        effort: null,
        allowBypass: true
      })
    ).toMatchObject({
      kind: 'draft',
      allowBypass: true,
      configuration: { agent: 'claude', projectPaths: ['/repo'], permissionMode: 'bypass' }
    })
  })
})
