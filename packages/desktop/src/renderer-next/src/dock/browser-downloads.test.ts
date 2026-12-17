import { describe, expect, it } from 'vitest'
import type { BrowserDownload } from '@antumi/protocol'
import { activeDownloadCount, downloadPercent, downloadSize } from './browser-downloads'

function download(overrides: Partial<BrowserDownload> = {}): BrowserDownload {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    tabId: '00000000-0000-4000-8000-000000000002',
    conversationId: null,
    url: 'https://example.com/file.zip',
    filename: 'file.zip',
    path: '/tmp/file.zip',
    receivedBytes: 0,
    totalBytes: 0,
    state: 'progressing',
    paused: false,
    startedAt: 0,
    finishedAt: null,
    ...overrides
  }
}

describe('browser downloads', () => {
  it('formats sizes and progress for the list', () => {
    expect(downloadSize(512)).toBe('512 B')
    expect(downloadSize(1536)).toBe('1.5 KB')
    expect(downloadSize(20 * 1024 ** 2)).toBe('20 MB')
    expect(downloadPercent({ receivedBytes: 25, totalBytes: 100 })).toBe(25)
    expect(downloadPercent({ receivedBytes: 1, totalBytes: 0 })).toBeNull()
  })

  it('counts only downloads still progressing', () => {
    expect(
      activeDownloadCount([
        download(),
        download({ state: 'completed', finishedAt: 1 }),
        download({ state: 'progressing' })
      ])
    ).toBe(2)
  })
})
