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

// What the desktop app exposes over its host socket. Windows runs a UIA sidecar; macOS reports
// availability and permission state but has no helper in this build; other platforms are unavailable.
export type ComputerProvider = {
  capabilities(): Promise<ComputerCapabilities>
  permissions(open: boolean): Promise<ComputerPermissions>
  // allowedMonitors 是用户在设置里允许的显示器 id；缺省/空表示所有显示器。
  listApps(allowedMonitors?: string[]): Promise<ComputerListAppsResult>
  listWindows(app: string, allowedMonitors?: string[]): Promise<ComputerListWindowsResult>
  launch(app: string, activate: boolean): Promise<ComputerLaunchResult>
  snapshot(params: ComputerSnapshotParams): Promise<ComputerSnapshotResult>
  action(params: ComputerActionParams): Promise<ComputerActionResult>
  dispose(): void
}
