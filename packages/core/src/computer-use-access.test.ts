import { describe, expect, it } from 'vitest'
import { assertComputerUseEnabled, computerUseEnabled } from './computer-use-access'
import { Rejection } from './rejection'

describe('computer-use capability gating', () => {
  it('is enabled only by an explicit true', () => {
    expect(computerUseEnabled({ computerUse: true })).toBe(true)
    expect(computerUseEnabled({ computerUse: false })).toBe(false)
    expect(computerUseEnabled({})).toBe(false)
    expect(computerUseEnabled(null)).toBe(false)
  })

  it('refuses every application with computer-disabled while the setting is off', () => {
    expect(() => assertComputerUseEnabled({ computerUse: false })).toThrow(Rejection)
    try {
      assertComputerUseEnabled({})
    } catch (error) {
      expect(error).toBeInstanceOf(Rejection)
      expect((error as Rejection).reason).toBe('computer-disabled')
    }
    expect(() => assertComputerUseEnabled({ computerUse: true })).not.toThrow()
  })
})
