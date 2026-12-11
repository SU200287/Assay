import { describe, expect, it } from 'vitest'
import { createQueueActionGuard, queueBatchSnapshot, queueControlsState } from './queue-controls'

describe('queue controls state', () => {
  it('disables pause, resume and clear on a core without the feature, with reasons', () => {
    const state = queueControlsState({
      supported: false,
      paused: false,
      queueLength: 2,
      busy: false
    })
    expect(state.pause.disabled).toBe(true)
    expect(state.resume.disabled).toBe(true)
    expect(state.clear.disabled).toBe(true)
    expect(state.pause.reason).toContain('不支持')
    expect(state.resume.reason).toContain('不支持')
    expect(state.clear.reason).toContain('不支持')
  })

  it('offers pause while the queue runs and resume while it is paused', () => {
    const running = queueControlsState({
      supported: true,
      paused: false,
      queueLength: 2,
      busy: false
    })
    expect(running.pause).toEqual({ disabled: false, reason: null })
    expect(running.resume).toMatchObject({ disabled: true })
    expect(running.resume.reason).toBe('队列没有暂停')
    expect(running.clear).toEqual({ disabled: false, reason: null })

    const paused = queueControlsState({
      supported: true,
      paused: true,
      pauseReason: '额度用尽，队列自动暂停',
      queueLength: 2,
      busy: false
    })
    expect(paused.pause).toMatchObject({ disabled: true })
    expect(paused.resume).toEqual({ disabled: false, reason: null })
    expect(paused.pauseReason).toBe('额度用尽，队列自动暂停')
  })

  it('keeps resume available when every queued message was cleared while paused', () => {
    const state = queueControlsState({
      supported: true,
      paused: true,
      queueLength: 0,
      busy: false
    })
    expect(state.resume).toEqual({ disabled: false, reason: null })
    expect(state.clear).toMatchObject({ disabled: true })
    expect(state.pause.reason).toBe('队列已暂停')
  })

  it('disables every control while another queue action is in flight', () => {
    const state = queueControlsState({
      supported: true,
      paused: true,
      queueLength: 1,
      busy: true
    })
    expect(state.pause.disabled).toBe(true)
    expect(state.resume.disabled).toBe(true)
    expect(state.clear.disabled).toBe(true)
    expect(state.resume.reason).toBe('正在处理上一条队列操作')
  })
})

describe('queue action guard', () => {
  it('refuses the same action twice until it ends', () => {
    const guard = createQueueActionGuard()
    expect(guard.begin('chat:send-all')).toBe(true)
    expect(guard.begin('chat:send-all')).toBe(false)
    expect(guard.holds('chat:send-all')).toBe(true)
    guard.end('chat:send-all')
    expect(guard.begin('chat:send-all')).toBe(true)
  })

  it('tracks busy per conversation so a new chat is not blocked by an old request', () => {
    const guard = createQueueActionGuard()
    guard.begin('chat-a:send-all')
    expect(guard.busy('chat-a:')).toBe(true)
    expect(guard.busy('chat-b:')).toBe(false)
    guard.end('chat-a:send-all')
    expect(guard.busy('chat-a:')).toBe(false)
  })
})

describe('queue batch snapshot', () => {
  it('keeps the batch fixed even when the live queue changes', () => {
    const queue = [{ ref: 'first' }, { ref: 'second' }]
    const batch = queueBatchSnapshot(queue)
    queue.push({ ref: 'late' })
    queue[0] = { ref: 'edited' }
    expect(batch).toEqual(['first', 'second'])
  })
})
