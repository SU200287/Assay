import { describe, expect, it } from 'vitest'
import { viewportFromKey, viewportKey } from './browser-viewport'

describe('browser viewport', () => {
  it('round-trips presets and an agent-set custom size', () => {
    expect(viewportKey({ width: 390, height: 844 })).toBe('390x844')
    expect(viewportFromKey('phone')).toEqual({ width: 390, height: 844 })
    expect(viewportFromKey('1024x768')).toEqual({ width: 1024, height: 768 })
    expect(viewportFromKey('')).toBeNull()
    expect(viewportFromKey('nonsense')).toBeUndefined()
  })
})
