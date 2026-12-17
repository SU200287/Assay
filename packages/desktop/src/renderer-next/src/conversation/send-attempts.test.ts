import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RPC_ERROR, RpcError, type RpcConnection } from '@antumi/protocol'
import {
  classifySendFailure,
  forgetSendAttempt,
  newSendAttempt,
  pruneSendAttempts,
  querySendDelivery,
  readSendAttempt,
  rememberSendAttempt,
  sameQuote,
  sameQuotes,
  attemptQuotes,
  SEND_ATTEMPT_MAX_AGE_MS,
  type SendAttempt
} from './send-attempts'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, String(value))
    },
    removeItem: (key) => {
      values.delete(key)
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    }
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('send attempts', () => {
  it('makes UUID refs and keeps the payload for a safe retry', () => {
    const quote = { author: '你', text: '上一条' }
    const attempt = newSendAttempt({ text: 'hello', quote })
    expect(attempt.ref).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(attempt.attempt).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(attempt.text).toBe('hello')
    expect(attempt.quote).toEqual(quote)
  })

  it('persists the attempt until it is acknowledged', () => {
    const attempt = newSendAttempt({ text: 'queued once', quote: null })
    rememberSendAttempt('chat-1', attempt)
    expect(readSendAttempt('chat-1')).toEqual(attempt)
    forgetSendAttempt('chat-1', attempt.ref)
    expect(readSendAttempt('chat-1')).toBeNull()
  })

  it('records the images this message carried, so their previews are cleared with it', () => {
    const withImages = newSendAttempt({ text: '看图', quote: null, images: 2, imageKeys: ['img-1', 'img-2'] })
    rememberSendAttempt('chat-images', withImages)
    expect(readSendAttempt('chat-images')).toMatchObject({ text: '看图', images: 2, imageKeys: ['img-1', 'img-2'] })
    expect(newSendAttempt({ text: '文字', quote: null })).not.toHaveProperty('images')
    expect(newSendAttempt({ text: '文字', quote: null })).not.toHaveProperty('imageKeys')
  })

  it('replaces an attempt with the same ref instead of appending a duplicate', () => {
    const attempt = newSendAttempt({ text: 'one', quote: null })
    rememberSendAttempt('chat-2', attempt)
    rememberSendAttempt('chat-2', { ...attempt, text: 'one, edited' })
    const saved = readSendAttempt('chat-2')
    expect(saved?.text).toBe('one, edited')
    expect(localStorage.getItem('assay.sendAttempts.chat-2')).toContain('one, edited')
  })

  it('keeps storage bounded by age and count', () => {
    const now = 1_000_000
    const attempt = (at: number): SendAttempt => ({
      ...newSendAttempt({ text: String(at), quote: null }),
      at
    })
    const kept = pruneSendAttempts(
      [attempt(now - SEND_ATTEMPT_MAX_AGE_MS - 1), attempt(now - 30), attempt(now - 20), attempt(now - 10)],
      now,
      2
    )
    expect(kept.map((entry) => entry.text)).toEqual([String(now - 20), String(now - 10)])
  })

  it('ignores malformed or unsafe stored attempts', () => {
    localStorage.setItem('assay.sendAttempts.chat-3', '{not json')
    expect(readSendAttempt('chat-3')).toBeNull()
    localStorage.setItem(
      'assay.sendAttempts.chat-3',
      JSON.stringify([{ ref: 'not-a-uuid', attempt: 'also-bad', at: 1, text: 'x' }])
    )
    expect(readSendAttempt('chat-3')).toBeNull()
  })

  it('treats a rejected send as safe to retry but an internal or transport failure as unknown', () => {
    expect(classifySendFailure(new RpcError('busy', RPC_ERROR.rejected, 'chat-busy'))).toBe('rejected')
    expect(
      classifySendFailure(new RpcError('unknown', RPC_ERROR.rejected, 'delivery-uncertain'))
    ).toBe('uncertain')
    expect(classifySendFailure(new RpcError('internal', RPC_ERROR.internal, null))).toBe('uncertain')
    expect(classifySendFailure(new Error('connection closed'))).toBe('uncertain')
  })

  it('compares quotes without caring about object identity', () => {
    expect(sameQuote({ author: 'Claude', text: 'a' }, { author: 'Claude', text: 'a' })).toBe(true)
    expect(sameQuote({ author: 'Claude', text: 'a' }, { author: 'Claude', text: 'b' })).toBe(false)
    expect(sameQuote(null, null)).toBe(true)
    expect(sameQuote(null, { author: 'Claude', text: 'a' })).toBe(false)
  })

  it('compares quote lists in order and reads an older single quote', () => {
    const first = { author: 'Claude', text: 'a' }
    const second = { author: '你', text: 'b' }
    expect(sameQuotes([first, second], [first, second])).toBe(true)
    expect(sameQuotes([first, second], [second, first])).toBe(false)
    expect(sameQuotes([], [])).toBe(true)
    expect(attemptQuotes({ quote: first })).toEqual([first])
  })
})

describe('send delivery lookup', () => {
  it('asks core about this exact attempt', async () => {
    const call = vi.fn().mockResolvedValue({ deliveryStatus: 'submitted' })
    const rpc = { call } as unknown as Pick<RpcConnection, 'call'>
    await expect(querySendDelivery(rpc, 'chat-4', { ref: 'r', attempt: 'a' })).resolves.toBe('submitted')
    expect(call).toHaveBeenCalledWith('conversations.watchChat', {
      id: 'chat-4',
      limit: 1,
      delivery: { ref: 'r', attempt: 'a' }
    })
  })

  it('returns null when core cannot be reached', async () => {
    const rpc = {
      call: vi.fn().mockRejectedValue(new Error('connection closed'))
    } as unknown as Pick<RpcConnection, 'call'>
    await expect(querySendDelivery(rpc, 'chat-5', { ref: 'r', attempt: 'a' })).resolves.toBeNull()
  })
})
