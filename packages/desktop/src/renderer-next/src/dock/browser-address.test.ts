import { describe, expect, it } from 'vitest'
import { browserAddressUrl, displayBrowserAddress } from './browser-address'

describe('browser address', () => {
  it('keeps explicit schemes and adds https to public hosts', () => {
    expect(browserAddressUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(browserAddressUrl('http://example.com')).toBe('http://example.com')
    expect(browserAddressUrl('example.com/docs')).toBe('https://example.com/docs')
    expect(browserAddressUrl('about:blank')).toBe('about:blank')
  })

  it('uses http for loopback and private-network development addresses', () => {
    expect(browserAddressUrl('localhost:3000')).toBe('http://localhost:3000')
    expect(browserAddressUrl('127.0.0.1:5173/app')).toBe('http://127.0.0.1:5173/app')
    expect(browserAddressUrl('[::1]:8080')).toBe('http://[::1]:8080')
    expect(browserAddressUrl('192.168.1.20:3000')).toBe('http://192.168.1.20:3000')
    expect(browserAddressUrl('dev.localhost:4000')).toBe('http://dev.localhost:4000')
  })

  it('treats an empty address as nothing to open', () => {
    expect(browserAddressUrl('   ')).toBeNull()
    expect(displayBrowserAddress('about:blank')).toBe('')
    expect(displayBrowserAddress('https://example.com')).toBe('https://example.com')
  })
})
