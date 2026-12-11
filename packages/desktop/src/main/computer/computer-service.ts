import type { ComputerProvider } from './provider'
import { MacComputerProvider, UnavailableComputerProvider } from './macos-provider'
import { WindowsComputerProvider } from './windows-provider'

// One provider for the app's lifetime. Windows starts its PowerShell sidecar lazily on the first
// call, so opening the app does not pay for Add-Type unless the user turns desktop control on.
export function createComputerProvider(): ComputerProvider {
  if (process.platform === 'win32') return new WindowsComputerProvider()
  if (process.platform === 'darwin') return new MacComputerProvider()
  return new UnavailableComputerProvider()
}
