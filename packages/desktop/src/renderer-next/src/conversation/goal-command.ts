import type { GoalState } from '@antumi/protocol'

// User-facing /goal command grammar, mirroring the reference goal command: a bare /goal shows the
// current goal, pause/resume/clear control it, "edit <objective>" replaces the objective and any
// other text creates a goal (or replaces a completed one). Commands run in the UI and never enter
// the model request.

export const GOAL_COMMAND_USAGE = '用法：/goal [<目标>|edit <目标>|pause|resume|clear]'

export type GoalCommand =
  | { kind: 'status' }
  | { kind: 'create'; objective: string }
  | { kind: 'edit'; objective: string }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'clear' }

export function parseGoalCommand(input: string): GoalCommand {
  const text = input.trim()
  if (!text) return { kind: 'status' }
  const control = text.toLowerCase()
  if (control === 'pause' || control === 'resume' || control === 'clear') return { kind: control }
  const edit = /^edit(?=\s)([\s\S]*)$/i.exec(text)
  if (edit) return { kind: 'edit', objective: edit[1]!.trim() }
  return { kind: 'create', objective: text }
}

const PHASE_LABELS: Record<string, string> = {
  active: '进行中',
  paused: '已暂停',
  blocked: '受阻',
  complete: '已完成'
}

export function formatGoalCommandStatus(state: GoalState): string {
  const goal = state.goal
  if (!goal) return `当前会话没有长期目标。\n${GOAL_COMMAND_USAGE}`
  const lines = [
    `长期目标：${goal.objective}`,
    `状态：${PHASE_LABELS[goal.phase] ?? goal.phase}${goal.phase === 'active' && !state.armed ? '（自动续行未激活，/goal resume 恢复）' : ''}`,
    `轮次：${goal.roundsStarted}/${goal.maxGoalRounds}`
  ]
  if (goal.blocker) lines.push(`阻碍：${goal.blocker.message}（${goal.blocker.code}）`)
  lines.push(
    goal.phase === 'active'
      ? '可用：/goal edit <目标>、/goal pause、/goal clear'
      : goal.phase === 'complete'
        ? '可用：/goal <新目标>、/goal clear'
        : '可用：/goal resume、/goal clear'
  )
  return lines.join('\n')
}
