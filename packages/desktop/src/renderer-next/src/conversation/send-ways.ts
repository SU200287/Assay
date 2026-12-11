import type { FollowUpBehavior } from './follow-up-preference'

// 运行中按下“另一个发送键”时要执行的动作：
// - 支持插话：执行与默认相反的动作；
// - 不支持插话但 core 支持先停后发：明确要求“中断并发送”；
// - 更旧的 core：只能排队，避免发出一个 core 不认识的动作。
export type AlternateSendMode = FollowUpBehavior | 'interrupt'

export function alternateSendMode(input: {
  steerable: boolean
  interruptSendable: boolean
  followUp: FollowUpBehavior
}): AlternateSendMode {
  if (input.steerable) return input.followUp === 'steer' ? 'queue' : 'steer'
  return input.interruptSendable ? 'interrupt' : 'queue'
}

// “中断并发送”只在回合运行、当前 Agent 不能插话、且 core 支持 settle 时出现。
// 能插话时不中断，直接插入当前轮；空闲时没有可中断的回合。
export function canInterruptSend(input: {
  running: boolean
  steerable: boolean
  feature: boolean
}): boolean {
  return input.running && !input.steerable && input.feature
}
