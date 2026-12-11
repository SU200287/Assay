import { describe, expect, it, vi } from 'vitest'

// windows-provider reaches runtime-path, which asks Electron for the app path. These tests only
// exercise its pure mapping/refusal helpers, so a minimal stand-in is enough.
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

import { HostError } from '../browser/host-error'
import {
  assertSystemShortcutAllowed,
  mapMonitor,
  mapRuntimeError,
  mapSnapshot,
  mapWindow,
  operationTool
} from './windows-provider'

describe('Windows computer-use mapping', () => {
  it('maps a monitor with negative virtual-screen offsets and scaling', () => {
    expect(mapMonitor({
      index: 1,
      id: '\\\\.\\DISPLAY2',
      primary: false,
      x: -1920,
      y: 0,
      width: 1920,
      height: 1080,
      workArea: { x: -1920, y: 0, width: 1920, height: 1032 },
      dpi: 144,
      scale: 1.5
    })).toEqual({
      index: 1,
      id: '\\\\.\\DISPLAY2',
      primary: false,
      x: -1920,
      y: 0,
      width: 1920,
      height: 1080,
      workArea: { x: -1920, y: 0, width: 1920, height: 1032 },
      dpi: 144,
      scale: 1.5
    })
    expect(mapMonitor({ index: 0, id: '' })).toBeNull()
  })

  it('maps windows on a secondary monitor without losing negative coordinates', () => {
    expect(mapWindow({
      id: 42,
      index: 0,
      title: 'Untitled - Notepad',
      x: -1600,
      y: 120,
      width: 800,
      height: 600,
      isMinimized: true,
      isOffscreen: false,
      screenIndex: 1,
      monitorId: '\\\\.\\DISPLAY2',
      dpi: 120
    })).toEqual({
      id: 42,
      index: 0,
      title: 'Untitled - Notepad',
      x: -1600,
      y: 120,
      width: 800,
      height: 600,
      isMinimized: true,
      isOffscreen: false,
      screenIndex: 1,
      monitorId: '\\\\.\\DISPLAY2',
      dpi: 120
    })
  })

  it('keeps element frames window-relative and reports the screenshot scale', () => {
    const result = mapSnapshot({
      app: { name: 'notepad', bundleId: 'notepad', pid: 7 },
      windowId: 99,
      windowTitle: 'Untitled - Notepad',
      windowBounds: { x: -800, y: 200, width: 400, height: 300 },
      isMinimized: false,
      isOffscreen: false,
      screenIndex: 1,
      monitorId: '\\\\.\\DISPLAY2',
      dpi: 192,
      snapshotId: 's1',
      treeLines: ['0 document "Text editor"'],
      elements: [{
        index: 0,
        localizedControlType: 'document',
        name: 'Text editor',
        isDisabled: false,
        frame: { x: 0, y: 0, width: 400, height: 300 }
      }],
      screenshotBase64: 'AAAA',
      screenshotFormat: 'png',
      screenshotWidth: 200,
      screenshotHeight: 150,
      screenshotScale: 0.5
    }, false)
    expect(result.snapshot.window.x).toBe(-800)
    expect(result.snapshot.window.screenIndex).toBe(1)
    expect(result.snapshot.window.monitorId).toBe('\\\\.\\DISPLAY2')
    expect(result.snapshot.elements[0]?.frame).toEqual({ x: 0, y: 0, width: 400, height: 300 })
    expect(result.screenshot).toMatchObject({ width: 200, height: 150, scale: 0.5 })
    expect(result.screenshotStatus.state).toBe('captured')
  })

  it('blocks synthesized system shortcuts unless the caller explicitly allows them', () => {
    expect(() => assertSystemShortcutAllowed('Alt+F4', false)).toThrow(HostError)
    expect(() => assertSystemShortcutAllowed('Win+L', false)).toThrow(HostError)
    expect(() => assertSystemShortcutAllowed('Ctrl+Shift+Esc', false)).toThrow(HostError)
    expect(() => assertSystemShortcutAllowed('Ctrl+S', false)).not.toThrow()
    expect(() => assertSystemShortcutAllowed('Alt+F4', true)).not.toThrow()
  })

  it('maps sidecar refusals to stable reasons', () => {
    expect(mapRuntimeError('monitor_not_allowed: target is on display 2').reason).toBe('monitor_not_allowed')
    expect(mapRuntimeError('sensitive_target: password manager app').reason).toBe('sensitive_target')
    expect(mapRuntimeError('appBlocked("1Password")').reason).toBe('app_blocked')
    expect(mapRuntimeError('window_not_focused: no input sent').reason).toBe('window_not_focused')
    expect(mapRuntimeError('background_unavailable: window minimized').reason).toBe('background_unavailable')
  })

  it('maps action kinds to the sidecar tool names', () => {
    expect(operationTool({ kind: 'click', x: 1, y: 2 })).toBe('click')
    expect(operationTool({ kind: 'hotkey', key: 'Ctrl+S' })).toBe('hotkey')
    expect(operationTool({ kind: 'setValue', elementIndex: 1, value: 'x' })).toBe('set_value')
  })
})
