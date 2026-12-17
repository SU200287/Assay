import type { TurnEvidence } from '@antumi/protocol'

type ReviewInput = Pick<TurnEvidence, 'state' | 'staleReason'> & {
  checks: readonly Pick<TurnEvidence['checks'][number], 'status' | 'exitCode'>[]
}

/** 结果只描述当前读取的证据，截图数量不能代替检查或人工验收。 */
export function reviewIssues(evidence: ReviewInput): string[] {
  const issues: string[] = []
  if (evidence.state !== 'completed') issues.push('回合未正常完成')
  if (evidence.staleReason !== null) issues.push('证据已过期，请在当前版本复验')
  if (!evidence.checks.length) issues.push('缺少检查记录')
  evidence.checks.forEach((check, index) => {
    if (check.status !== 'passed' || check.exitCode !== 0) {
      issues.push('第 ' + (index + 1) + ' 项检查未确认通过')
    }
  })
  return issues
}

type SummaryInput = Omit<ReviewInput, 'checks'> & {
  settledAt: number
  files: readonly { path: string }[]
  screenshots: readonly { id: string }[]
  checks: readonly Pick<TurnEvidence['checks'][number], 'status' | 'exitCode' | 'durationMs' | 'command'>[]
}

/** 只导出允许分享的计数和结果，不包含命令、路径、截图字节或日志。 */
export function offlineSummary(evidence: SummaryInput): string {
  const issues = reviewIssues(evidence)
  return [
    '# 本轮复验摘要',
    '',
    new Date(evidence.settledAt).toISOString(),
    '回合状态 ' + evidence.state,
    '文件 ' + evidence.files.length + ' 个，截图 ' + evidence.screenshots.length + ' 张',
    issues.length ? issues.join('。') : '本轮已记录的检查通过，仍需人工验收。',
    '',
    ...evidence.checks.map((check, index) =>
      '- 检查 ' + (index + 1) + ' · ' + check.status + ' · 退出码 ' + (check.exitCode ?? '未知') +
      ' · ' + check.durationMs + ' ms'
    )
  ].join('\n')
}
