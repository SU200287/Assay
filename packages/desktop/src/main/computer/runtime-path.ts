import { existsSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

// Vendored UI Automation runtime. From source it sits in the package's resources folder; packaged,
// electron-builder copies it under Resources/computer-use-windows (see electron-builder.yml).
export function computerRuntimeScriptPath(): string | null {
  if (process.platform !== 'win32') return null
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'computer-use-windows', 'runtime.ps1')]
    : [
        path.join(app.getAppPath(), 'resources', 'computer-use-windows', 'runtime.ps1'),
        // electron-vite may run from packages/desktop/out/main in preview.
        path.join(app.getAppPath(), '..', '..', 'resources', 'computer-use-windows', 'runtime.ps1'),
        path.join(process.cwd(), 'packages', 'desktop', 'resources', 'computer-use-windows', 'runtime.ps1')
      ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

// Windows PowerShell 5.1 is what ships with Windows; the script needs UIAutomationClient and
// System.Windows.Forms, which Windows PowerShell has and PowerShell 7 may not load by default.
export function windowsPowerShellPath(): string {
  const root = process.env.SystemRoot ?? process.env.windir
  if (root) {
    const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (existsSync(candidate)) return candidate
  }
  return 'powershell.exe'
}
