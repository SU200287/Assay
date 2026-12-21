import { describe, expect, it } from 'vitest'
import type { GoalState } from '@antumi/protocol'
import { formatGoalCommandStatus, parseGoalCommand } from './goal-command'

describe('/goal command', () => {
  it('parses status, create, edit and the control words', () => {
    expect(parseGoalCommand('')).toEqual({ kind: 'status' })
    expect(parseGoalCommand('   ')).toEqual({ kind: 'status' })
    expect(parseGoalCommand('把迁移做完，直到所有测试通过')).toEqual({ kind: 'create', objective: '把迁移做完，直到所有测试通过' })
    expect(parseGoalCommand('PAUSE')).toEqual({ kind: 'pause' })
    expect(parseGoalCommand('resume')).toEqual({ kind: 'resume' })
    expect(parseGoalCommand('clear')).toEqual({ kind: 'clear' })
    expect(parseGoalCommand('edit 新的目标')).toEqual({ kind: 'edit', objective: '新的目标' })
    // "edit" must be followed by a space to be the edit verb; otherwise it is an objective (DSH grammar).
    expect(parseGoalCommand('edit')).toEqual({ kind: 'create', objective: 'edit' })
    expect(parseGoalCommand('editing the parser')).toEqual({ kind: 'create', objective: 'editing the parser' })
    expect(parseGoalCommand('pause the deployment for now')).toEqual({ kind: 'create', objective: 'pause the deployment for now' })
  })

  it('formats the current goal status and usage for an empty conversation', () => {
    expect(formatGoalCommandStatus({ goal: null, armed: false })).toContain('当前会话没有长期目标')
    expect(formatGoalCommandStatus({ goal: null, armed: false })).toContain('/goal [<目标>|edit <目标>|pause|resume|clear]')

    const goal = {
      id: '00000000-0000-4000-8000-0000000000d4',
      conversationId: '00000000-0000-4000-8000-0000000000c3',
      objective: '把迁移做完',
      phase: 'active' as const,
      blocker: null,
      revision: 2,
      maxGoalRounds: 5,
      roundsStarted: 1,
      createdAt: 1,
      updatedAt: 2
    }
    const active = formatGoalCommandStatus({ goal, armed: true })
    expect(active).toContain('长期目标：把迁移做完')
    expect(active).toContain('状态：进行中')
    expect(active).toContain('轮次：1/5')
    expect(active).toContain('/goal pause')
    expect(formatGoalCommandStatus({ goal, armed: false })).toContain('自动续行未激活')
    const blocked = formatGoalCommandStatus({ goal: { ...goal, phase: 'blocked', blocker: { code: 'model-reported', message: '缺少依赖' } }, armed: false })
    expect(blocked).toContain('阻碍：缺少依赖（model-reported）')
    expect(blocked).toContain('/goal resume')
    const complete: GoalState = { goal: { ...goal, phase: 'complete' }, armed: false }
    expect(formatGoalCommandStatus(complete)).toContain('/goal <新目标>')
  })
})
