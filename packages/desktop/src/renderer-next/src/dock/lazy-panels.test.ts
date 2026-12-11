import { describe, expect, it } from 'vitest'
import { isStaleChunkError } from './lazy-panels'

// 重新构建后旧页面请求的分块地址已不存在：这类错误只能靠重新加载页面恢复，
// 不能落回原地重试，否则用户会一直看到“请重试”。
describe('dock panel chunk failures', () => {
  it('treats a missing hashed chunk as a stale page that needs a reload', () => {
    expect(
      isStaleChunkError(
        new TypeError('Failed to fetch dynamically imported module: file:///app/assets/BrowserPanel-BtcKdz__.js')
      )
    ).toBe(true)
    expect(isStaleChunkError(new Error('Unable to preload CSS for file:///app/assets/BrowserPanel-Bm3mZZJK.css'))).toBe(
      true
    )
  })

  it('leaves ordinary render errors to the in-place retry', () => {
    expect(isStaleChunkError(new TypeError("Cannot read properties of null (reading 'call')"))).toBe(false)
    expect(isStaleChunkError('boom')).toBe(false)
  })
})
