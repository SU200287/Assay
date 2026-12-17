import { describe, expect, it } from 'vitest'
import { queueRowState } from './queue-row-state'

const base = {
  message: { held: false, afterStop: false },
  paused: false,
  pauseReason: null,
  stopping: false,
  connected: true,
  busy: false,
  editBusy: false,
  running: true,
  steerable: true
}

describe('queueRowState', () => {
  it('prioritises held, after-stop, paused and stopping labels in order', () => {
    expect(queueRowState({ ...base, message: { held: true, afterStop: true }, paused: true })).toMatchObject({
      status: 'held', label: '等待手动放行'
    })
    expect(queueRowState({ ...base, message: { held: false, afterStop: true }, paused: true, stopping: true })).toMatchObject({
      status: 'afterStop', label: '停止后自动发送'
    })
    expect(queueRowState({ ...base, paused: true, pauseReason: '等待审核' })).toMatchObject({
      status: 'paused', description: '等待审核'
    })
    expect(queueRowState({ ...base, stopping: true, running: true })).toMatchObject({
      status: 'stopping', label: '等待停止'
    })
    expect(queueRowState(base)).toMatchObject({ status: 'waiting', label: '等待发送' })
  })

  it('explains disabled actions instead of leaving dead buttons', () => {
    expect(queueRowState({ ...base, connected: false })).toMatchObject({
      sendNow: { disabled: true, reason: 'core 未连接' },
      edit: { disabled: true, reason: 'core 未连接' },
      cancel: { disabled: true, reason: 'core 未连接' }
    })
    expect(queueRowState({ ...base, busy: true })).toMatchObject({
      sendNow: { disabled: true, reason: '正在处理上一条队列操作' }
    })
    expect(queueRowState({ ...base, editBusy: true })).toMatchObject({
      edit: { disabled: true, reason: '正在取回另一条消息' }
    })
    expect(queueRowState({ ...base, steerable: false })).toMatchObject({
      sendNow: { disabled: true }
    })
    expect(queueRowState({ ...base, stopping: true }).sendNow.reason).toContain('停止')
  })
})
