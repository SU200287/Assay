import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Runs the real sidecar functions under Windows PowerShell, because the mapping from window-local
// coordinates to virtual-screen pixels (and the refusal rules) lives in runtime.ps1, not in TypeScript.
const runtime = path.resolve(process.cwd(), 'packages/desktop/resources/computer-use-windows/runtime.ps1')
const powerShell = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)
const runnable = process.platform === 'win32' && existsSync(runtime) && existsSync(powerShell)

type Probe = {
  pointer: [number, number]
  outside: string | null
  referenceMatch: string | null
  referenceMismatch: string | null
  monitors: Array<{ index: number; id: string; primary: boolean; width: number; height: number; dpi: number | null }>
  blocked: string | null
  sensitive: string | null
  safe: string | null
}

let cached: Probe | null = null

function probe(): Probe {
  if (cached) return cached
  const command = [
    '$ErrorActionPreference="Stop"',
    '. $env:ORCA_RUNTIME_PATH',
    // A window on a secondary monitor left of the primary: the mapped x must stay negative.
    '$frame=[pscustomobject]@{x=-1920.0;y=100.0;width=800.0;height=600.0}',
    '$p=Get-OrcaPointerPoint $null $null 10 20 "x" "y" $frame',
    '$outside=$null',
    'try { [void](Get-OrcaPointerPoint $null $null 1000 20 "x" "y" $frame) } catch { $outside=[string]$_.Exception.Message }',
    '$referenceMatch=$null',
    'try { Assert-OrcaWindowReference $frame 800 600 } catch { $referenceMatch=[string]$_.Exception.Message }',
    '$referenceMismatch=$null',
    'try { Assert-OrcaWindowReference $frame 900 600 } catch { $referenceMismatch=[string]$_.Exception.Message }',
    '$monitors=@(Get-OrcaMonitors)',
    '$blocked=$null',
    'try { [void](Assert-OrcaProcessAllowed ([pscustomobject]@{ProcessName="1Password";MainWindowTitle="";Id=1}) "Vault") } catch { $blocked=[string]$_.Exception.Message }',
    '$sensitive=Get-OrcaSensitiveTargetReason ([pscustomobject]@{ProcessName="chrome";MainWindowTitle="Saved passwords";Id=2}) $null "Saved passwords - Google Chrome"',
    '$safe=Get-OrcaSensitiveTargetReason ([pscustomobject]@{ProcessName="notepad";MainWindowTitle="Untitled";Id=3}) $null "Untitled - Notepad"',
    '[pscustomobject]@{pointer=@([int]$p.x,[int]$p.y);outside=$outside;referenceMatch=$referenceMatch;referenceMismatch=$referenceMismatch;monitors=$monitors;blocked=$blocked;sensitive=$sensitive;safe=$safe} | ConvertTo-Json -Depth 6 -Compress'
  ].join('; ')
  const result = spawnSync(
    powerShell,
    ['-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass', '-Command', command],
    {
      env: { ...process.env, ORCA_RUNTIME_PATH: runtime },
      encoding: 'utf8',
      timeout: 60_000
    }
  )
  if (result.status !== 0) {
    throw new Error(`sidecar probe failed (${result.status}): ${result.stderr || result.stdout}`)
  }
  const line = result.stdout.split('\n').reverse().find((value) => value.trim().startsWith('{"pointer"'))
  if (!line) throw new Error(`sidecar probe returned no result: ${result.stdout}`)
  cached = JSON.parse(line) as Probe
  return cached
}

describe.skipIf(!runnable)('Windows sidecar coordinate mapping and refusals', () => {
  it('maps window-local points onto a negative-coordinate secondary monitor', () => {
    const result = probe()
    expect(result.pointer).toEqual([-1910, 120])
  })

  it('refuses points outside the target window', () => {
    expect(probe().outside).toContain('outside the target window')
  })

  it('refuses coordinate input after the window was resized', () => {
    expect(probe().referenceMatch).toBeNull()
    expect(probe().referenceMismatch).toContain('window_changed')
  })

  it('enumerates at least one monitor with a stable device id', () => {
    const monitors = probe().monitors
    expect(monitors.length).toBeGreaterThanOrEqual(1)
    expect(monitors[0]?.id).toMatch(/DISPLAY\d+/)
    expect(monitors[0]?.width).toBeGreaterThan(0)
    expect(monitors[0]?.height).toBeGreaterThan(0)
  })

  it('refuses password managers and browser password pages, but not ordinary apps', () => {
    const result = probe()
    expect(result.blocked).toContain('appBlocked')
    expect(result.sensitive).toContain('password')
    expect(result.safe).toBeNull()
  })
})
