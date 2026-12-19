import { describe, expect, it } from 'vitest'
import {
  ENERGY_STOPS,
  effortDescription,
  effortEnglish,
  energyColorVar,
  energyPercent
} from './energy-effort'

describe('effort energy mapping', () => {
  it('spreads any number of stops across the five spectrum tokens', () => {
    expect(energyColorVar(['low', 'high'], 0)).toBe('var(--energy-1)')
    expect(energyColorVar(['low', 'high'], 1)).toBe('var(--energy-5)')
    const five = ['low', 'medium', 'high', 'xhigh', 'ultra']
    expect(five.map((_, index) => energyColorVar(five, index))).toEqual(
      ENERGY_STOPS.map((token) => `var(${token})`)
    )
  })

  it('falls back to the middle spectrum colour for the default effort', () => {
    expect(energyColorVar(['low', 'high'], -1)).toBe('var(--energy-3)')
    expect(energyColorVar([], 2)).toBe('var(--energy-3)')
  })

  it('maps indices to track percentages, keeping defaults at the start', () => {
    expect(energyPercent(['low', 'medium', 'high', 'ultra'], -1)).toBe(0)
    expect(energyPercent(['low', 'medium', 'high', 'ultra'], 0)).toBe(0)
    expect(energyPercent(['low', 'medium', 'high', 'ultra'], 1)).toBeCloseTo(33.333, 2)
    expect(energyPercent(['low', 'medium', 'high', 'ultra'], 3)).toBe(100)
    expect(energyPercent(['high'], 0)).toBe(100)
  })

  it('describes known efforts and stays neutral for unknown ones', () => {
    expect(effortEnglish('high')).toBe('High')
    expect(effortEnglish('custom')).toBe('')
    expect(effortDescription('high')).toContain('推理')
    expect(effortDescription('custom')).toBe('按模型支持的档位调整推理强度')
  })
})
