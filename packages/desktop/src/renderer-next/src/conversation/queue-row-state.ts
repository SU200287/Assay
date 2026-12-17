import type { ChatQueued } from '@antumi/protocol'

// 队列行对用户显示的状态；优先级从“需要用户处理”到“等待中”。
export type QueueRowStatus = 'held' | 'afterStop' | 'paused' | 'stopping' | 'waiting'

export type QueueRowAction = {
  disabled: boolean
  /** 禁用时说明原因，直接作为按钮 title。 */
  reason: string | null
}

export type QueueRowState = {
  status: QueueRowStatus
  label: string
  description: string
  sendNow: QueueRowAction
  edit: QueueRowAction
  cancel: QueueRowAction
}

/**
 * 派生一条排队消息的显示状态和操作可用性，避免按钮看起来可点却没有反应。
 */
export function queueRowState(input: {
  message: Pick<ChatQueued, 'held' | 'afterStop'>
  paused: boolean
  pauseReason?: string | null
  stopping: boolean
  connected: boolean
  busy: boolean
  editBusy: boolean
  running: boolean
  steerable: boolean
}): QueueRowState {
  let status: QueueRowStatus
  let label: string
  let description: string
  if (input.message.held) {
    status = 'held'
    label = '等待手动放行'
    description = '上一轮被中断或失败，放行后才会按顺序发送'
  } else if (input.message.afterStop) {
    status = 'afterStop'
    label = '停止后自动发送'
    description = '等待当前停止结算后自动发送，可随时撤回'
  } else if (input.paused) {
    status = 'paused'
    label = '队列已暂停'
    description = input.pauseReason?.trim() || '队列已暂停，继续后才会发送'
  } else if (input.stopping) {
    status = 'stopping'
    label = '等待停止'
    description = '当前回合正在停止，结束后发送'
  } else {
    status = 'waiting'
    label = '等待发送'
    description = '当前回合结束后按顺序发送'
  }

  const base = !input.connected
    ? 'core 未连接'
    : input.busy
      ? '正在处理上一条队列操作'
      : null
  const sendNowReason = base ??
    (input.stopping
      ? '正在停止，结束后会自动发送'
      : input.running && !input.steerable
        ? '当前 Agent 不支持把消息插入运行中的回合'
        : null)
  const editReason = base ?? (input.editBusy ? '正在取回另一条消息' : null)
  const cancelReason = base

  return {
    status,
    label,
    description,
    sendNow: { disabled: sendNowReason !== null, reason: sendNowReason },
    edit: { disabled: editReason !== null, reason: editReason },
    cancel: { disabled: cancelReason !== null, reason: cancelReason }
  }
}
