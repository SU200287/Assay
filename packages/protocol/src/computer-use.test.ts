import { describe, expect, it } from 'vitest'
import {
  ComputerActionParams,
  ComputerActionResult,
  ComputerAuditEntry,
  ComputerCapabilities,
  ComputerSnapshotParams,
  ComputerWindow
} from './computer-use'

const supports = {
  apps: { list: true, bundleIds: false, pids: true, launch: true },
  windows: { list: true, targetById: true, targetByIndex: true, focus: false, moveResize: false },
  observation: { screenshot: true, annotatedScreenshot: false, elementFrames: true, ocr: false },
  actions: {
    click: true,
    typeText: true,
    pressKey: true,
    hotkey: true,
    pasteText: true,
    scroll: true,
    drag: true,
    setValue: true,
    performAction: true
  },
  surfaces: { menus: false, dialogs: false, dock: false, menubar: false }
}

describe('computer-use protocol', () => {
  it('carries monitor enumeration and per-window monitor identity', () => {
    const capabilities = ComputerCapabilities.parse({
      available: true,
      platform: 'win32',
      provider: 'assay-computer-use-windows',
      providerVersion: '1.0.0',
      protocolVersion: 1,
      supports,
      monitors: [{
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
      }]
    })
    expect(capabilities.monitors?.[0]).toMatchObject({ id: '\\\\.\\DISPLAY2', x: -1920, scale: 1.5 })

    expect(ComputerWindow.parse({
      id: 7,
      index: 0,
      title: 'Untitled',
      x: -800,
      y: 0,
      width: 800,
      height: 600,
      isMinimized: false,
      isOffscreen: false,
      screenIndex: 1,
      monitorId: '\\\\.\\DISPLAY2',
      dpi: 144
    }).monitorId).toBe('\\\\.\\DISPLAY2')
  })

  it('accepts an injected monitor scope only as a list of ids', () => {
    expect(ComputerSnapshotParams.safeParse({ app: 'notepad', allowedMonitors: ['\\\\.\\DISPLAY1'] }).success).toBe(true)
    expect(ComputerSnapshotParams.safeParse({ app: 'notepad', allowedMonitors: '\\\\.\\DISPLAY1' }).success).toBe(false)
    expect(ComputerActionParams.safeParse({
      app: 'notepad',
      action: { kind: 'click', x: 10, y: 20 },
      allowedMonitors: ['\\\\.\\DISPLAY1']
    }).success).toBe(true)
  })

  it('accepts coordinate spaces, snapshot ids and on-demand observation', () => {
    expect(ComputerActionParams.safeParse({
      app: 'notepad',
      snapshotId: 'snap-1',
      observe: 'none',
      action: { kind: 'click', x: 10, y: 20, coordinateSpace: 'screenshot' }
    }).success).toBe(true)
    expect(ComputerActionParams.safeParse({
      app: 'notepad',
      action: { kind: 'drag', fromX: 0, fromY: 0, toX: 999, toY: 999, coordinateSpace: 'relative' }
    }).success).toBe(true)
    expect(ComputerActionParams.safeParse({
      app: 'notepad',
      action: { kind: 'click', x: 10, y: 20, coordinateSpace: 'screen' }
    }).success).toBe(false)
    expect(ComputerActionParams.safeParse({
      app: 'notepad',
      observe: 'always',
      action: { kind: 'key', key: 'Return' }
    }).success).toBe(false)
    expect(ComputerActionResult.safeParse({
      action: { path: 'accessibility', actionName: 'Invoke', fallbackReason: null }
    }).success).toBe(true)
  })

  it('records audit outcomes without any typed content field', () => {
    const entry = ComputerAuditEntry.parse({
      id: 'a1',
      at: '2026-12-09T10:00:00.000Z',
      method: 'action',
      app: 'notepad',
      windowId: 7,
      action: 'typeText',
      outcome: 'refused',
      code: 'sensitive_target',
      detail: 'blocked',
      path: null,
      delivery: null
    })
    expect(entry).not.toHaveProperty('text')
    expect(ComputerAuditEntry.safeParse({ ...entry, outcome: 'maybe' }).success).toBe(false)
  })
})
