// The one preload call the new shell needs until its own bridge exists. The old renderer declares
// the full surface; the shell only reads the core endpoint.
export {}

declare global {
  interface Window {
    antumi?: {
      getCoreEndpoint?: () => Promise<unknown>
      pickFolder?: (defaultPath?: string, title?: string) => Promise<unknown>
      browserShow?: (tabId: string | null) => Promise<unknown>
      browserBounds?: (bounds: { x: number; y: number; width: number; height: number }) => void
      browserOccluded?: (occluded: boolean) => Promise<unknown>
      onBrowserFocused?: (listener: (event: unknown) => void) => () => void
      revealFile?: (candidates: string[]) => Promise<unknown>
      openFile?: (path: string) => Promise<unknown>
      openWithApps?: () => Promise<unknown>
      openWith?: (path: string, app: string) => Promise<unknown>
      pathForFile?: (file: File) => string
      notify?: (notice: unknown) => Promise<unknown>
      onNotificationClick?: (listener: (target: unknown) => void) => () => void
      visualizationCreate?: (document: string) => Promise<unknown>
      visualizationRemove?: (url: string) => Promise<unknown>
      platform?: string
      appVersion?: () => Promise<unknown>
      updateState?: () => Promise<unknown>
      checkForUpdate?: () => Promise<unknown>
      downloadUpdate?: () => Promise<unknown>
      revealUpdate?: () => Promise<unknown>
      installUpdate?: (confirmed?: string[]) => Promise<unknown>
      skipUpdate?: (version: string | null) => Promise<unknown>
      setUpdateAutomatic?: (automatic: boolean) => Promise<unknown>
      setUpdatePrerelease?: (prerelease: boolean) => Promise<unknown>
      setUpdateMirror?: (mirror: string) => Promise<unknown>
      onUpdate?: (listener: (state: unknown) => void) => () => void
    }
  }
}
