import { describe, expect, it } from 'vitest'
import {
  MESSAGE_RAIL_MAX_TICKS,
  messageRailPreview,
  messageRailTime,
  selectMessageRailTicks,
  type UserChatItem
} from './message-rail'

function user(id: string, text: string, at = 0): UserChatItem {
  return {
    id,
    stageId: 'stage-1',
    revision: 1,
    at,
    kind: 'user',
    text,
    images: []
  }
}

describe('selectMessageRailTicks', () => {
  it('draws every message while the thread is short', () => {
    const items = Array.from({ length: MESSAGE_RAIL_MAX_TICKS }, (_, index) => ({ id: `u:${index}` }))
    expect(selectMessageRailTicks(items)).toEqual(items)
  })

  it('samples a long thread evenly and keeps both ends', () => {
    const items = Array.from({ length: 100 }, (_, index) => ({ id: `u:${index}` }))
    const ticks = selectMessageRailTicks(items)

    expect(ticks).toHaveLength(MESSAGE_RAIL_MAX_TICKS)
    expect(ticks[0]?.id).toBe('u:0')
    expect(ticks.at(-1)?.id).toBe('u:99')
    expect(new Set(ticks.map((item) => item.id)).size).toBe(MESSAGE_RAIL_MAX_TICKS)
    expect(ticks.map((item) => item.id)).toEqual(
      [...ticks.map((item) => item.id)].sort(
        (left, right) => Number(left.slice(2)) - Number(right.slice(2))
      )
    )
  })

  it('always keeps the message being read, even when sampling skipped it', () => {
    const items = Array.from({ length: 100 }, (_, index) => ({ id: `u:${index}` }))
    const sampled = selectMessageRailTicks(items)
    const skipped = items.find((item) => !sampled.some((tick) => tick.id === item.id))
    expect(skipped).toBeDefined()

    const ticks = selectMessageRailTicks(items, [skipped?.id ?? null])

    expect(ticks).toHaveLength(MESSAGE_RAIL_MAX_TICKS)
    expect(ticks.some((item) => item.id === skipped?.id)).toBe(true)
  })

  it('draws nothing without messages', () => {
    expect(selectMessageRailTicks([])).toEqual([])
  })
})

describe('messageRailPreview', () => {
  it('collapses whitespace and truncates long messages', () => {
    expect(messageRailPreview(user('u:1', '  第一行\n\n第二行  '))).toBe('第一行 第二行')
    expect(messageRailPreview(user('u:2', '字'.repeat(200)), 10)).toBe('字'.repeat(10) + '…')
  })

  it('names image-only and empty messages', () => {
    const image = user('u:3', '')
    image.images = [{ id: 'image-a', width: 10, height: 10 }]
    expect(messageRailPreview(image)).toBe('图片消息')
    expect(messageRailPreview(user('u:4', '   '))).toBe('空消息')
  })
})

describe('messageRailTime', () => {
  const now = new Date(2026, 11, 10, 12, 0).getTime()

  it('shows only the time for today', () => {
    const sent = new Date(2026, 11, 10, 9, 5).getTime()
    expect(messageRailTime(sent, now)).toContain('09:05')
  })

  it('adds the date for an earlier day', () => {
    const sent = new Date(2026, 11, 8, 9, 5).getTime()
    expect(messageRailTime(sent, now)).toContain('12/8')
    expect(messageRailTime(sent, now)).toContain('09:05')
  })
})
