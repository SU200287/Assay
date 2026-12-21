import { describe, expect, it } from 'vitest'
import { RefreshCoalescer } from './refresh-coalescer'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('RefreshCoalescer', () => {
  it('runs one task at a time and merges triggers during it into one trailing run', async () => {
    const gates: ReturnType<typeof deferred>[] = []
    let runs = 0
    const coalescer = new RefreshCoalescer(async () => {
      runs += 1
      const gate = deferred()
      gates.push(gate)
      await gate.promise
    })

    const first = coalescer.run()
    expect(runs).toBe(1)
    expect(coalescer.running).toBe(true)

    // 第一次还在跑时连续触发两次，只应记一次尾部重跑。
    const second = coalescer.run()
    const third = coalescer.run()
    expect(runs).toBe(1)
    expect(second).toBe(first)
    expect(third).toBe(first)

    gates[0]?.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(runs).toBe(2)
    expect(coalescer.running).toBe(true)

    gates[1]?.resolve()
    await first
    expect(runs).toBe(2)
    expect(coalescer.running).toBe(false)

    // 停下来之后再触发，重新开始一轮。
    const next = coalescer.run()
    expect(runs).toBe(3)
    gates[2]?.resolve()
    await next
    expect(coalescer.running).toBe(false)
  })
})
