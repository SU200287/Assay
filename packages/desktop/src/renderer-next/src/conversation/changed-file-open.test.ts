import { afterEach, describe, expect, it, vi } from 'vitest'
import { changedFileAbsolutePath, openChangedFile } from './changed-file-open'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('changedFileAbsolutePath', () => {
  it('joins a relative path with the workspace using the workspace separator', () => {
    expect(changedFileAbsolutePath('src/a.ts', 'E:\\Projects\\App')).toBe(
      'E:\\Projects\\App\\src\\a.ts'
    )
    expect(changedFileAbsolutePath('src/a.ts', '/home/me/app/')).toBe('/home/me/app/src/a.ts')
  })

  it('keeps an absolute path the agent reported', () => {
    expect(changedFileAbsolutePath('E:\\Projects\\App\\src\\a.ts', 'E:\\Projects\\App')).toBe(
      'E:\\Projects\\App\\src\\a.ts'
    )
    expect(changedFileAbsolutePath('/work/app/src/a.ts', '/work/app')).toBe('/work/app/src/a.ts')
    expect(changedFileAbsolutePath('\\\\server\\share\\a.ts', 'E:\\Projects\\App')).toBe(
      '\\\\server\\share\\a.ts'
    )
  })

  it('cannot locate a relative path without a workspace', () => {
    expect(changedFileAbsolutePath('src/a.ts', '')).toBeNull()
  })
})

describe('openChangedFile', () => {
  it('switches to the files tab, then asks it to open the current file', () => {
    const events: { name: string; detail: unknown }[] = []
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('window', {
      dispatchEvent: (event: Event) => {
        events.push({ name: event.type, detail: (event as CustomEvent).detail })
        return true
      },
      requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback)
    })

    expect(openChangedFile('src/a.ts', '/repo')).toBe(true)
    // 文件面板可能挂在别的页签上：先切页签，等它挂载两帧后再投递打开请求。
    expect(events).toEqual([{ name: 'assay:open-dock-tab', detail: { tab: 'files' } }])
    frames.shift()?.(0)
    expect(events).toHaveLength(1)
    frames.shift()?.(0)
    expect(events[1]).toEqual({ name: 'assay:open-file', detail: { path: '/repo/src/a.ts' } })
  })

  it('does not touch the dock when the path cannot be located', () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent, requestAnimationFrame: vi.fn() })
    expect(openChangedFile('src/a.ts', '')).toBe(false)
    expect(dispatchEvent).not.toHaveBeenCalled()
  })
})
