import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { ChatItemReplay, mergeReplayChatItems } from './chat-item-replay'

function item(id: string): ChatItem {
  return { kind: 'user', id, text: id, images: [], stageId: 'stage', revision: 1, at: 1 }
}

describe('ChatItemReplay', () => {
  it('returns only the batches after the client cursor', () => {
    const replay = new ChatItemReplay()
    replay.remember('chat', [item('a')])
    replay.remember('chat', [item('b'), item('c')])
    expect(replay.sequenceOf('chat')).toBe(2)
    expect(replay.since('chat', 0)?.map((each) => each.id)).toEqual(['a', 'b', 'c'])
    expect(replay.since('chat', 1)?.map((each) => each.id)).toEqual(['b', 'c'])
    expect(replay.since('chat', 2)).toEqual([])
  })

  it('falls back when the cursor is ahead of a restarted core', () => {
    const replay = new ChatItemReplay()
    replay.remember('chat', [item('a')])
    expect(replay.since('chat', 9)).toBeNull()
  })

  it('falls back once the batches holding the cursor are gone', () => {
    const replay = new ChatItemReplay()
    for (let index = 0; index < 130; index++) replay.remember('chat', [item(String(index))])
    expect(replay.since('chat', 0)).toBeNull()
    expect(replay.since('chat', 10)?.map((each) => each.id)).toEqual(
      Array.from({ length: 120 }, (_, offset) => String(offset + 10))
    )
  })

  it('keeps conversation cursors apart', () => {
    const replay = new ChatItemReplay()
    replay.remember('a', [item('a1')])
    replay.remember('b', [item('b1')])
    expect(replay.since('a', 0)?.map((each) => each.id)).toEqual(['a1'])
    expect(replay.since('b', 0)?.map((each) => each.id)).toEqual(['b1'])
  })

  it('merges replay batches into the tail in chronological order', () => {
    const tail = [item('u1'), item('r1'), item('a1'), item('turn1')]
    const newerA1 = { ...item('a1'), kind: 'assistant' as const, text: 'final', streaming: false }
    const overlapping = mergeReplayChatItems([item('r1'), newerA1, item('turn1')], tail)
    expect(overlapping.map((each) => each.id)).toEqual(['u1', 'r1', 'a1', 'turn1'])
    expect(overlapping[2]).toBe(newerA1)

    const olderAndOverlap = mergeReplayChatItems([item('old'), newerA1], tail)
    expect(olderAndOverlap.map((each) => each.id)).toEqual(['old', 'u1', 'r1', 'a1', 'turn1'])

    const states = [
      { ...item('state'), stageId: 'stage-a' },
      { ...item('state'), stageId: 'stage-b' }
    ]
    const mergedStates = mergeReplayChatItems([{ ...states[1]! }], states)
    expect(mergedStates.map((each) => each.stageId)).toEqual(['stage-a', 'stage-b'])
  })

  it('drops old large batches so replay memory stays bounded', () => {
    const replay = new ChatItemReplay()
    const large = (id: string): ChatItem => ({
      kind: 'assistant',
      id,
      stageId: 'stage',
      revision: 1,
      at: 1,
      text: 'x'.repeat(900_000),
      streaming: false
    })
    replay.remember('chat', [large('old')])
    replay.remember('chat', [large('new')])
    expect(replay.since('chat', 0)).toBeNull()
    expect(replay.since('chat', 1)?.map((each) => each.id)).toEqual(['new'])
  })
})
