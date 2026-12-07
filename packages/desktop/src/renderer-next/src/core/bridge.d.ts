// The one preload call the new shell needs until its own bridge exists. The old renderer declares
// the full surface; the shell only reads the core endpoint.
export {}

declare global {
  interface Window {
    antumi?: {
      getCoreEndpoint?: () => Promise<unknown>
    }
  }
}
