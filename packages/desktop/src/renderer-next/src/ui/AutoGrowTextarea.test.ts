import { describe, expect, it } from 'vitest'
import { autoGrowMetrics } from './AutoGrowTextarea'

describe('autoGrowMetrics', () => {
  it('grows with content below the max height and hides the scrollbar', () => {
    expect(autoGrowMetrics(80, 240, 2)).toEqual({ height: 82, overflowY: 'hidden' })
  })

  it('caps at the max height and scrolls once content exceeds it', () => {
    expect(autoGrowMetrics(400, 240, 2)).toEqual({ height: 240, overflowY: 'auto' })
    expect(autoGrowMetrics(238, 240, 2)).toEqual({ height: 240, overflowY: 'hidden' })
    expect(autoGrowMetrics(239, 240, 2)).toEqual({ height: 240, overflowY: 'auto' })
  })

  it('works without a border', () => {
    expect(autoGrowMetrics(120, 240)).toEqual({ height: 120, overflowY: 'hidden' })
  })
})
