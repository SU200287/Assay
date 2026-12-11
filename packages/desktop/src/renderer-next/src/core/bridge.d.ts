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
      revealFile?: (candidates: string[]) => Promise<unknown>
      openFile?: (path: string) => Promise<unknown>
      pathForFile?: (file: File) => string
      visualizationCreate?: (document: string) => Promise<unknown>
      visualizationRemove?: (url: string) => Promise<unknown>
    }
  }
}
