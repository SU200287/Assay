import { describe, expect, it } from 'vitest'
import { fromLocalInput, nextNight, scheduleLabel, toLocalInput } from './send-schedule'

describe('scheduled send time', () => {
  it('defaults to the next local 01:00', () => {
    const afternoon = new Date(2026, 11, 10, 15, 30).getTime()
    expect(toLocalInput(nextNight(afternoon))).toBe('2026-12-11T01:00')
    const early = new Date(2026, 11, 10, 0, 30).getTime()
    expect(toLocalInput(nextNight(early))).toBe('2026-12-10T01:00')
  })

  it('round-trips datetime-local values', () => {
    const ms = new Date(2026, 11, 10, 15, 30).getTime()
    expect(toLocalInput(ms)).toBe('2026-12-10T15:30')
    expect(fromLocalInput('2026-12-10T15:30')).toBe(ms)
  })

  it('rejects incomplete or invalid times instead of scheduling now', () => {
    expect(fromLocalInput('')).toBeNull()
    expect(fromLocalInput('2026-12-10')).toBeNull()
    expect(fromLocalInput('2026-12-10T15:30:00')).toBeNull()
    expect(fromLocalInput('2026-13-10T15:30')).toBeNull()
  })

  it('describes a quota run and a timed run differently', () => {
    expect(scheduleLabel(null)).toBe('配额恢复后自动发送')
    expect(scheduleLabel(new Date(2026, 11, 10, 15, 30).getTime())).toBe('定时到 2026-12-10 15:30')
  })
})
