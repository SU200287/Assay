import { describe, expect, it } from 'vitest'
import {
  chineseDurationLabel,
  chineseElapsedLabel,
  durationLabel,
  elapsedLabel,
  minutesSecondsLabel
} from './duration-text'

describe('duration text', () => {
  it('keeps seconds under a minute and switches to minutes from 60 seconds on', () => {
    expect(durationLabel(950)).toBe('<1s')
    expect(durationLabel(12_000)).toBe('12s')
    expect(durationLabel(59_600)).toBe('1分0秒')
    expect(durationLabel(65_000)).toBe('1分5秒')
    expect(durationLabel(1_385_000)).toBe('23分5秒')
    expect(durationLabel(120_000)).toBe('2分0秒')
  })

  it('rounds minutes and seconds together instead of producing 1分60秒', () => {
    expect(minutesSecondsLabel(119_600)).toBe('2分0秒')
    expect(minutesSecondsLabel(65_600)).toBe('1分6秒')
  })

  it('keeps tenths for live elapsed timers under a minute', () => {
    expect(elapsedLabel(800)).toBe('0.8s')
    expect(elapsedLabel(21_200)).toBe('21.2s')
    expect(elapsedLabel(60_000)).toBe('1分0秒')
    expect(elapsedLabel(90_500)).toBe('1分31秒')
  })

  it('uses Chinese units in turn statistics', () => {
    expect(chineseDurationLabel(12_000)).toBe('12秒')
    expect(chineseDurationLabel(72_000)).toBe('1分12秒')
    expect(chineseElapsedLabel(45_200)).toBe('45.2秒')
    expect(chineseElapsedLabel(170_500)).toBe('2分51秒')
  })
})
