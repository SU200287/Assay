import { afterEach, describe, expect, it, vi } from 'vitest'
import { SEND_BUDGET_MS, withinSendBudget } from './send-budget'

afterEach(() => {
  vi.useRealTimers()
})

describe('send budget', () => {
  it('passes a send through when it settles in time', async () => {
    await expect(withinSendBudget(Promise.resolve('ok'), 1_000)).resolves.toBe('ok')
  })

  it('rejects a send core never answers instead of waiting forever', async () => {
    vi.useFakeTimers()
    const pending = withinSendBudget(new Promise(() => {}), 1_000)
    const rejected = expect(pending).rejects.toThrow('超时')
    await vi.advanceTimersByTimeAsync(1_000)
    await rejected
  })

  it('keeps the underlying rejection and clears the timer', async () => {
    vi.useFakeTimers()
    const failure = withinSendBudget(Promise.reject(new Error('connection closed')), 1_000)
    await expect(failure).rejects.toThrow('connection closed')
    // 预算计时器已经清掉：推进时间不会再产生未处理的拒绝。
    await vi.advanceTimersByTimeAsync(SEND_BUDGET_MS)
  })
})
