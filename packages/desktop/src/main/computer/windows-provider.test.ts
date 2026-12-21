import { describe, expect, it, vi } from 'vitest'

// windows-provider reaches runtime-path, which asks Electron for the app path. These tests only
// exercise its pure mapping/refusal helpers, so a minimal stand-in is enough.
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

import { HostError } from '../browser/host-error'
import {
  WindowsComputerProvider,
  actionCoordinateSpace,
  assertSystemShortcutAllowed,
  mapCoordinatePoint,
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

  it('maps screenshot pixels and relative coordinates into window pixels', () => {
    const reference = { windowWidth: 400, windowHeight: 300, screenshot: { width: 200, height: 150, scale: 0.5 } }
    expect(mapCoordinatePoint('screenshot', 100, 75, reference)).toEqual({ x: 200, y: 150 })
    expect(mapCoordinatePoint('relative', 500, 250, reference)).toEqual({ x: 200, y: 75 })
    expect(mapCoordinatePoint('relative', 999, 999, reference)).toEqual({ x: 399, y: 299 })
    expect(mapCoordinatePoint('window', 12, 34, reference)).toEqual({ x: 12, y: 34 })
    expect(() => mapCoordinatePoint('screenshot', 200, 10, reference)).toThrow(HostError)
    expect(() => mapCoordinatePoint('screenshot', 10, 10, { ...reference, screenshot: null })).toThrow(HostError)
    expect(() => mapCoordinatePoint('relative', 10.5, 10, reference)).toThrow(HostError)
    expect(actionCoordinateSpace({ kind: 'click', x: 1, y: 2 })).toBe('screenshot')
    expect(actionCoordinateSpace({ kind: 'click', x: 1, y: 2, coordinateSpace: 'relative' })).toBe('relative')
    expect(actionCoordinateSpace({ kind: 'click', elementIndex: 1 })).toBeNull()
  })
})

describe('WindowsComputerProvider snapshot and coordinate contract', () => {
  const rawSnapshot = (id = 's1') => ({
    ok: true,
    snapshot: {
      app: { name: 'notepad', bundleId: 'notepad', pid: 42 },
      windowId: 7,
      windowTitle: 'Untitled - Notepad',
      windowBounds: { x: 10, y: 20, width: 400, height: 300 },
      snapshotId: id,
      treeLines: ['0 document "Text editor"', '1 button "Save"'],
      elements: [
        { index: 0, localizedControlType: 'document', name: 'Text editor', runtimeId: [1], isDisabled: false, frame: { x: 0, y: 0, width: 400, height: 300 } },
        { index: 1, localizedControlType: 'button', name: 'Save', runtimeId: [2], isDisabled: false, frame: { x: 10, y: 10, width: 80, height: 30 } }
      ],
      screenshotBase64: 'AAAA',
      screenshotFormat: 'png',
      screenshotWidth: 200,
      screenshotHeight: 150,
      screenshotScale: 0.5
    }
  })

  function fakeProvider(actionResponse: (operation: Record<string, unknown>) => Record<string, unknown> = () => ({
    ok: true,
    action: { path: 'accessibility', actionName: 'Invoke', fallbackReason: null, delivery: 'background' }
  })) {
    const calls: Record<string, unknown>[] = []
    const provider = new WindowsComputerProvider('C:\\fake-runtime.ps1', () => ({
      request: async (operation: Record<string, unknown>) => {
        calls.push(operation)
        if (operation.tool === 'get_app_state') {
          const raw = rawSnapshot('s1')
          if (operation.noScreenshot === true) {
            delete (raw.snapshot as Record<string, unknown>).screenshotBase64
            delete (raw.snapshot as Record<string, unknown>).screenshotWidth
            delete (raw.snapshot as Record<string, unknown>).screenshotHeight
          }
          return raw
        }
        return actionResponse(operation)
      },
      dispose() {}
    }))
    return { provider, calls }
  }

  it('binds an element action to the latest snapshot and rejects stale ids', async () => {
    const { provider, calls } = fakeProvider()
    await provider.snapshot({ app: 'notepad' })
    const result = await provider.action({
      app: 'notepad',
      snapshotId: 's1',
      observe: 'none',
      action: { kind: 'click', elementIndex: 1 }
    })
    expect(result.snapshot).toBeUndefined()
    expect(calls.at(-1)).toMatchObject({ tool: 'click', element: { index: 1, runtimeId: [2] }, observe: 'none' })
    await expect(provider.action({
      app: 'notepad',
      snapshotId: 'old',
      action: { kind: 'click', elementIndex: 1 }
    })).rejects.toMatchObject({ reason: 'stale_snapshot' })
    await expect(provider.action({
      app: 'notepad',
      action: { kind: 'click', elementIndex: 1 }
    })).rejects.toMatchObject({ reason: 'snapshot_required' })
    await expect(provider.action({
      app: 'notepad',
      action: { kind: 'drag', fromElementIndex: 0, toElementIndex: 1 }
    })).rejects.toMatchObject({ reason: 'snapshot_required' })
  })

  it('converts screenshot coordinates for the sidecar and records the window reference', async () => {
    const { provider, calls } = fakeProvider()
    await provider.snapshot({ app: 'notepad' })
    await provider.action({
      app: 'notepad',
      snapshotId: 's1',
      observe: 'none',
      action: { kind: 'click', x: 100, y: 75, coordinateSpace: 'screenshot' }
    })
    expect(calls.at(-1)).toMatchObject({
      tool: 'click',
      x: 200,
      y: 150,
      referenceWindowWidth: 400,
      referenceWindowHeight: 300,
      observe: 'none'
    })
    await provider.action({
      app: 'notepad',
      snapshotId: 's1',
      action: { kind: 'scroll', x: 500, y: 250, direction: 'down', coordinateSpace: 'relative' }
    })
    expect(calls.at(-1)).toMatchObject({ x: 200, y: 75, referenceWindowWidth: 400, referenceWindowHeight: 300 })
    await provider.action({
      app: 'notepad',
      action: { kind: 'click', x: 30, y: 40, coordinateSpace: 'window' }
    })
    expect(calls.at(-1)).toMatchObject({ x: 30, y: 40 })
  })

  it('requires a fresh screenshot for screenshot coordinates and accepts window coordinates without one', async () => {
    const { provider } = fakeProvider()
    await provider.snapshot({ app: 'notepad', noScreenshot: true })
    await expect(provider.action({
      app: 'notepad',
      snapshotId: 's1',
      action: { kind: 'click', x: 10, y: 10 }
    })).rejects.toMatchObject({ reason: 'screenshot_required' })
    await expect(provider.action({ app: 'notepad', action: { kind: 'click', x: 10, y: 10, coordinateSpace: 'relative' } }))
      .rejects.toMatchObject({ reason: 'snapshot_required' })
    await expect(provider.action({ app: 'notepad', snapshotId: 's1', action: { kind: 'click', x: 10, y: 10, coordinateSpace: 'relative' } }))
      .resolves.toBeDefined()
    await expect(provider.action({ app: 'notepad', snapshotId: 'old', action: { kind: 'click', x: 10, y: 10 } }))
      .rejects.toMatchObject({ reason: 'stale_snapshot' })
    await expect(provider.action({ app: 'notepad', action: { kind: 'click', x: 10, y: 10, coordinateSpace: 'window' } }))
      .resolves.toBeDefined()
  })

  it('passes hover, hold, drag options and scroll deltas to the sidecar', async () => {
    const { provider, calls } = fakeProvider()
    await provider.snapshot({ app: 'notepad' })
    await provider.action({ app: 'notepad', snapshotId: 's1', action: { kind: 'mouseMove', elementIndex: 1 } })
    expect(calls.at(-1)).toMatchObject({ tool: 'mouse_move', element: { index: 1, runtimeId: [2] } })
    await provider.action({ app: 'notepad', snapshotId: 's1', action: { kind: 'mouseMove', x: 100, y: 75 } })
    expect(calls.at(-1)).toMatchObject({ tool: 'mouse_move', x: 200, y: 150 })
    await provider.action({ app: 'notepad', snapshotId: 's1', action: { kind: 'click', x: 100, y: 75, holdMs: 800 } })
    expect(calls.at(-1)).toMatchObject({ tool: 'click', x: 200, y: 150, hold_ms: 800 })
    await provider.action({
      app: 'notepad',
      snapshotId: 's1',
      action: { kind: 'drag', fromX: 10, fromY: 20, toX: 30, toY: 40, mouseButton: 'right', durationMs: 400, steps: 20 }
    })
    expect(calls.at(-1)).toMatchObject({
      tool: 'drag',
      from_x: 20,
      from_y: 40,
      to_x: 60,
      to_y: 80,
      mouse_button: 'right',
      drag_duration_ms: 400,
      drag_steps: 20
    })
    await provider.action({ app: 'notepad', snapshotId: 's1', action: { kind: 'scroll', x: 10, y: 20, deltaLinesY: 3 } })
    expect(calls.at(-1)).toMatchObject({ tool: 'scroll', x: 20, y: 40, delta_lines_y: 3 })
    expect(operationTool({ kind: 'mouseMove', x: 1, y: 2 })).toBe('mouse_move')
    expect(actionCoordinateSpace({ kind: 'mouseMove', x: 1, y: 2 })).toBe('screenshot')
  })

  it('replaces the cached snapshot when an action observes the interface', async () => {
    const { provider } = fakeProvider(() => ({ ...rawSnapshot('s2'), action: { path: 'accessibility', actionName: 'Invoke', fallbackReason: null } }))
    await provider.snapshot({ app: 'notepad' })
    const observed = await provider.action({ app: 'notepad', snapshotId: 's1', observe: 'tree', action: { kind: 'click', elementIndex: 0 } })
    expect(observed.snapshot?.id).toBe('s2')
    await expect(provider.action({ app: 'notepad', snapshotId: 's1', action: { kind: 'click', elementIndex: 0 } }))
      .rejects.toMatchObject({ reason: 'stale_snapshot' })
    await expect(provider.action({ app: 'notepad', snapshotId: 's2', action: { kind: 'click', elementIndex: 0 } }))
      .resolves.toBeDefined()
  })
})
