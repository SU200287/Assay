import { shell, systemPreferences } from 'electron'
import type {
  ComputerActionParams,
  ComputerActionResult,
  ComputerCapabilities,
  ComputerLaunchResult,
  ComputerListAppsResult,
  ComputerListWindowsResult,
  ComputerPermissions,
  ComputerSnapshotParams,
  ComputerSnapshotResult
} from '@antumi/protocol'
import { HostError } from '../browser/host-error'
import type { ComputerProvider } from './provider'

const REASON =
  'macOS 桌面控制需要随应用打包的 Swift 辅助程序；当前版本尚未内置，因此只能报告辅助功能与屏幕录制权限，不能读取或操作其他应用。'

const UNSUPPORTED: ComputerCapabilities['supports'] = {
  apps: { list: false, bundleIds: false, pids: false, launch: false },
  windows: { list: false, targetById: false, targetByIndex: false, focus: false, moveResize: false },
  observation: { screenshot: false, annotatedScreenshot: false, elementFrames: false, ocr: false },
  actions: { click: false, typeText: false, pressKey: false, hotkey: false, pasteText: false, scroll: false, drag: false, setValue: false, performAction: false },
  surfaces: { menus: false, dialogs: false, dock: false, menubar: false },
  input: { background: false }
}

// macOS keeps the same provider surface as Windows, but this build has no controller. Availability
// and permission state are real: they come from macOS itself, not from a stub that claims control.
export class MacComputerProvider implements ComputerProvider {
  async capabilities(): Promise<ComputerCapabilities> {
    const permissions = this.readPermissions()
    return {
      available: false,
      platform: 'darwin',
      provider: 'assay-computer-use-macos',
      providerVersion: '0.0.0',
      protocolVersion: 1,
      reason: REASON,
      permissions: { accessibility: permissions.accessibility, screenRecording: permissions.screenRecording ?? null },
      supports: UNSUPPORTED
    }
  }

  async permissions(open: boolean): Promise<ComputerPermissions> {
    const permissions = this.readPermissions()
    if (open) {
      const pane = permissions.accessibility === false ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'
      void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`).catch(() => {})
    }
    return {
      platform: 'darwin',
      accessibility: permissions.accessibility,
      screenRecording: permissions.screenRecording ?? null,
      note: '请在“系统设置 → 隐私与安全性”中允许 Workbench 使用辅助功能和屏幕录制；本版本尚未内置控制辅助程序。'
    }
  }

  async listApps(_allowedMonitors?: string[]): Promise<ComputerListAppsResult> {
    throw new HostError('unsupported_capability', REASON)
  }

  async listWindows(_app?: string, _allowedMonitors?: string[]): Promise<ComputerListWindowsResult> {
    throw new HostError('unsupported_capability', REASON)
  }

  async launch(): Promise<ComputerLaunchResult> {
    throw new HostError('unsupported_capability', REASON)
  }

  async snapshot(): Promise<ComputerSnapshotResult> {
    throw new HostError('unsupported_capability', REASON)
  }

  async action(): Promise<ComputerActionResult> {
    throw new HostError('unsupported_capability', REASON)
  }

  dispose(): void {}

  private readPermissions(): { accessibility: boolean; screenRecording: boolean | null } {
    const accessibility = systemPreferences.isTrustedAccessibilityClient(false)
    const status = systemPreferences.getMediaAccessStatus('screen')
    return {
      accessibility,
      screenRecording: status === 'granted' ? true : status === 'denied' || status === 'restricted' ? false : null
    }
  }
}

// Other desktop platforms: no sidecar, and no permission model to report.
export class UnavailableComputerProvider implements ComputerProvider {
  async capabilities(): Promise<ComputerCapabilities> {
    return {
      available: false,
      platform: process.platform,
      provider: 'assay-computer-use-unsupported',
      providerVersion: '0.0.0',
      protocolVersion: 1,
      reason: `当前系统（${process.platform}）没有可用的桌面控制实现。`,
      supports: UNSUPPORTED
    }
  }

  async permissions(): Promise<ComputerPermissions> {
    return { platform: process.platform, accessibility: null, screenRecording: null, note: null }
  }

  async listApps(_allowedMonitors?: string[]): Promise<ComputerListAppsResult> { throw new HostError('unsupported_capability', `当前系统（${process.platform}）没有可用的桌面控制实现`) }
  async listWindows(_app?: string, _allowedMonitors?: string[]): Promise<ComputerListWindowsResult> { throw new HostError('unsupported_capability', `当前系统（${process.platform}）没有可用的桌面控制实现`) }
  async launch(): Promise<ComputerLaunchResult> { throw new HostError('unsupported_capability', `当前系统（${process.platform}）没有可用的桌面控制实现`) }
  async snapshot(): Promise<ComputerSnapshotResult> { throw new HostError('unsupported_capability', `当前系统（${process.platform}）没有可用的桌面控制实现`) }
  async action(): Promise<ComputerActionResult> { throw new HostError('unsupported_capability', `当前系统（${process.platform}）没有可用的桌面控制实现`) }
  dispose(): void {}
}
