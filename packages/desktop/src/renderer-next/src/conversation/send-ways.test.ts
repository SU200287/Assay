import { describe, expect, it } from 'vitest'
import { alternateSendMode, canInterruptSend } from './send-ways'

describe('composer send ways', () => {
  it('offers interrupt and send only while a turn runs where the agent cannot steer', () => {
    expect(canInterruptSend({ running: true, steerable: false, feature: true })).toBe(true)
    expect(canInterruptSend({ running: true, steerable: true, feature: true })).toBe(false)
    expect(canInterruptSend({ running: false, steerable: false, feature: true })).toBe(false)
    expect(canInterruptSend({ running: true, steerable: false, feature: false })).toBe(false)
  })

  it('keeps the alternate chord opposite to the chosen follow-up where steering works', () => {
    expect(alternateSendMode({ steerable: true, interruptSendable: false, followUp: 'steer' })).toBe('queue')
    expect(alternateSendMode({ steerable: true, interruptSendable: true, followUp: 'queue' })).toBe('steer')
  })

  it('uses the alternate chord to stop and send where the agent takes nothing into its turn', () => {
    expect(alternateSendMode({ steerable: false, interruptSendable: true, followUp: 'steer' })).toBe('interrupt')
    expect(alternateSendMode({ steerable: false, interruptSendable: true, followUp: 'queue' })).toBe('interrupt')
  })

  it('falls back to queueing on a core or agent without either ability', () => {
    expect(alternateSendMode({ steerable: false, interruptSendable: false, followUp: 'steer' })).toBe('queue')
  })
})
