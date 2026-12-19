import { describe, expect, it } from 'vitest'
import { settleStepStatuses, stepAutoOpen } from './step-timeline'

describe('step auto open', () => {
  it('keeps the running step open', () => {
    expect(stepAutoOpen('in_progress', true, false)).toBe(true)
    expect(stepAutoOpen('in_progress', false, true)).toBe(true)
  })

  it('keeps the last step open while the live turn is still wrapping up', () => {
    expect(stepAutoOpen('completed', true, true)).toBe(true)
  })

  it('folds finished steps when the next step starts or the turn ends', () => {
    expect(stepAutoOpen('completed', true, false)).toBe(false)
    expect(stepAutoOpen('completed', false, true)).toBe(false)
  })

  it('keeps pending steps folded', () => {
    expect(stepAutoOpen('pending', true, true)).toBe(false)
  })
})

describe('settle step statuses', () => {
  it('keeps only the newest in_progress step active and treats earlier ones as completed', () => {
    const settled = settleStepStatuses([
      { status: 'completed' as const },
      { status: 'in_progress' as const },
      { status: 'in_progress' as const }
    ])
    expect(settled.map((todo) => todo.status)).toEqual(['completed', 'completed', 'in_progress'])
  })

  it('keeps a single active step and leaves pending steps untouched', () => {
    const todos = [
      { status: 'completed' as const },
      { status: 'in_progress' as const },
      { status: 'pending' as const }
    ]
    expect(settleStepStatuses(todos)).toEqual(todos)
  })
})
