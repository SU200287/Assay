import { Rejection } from './rejection'

// 桌面控制默认关闭；关闭期间连观察其他应用也拒绝，避免已启动的 Agent 在设置变更后继续读取。
// 设置是机器级的：每个窗口、每个会话都按同一份值判断。
export function computerUseEnabled(settings: { computerUse?: boolean } | null | undefined): boolean {
  return settings?.computerUse === true
}

export function assertComputerUseEnabled(settings: { computerUse?: boolean } | null | undefined): void {
  if (computerUseEnabled(settings)) return
  throw new Rejection(
    'computer-disabled',
    '用户已在设置里关闭桌面控制。不要再读取或操作其他应用；需要时请用户在设置里打开。'
  )
}
