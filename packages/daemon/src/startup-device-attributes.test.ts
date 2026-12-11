import { describe, expect, it } from 'vitest'
import { DA1_RESPONSE, startupDeviceAttributes } from './startup-device-attributes'

describe('startupDeviceAttributes', () => {
  it('passes ordinary output through', () => {
    const replies: string[] = []
    const filter = startupDeviceAttributes((data) => replies.push(data), () => 0)
    expect(filter.accept('hello')).toBe('hello')
    expect(replies).toEqual([])
  })

  it('answers a primary query once and keeps it from the renderer', () => {
    const replies: string[] = []
    const filter = startupDeviceAttributes((data) => replies.push(data), () => 0)
    expect(filter.accept('PS> \x1b[c')).toBe('PS> ')
    expect(replies).toEqual([DA1_RESPONSE])
  })

  it('holds a query split across chunks until it is complete', () => {
    const replies: string[] = []
    const filter = startupDeviceAttributes((data) => replies.push(data), () => 0)
    expect(filter.accept('PS> \x1b')).toBe('PS> ')
    expect(filter.accept('[')).toBe('')
    expect(filter.accept('c')).toBe('')
    expect(replies).toEqual([DA1_RESPONSE])
  })

  it('stops answering outside the startup window', () => {
    let time = 0
    const replies: string[] = []
    const filter = startupDeviceAttributes((data) => replies.push(data), () => time)
    time = 2_001
    expect(filter.accept('\x1b[c')).toBe('\x1b[c')
    expect(replies).toEqual([])
  })

  it('hands a held partial query back on stop', () => {
    const filter = startupDeviceAttributes(() => {}, () => 0)
    expect(filter.accept('\x1b[')).toBe('')
    expect(filter.stop()).toBe('\x1b[')
  })
})
