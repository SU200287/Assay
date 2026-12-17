import { SQUAD_TOOL_NAMES, type Squad, type SquadMember, type SquadWork, type Task } from '@antumi/protocol'
import type { PlanBrief } from './agent-prompt'

const rosterLines = (squad: Squad) => squad.members.map((member) => `${member.id} · ${member.name} · ${member.agent} · ${member.id === squad.leaderId ? '队长，只读协调' : member.capability} · ${member.role}`)

// The leader plans with the user before it leads: the plan it settles on is what it then hands out,
// so it already says who does what.
export function squadPlanBrief(squad: Squad): PlanBrief {
  return {
    opening: [
      `这个任务会交给团队「${squad.name}」执行，你是队长。现在先和我一起规划，这次只读代码、讨论和规划，不要修改任何文件。`,
      '团队成员：', ...rosterLines(squad),
      squad.instructions ? `团队指令：\n${squad.instructions}` : ''
    ].filter(Boolean).join('\n'),
    settle: '3. 我们达成一致后，给出完整的实现计划：目标、实现方案、涉及的文件、验收标准，以及分工：每项工作交给哪位成员、先后顺序（开发和测试串行，只读分析可以并行）。我批准后，你会用派活工具带领成员按这份计划执行。'
  }
}

export function squadLeaderPrompt(squad: Squad): string {
  return [
    `你是团队「${squad.name}」的队长，只负责协调。不要修改代码，也不要运行会修改工作区的命令，即使当前权限允许：成员共用这个工作区，你动手会和正在开发的成员冲突。要改的都派给成员。`,
    '用户已授权团队开发，现有规划是执行依据，无须再次提交规划。',
    `通过 ${SQUAD_TOOL_NAMES.roster} 查看运行，通过 ${SQUAD_TOOL_NAMES.dispatch} 给指定成员派活。成员不必全部启动，按实际需要分工。`,
    '开发工作串行，只读分析可以并行；需要修改文件或运行测试的工作使用 develop。只读工作不能运行会写入文件的测试。',
    '派活工具立即返回工作 ID。派活后结束本回合，系统在成员结果返回后自动唤醒你，不要循环查询或阻塞等待。',
    '成员失败不代表工作完成。可以重新派活修复或向用户说明阻碍。不要让成员通过原生子 Agent 绕过团队分工。',
    `整体完成且没有未处理工作时，调用 ${SQUAD_TOOL_NAMES.finish}，提交成果摘要与验证结果，然后结束回合。用户负责最终验收。`,
    '团队成员：', ...rosterLines(squad),
    squad.instructions ? `团队指令：\n${squad.instructions}` : ''
  ].filter(Boolean).join('\n')
}

// 自动交叉评审：只读成员检查开发成员已完成的工作，并用固定结论行让 core 判断是否需要自动修复。
export function squadReviewPrompt(task: Task, reviewer: SquadMember, target: SquadWork, targetMember: SquadMember, context: string): string {
  return [
    `你是团队成员「${reviewer.name}」，负责只读交叉评审。请检查成员「${targetMember.name}」已完成的工作，不要修改文件或运行会写入工作区的命令。`,
    '请对照工作指令与实际工作区改动检查：是否完整实现、是否正确、是否有回归风险或遗漏的验证。不要只复述对方的结果。',
    '在最终回复的最后一行必须写 `VERDICT: PASS`（无需修改）或 `VERDICT: CHANGES`（需要修改）；需要修改时，在前面逐条写出具体问题与修改要求。',
    `被评审的工作指令：\n${target.instruction}`,
    `被评审成员的结果：\n${target.result ?? ''}`,
    `任务上下文：\n${context}`
  ].join('\n\n')
}

// 自动修复：把评审意见交回原开发成员执行。
export function squadFixPrompt(task: Task, developer: SquadMember, target: SquadWork, review: SquadWork, context: string): string {
  return [
    `你是团队成员「${developer.name}」。交叉评审认为你之前的工作需要修改，请根据评审意见修复并自行验证，完成后说明改动和验证结果。`,
    `原工作指令：\n${target.instruction}`,
    `评审意见：\n${review.result ?? ''}`,
    `任务上下文：\n${context}`
  ].join('\n\n')
}

export function squadMemberPrompt(task: Task, member: SquadMember, work: SquadWork, context: string): string {
  return [
    `你是团队成员「${member.name}」。职责：${member.role || member.name}。`,
    `这次工作能力：${work.capability === 'develop' ? '开发，可以按用户设定的权限修改代码和运行验证' : '只读，只分析和审查，不能修改文件或运行会写入文件的命令'}。`,
    '其他成员使用相同的任务 worktree。只完成队长分配的工作，不自行启动其他开发 Agent，不做超出工作指令的改动。',
    '每个仓库分别使用任务 worktree；先阅读附加项目的 AGENTS.md、CLAUDE.md 等指令，在对应目录执行 Git、构建和测试。',
    '完成后在最终回复中说明改动、验证结果和阻碍，系统会交给队长。需要权限或信息时使用正常的审批与提问机制。',
    `工作指令：\n${work.instruction}`, `任务上下文：\n${context}`
  ].join('\n\n')
}
