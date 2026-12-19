import { describe, expect, it } from 'vitest'
import { stepAutoOpen } from './step-timeline'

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
