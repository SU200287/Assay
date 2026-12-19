import { describe, expect, it } from 'vitest'
import type { UpdateState } from '../../../shared/app-update'
import { CARD_UPDATE, rankSettingsSearch, resolveSettingsSearchTarget } from './settings-search'
import { downloadProgressText, formatBytes, updateCardKey, updateErrorText, updateOffered } from './update-state'

function state(change: Partial<UpdateState> = {}): UpdateState {
  return {
    current: '0.22.4',
    status: 'available',
    latest: { version: '0.23.0', notes: '', page: 'https://example.com', download: null },
    canInstall: true,
    progress: null,
    downloadedBytes: 0,
    totalBytes: null,
    downloadedPath: null,
    error: null,
    blockers: [],
    checkedAt: null,
    automatic: true,
    prerelease: false,
    skipped: null,
    mirror: '',
    ...change
  }
}

describe('updateOffered', () => {
  it('offers a newer version unless it was skipped, and always shows work under way', () => {
    expect(updateOffered(null)).toBe(false)
    expect(updateOffered(state())).toBe(true)
    expect(updateOffered(state({ status: 'none', latest: null }))).toBe(false)
    expect(updateOffered(state({ skipped: '0.23.0' }))).toBe(false)
    expect(updateOffered(state({ status: 'downloading', skipped: '0.23.0', progress: 0.4 }))).toBe(true)
    expect(updateOffered(state({ status: 'installing', skipped: '0.23.0' }))).toBe(true)
  })
})

describe('updateCardKey', () => {
  it('shows the card for a new version and re-shows progress after download starts', () => {
    expect(updateCardKey(null)).toBeNull()
    expect(updateCardKey(state({ status: 'none', latest: null }))).toBeNull()
    expect(updateCardKey(state())).toBe('0.23.0:notice')
    expect(updateCardKey(state({ status: 'downloading', progress: 0.3 }))).toBe('0.23.0:active')
    expect(updateCardKey(state({ status: 'ready', downloadedPath: 'C:/x/Assay-0.23.0.exe' }))).toBe('0.23.0:active')
    expect(updateCardKey(state({ skipped: '0.23.0' }))).toBeNull()
  })
})

describe('download progress text', () => {
  it('shows percent with received and total size, or bytes alone when the size is unknown', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1536)).toBe('2 KB')
    expect(formatBytes(12 * 1024 * 1024)).toBe('12.0 MB')
    expect(downloadProgressText(state({ status: 'downloading', progress: 0.5, downloadedBytes: 62_537_537, totalBytes: 125_075_074 }))).toContain('50%')
    expect(downloadProgressText(state({ status: 'downloading', progress: null, downloadedBytes: 2048, totalBytes: null }))).toBe('正在下载更新（2 KB）')
  })
})

describe('updateErrorText', () => {
  it('explains network, digest and install failures in Chinese', () => {
    expect(updateErrorText('net::ERR_CONNECTION_TIMED_OUT')).toContain('连不上更新服务器')
    expect(updateErrorText('This operation was aborted')).toContain('超时')
    expect(updateErrorText('GitHub 404')).toContain('尚未发布版本')
    expect(updateErrorText('GitHub 403')).toContain('限流')
    expect(updateErrorText('digest-mismatch')).toContain('校验失败')
    expect(updateErrorText('agents-running')).toContain('会话正在运行')
    expect(updateErrorText('not-installed')).toContain('手动安装')
    expect(updateErrorText('custom-error')).toBe('custom-error')
  })
})

describe('update settings search', () => {
  it('finds the update card and its rows in the general category', () => {
    expect(rankSettingsSearch('检查更新')[0]?.doc.id).toBe('row-update-check')
    const card = rankSettingsSearch('软件更新').find((hit) => hit.doc.id === `card-${CARD_UPDATE.id}`)
    expect(card).toBeDefined()
    if (!card) return
    expect(resolveSettingsSearchTarget(card.doc)).toEqual({
      sectionId: 'general',
      anchorId: `settings-${CARD_UPDATE.id}`
    })
  })
})
