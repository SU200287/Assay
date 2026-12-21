import type { GitStatus } from '@antumi/protocol'

export type GitPausedOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'other'

// Which git operation is paused halfway, so its banner can offer Continue and Abort.
export function pausedOperation(
  status: Pick<GitStatus, 'operation' | 'rebase' | 'picking'> | null | undefined
): GitPausedOperation | null {
  if (!status?.operation) return null
  if (status.operation === 'merge') return 'merge'
  if (status.rebase) return 'rebase'
  if (status.picking === 'cherry-pick') return 'cherry-pick'
  if (status.picking === 'revert') return 'revert'
  return 'other'
}

// The words shown in the amber paused-operation banner for each kind of pause.
export function pausedOperationText(operation: GitPausedOperation): {
  title: string
  continueLabel: string
  abortLabel: string
} {
  switch (operation) {
    case 'merge':
      return { title: '合并尚未完成', continueLabel: '完成合并', abortLabel: '中止合并' }
    case 'rebase':
      return { title: '变基尚未完成', continueLabel: '继续变基', abortLabel: '中止变基' }
    case 'cherry-pick':
      return { title: '拣选提交尚未完成', continueLabel: '完成拣选', abortLabel: '中止拣选' }
    case 'revert':
      return { title: '回滚提交尚未完成', continueLabel: '完成回滚', abortLabel: '中止回滚' }
    default:
      return { title: 'Git 操作尚未完成', continueLabel: '继续操作', abortLabel: '中止操作' }
  }
}
