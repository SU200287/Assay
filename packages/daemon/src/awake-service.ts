import { spawn, spawnSync, type ChildProcess } from 'node:child_process'

const RETRY_MS = 30_000
// systemd-inhibit grew the idle lock in systemd 257; older releases keep the screen as they did.
const SYSTEMD_IDLE_MIN = 257

export type AwakeBackendStatus = {
  active: boolean
  supported: boolean
  problem: string | null
  screenSupported?: boolean
}

type SpawnProcess = (
  file: string,
  args: string[],
  options: { stdio: ['pipe', 'ignore', 'ignore']; windowsHide: boolean }
) => ChildProcess

// ES_SYSTEM_REQUIRED keeps the machine awake; ES_DISPLAY_REQUIRED also keeps the screen on.
function windowsAssertion(screen: boolean): string {
  const flags = screen
    ? '$continuous -bor $systemRequired -bor $displayRequired'
    : '$continuous -bor $systemRequired'
  return `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AntumiAwake {
  [DllImport("kernel32.dll")]
  public static extern uint SetThreadExecutionState(uint flags);
}
'@
$continuous = 0x80000000
$systemRequired = 0x00000001
${screen ? '$displayRequired = 0x00000002\n' : ''}while ($true) {
  [AntumiAwake]::SetThreadExecutionState(${flags}) | Out-Null
  Start-Sleep -Seconds 30
}
`
}

// `idleSupported`: the Linux daemon can ask systemd-inhibit to hold the display on as well.
export function awakeCommand(
  platform: NodeJS.Platform,
  screen: boolean,
  idleSupported: boolean
): { file: string; args: string[] } | null {
  if (platform === 'darwin') return { file: '/usr/bin/caffeinate', args: ['-i', '-s', ...(screen ? ['-d'] : [])] }
  if (platform === 'linux') {
    return {
      file: 'systemd-inhibit',
      args: [
        `--what=sleep:handle-lid-switch${screen && idleSupported ? ':idle' : ''}`,
        '--why=Assay agent is working',
        '--mode=block',
        'cat'
      ]
    }
  }
  if (platform === 'win32') {
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', windowsAssertion(screen)]
    }
  }
  return null
}

function detectLinuxSystemdMajor(): number | null {
  if (process.platform !== 'linux') return null
  try {
    const result = spawnSync('systemctl', ['--version'], { encoding: 'utf8', timeout: 1500, windowsHide: true })
    const match = /^systemd\s+(\d+)/.exec((result.stdout ?? '').trim())
    return match ? Number(match[1]) : null
  } catch {
    return null
  }
}

export class AwakeService {
  private process: ChildProcess | null = null
  private desired = false
  private screen = false
  private leaseTimer: NodeJS.Timeout | null = null
  private retryTimer: NodeJS.Timeout | null = null
  private problem: string | null = null
  private readonly supported: boolean
  private readonly screenSupported: boolean
  private readonly idleSupported: boolean

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly spawnProcess: SpawnProcess = spawn,
    linuxSystemdMajor: number | null = detectLinuxSystemdMajor()
  ) {
    const idle = platform === 'linux' && linuxSystemdMajor !== null && linuxSystemdMajor >= SYSTEMD_IDLE_MIN
    this.idleSupported = idle
    this.supported = awakeCommand(platform, false, idle) !== null
    this.screenSupported = platform === 'darwin' || platform === 'win32' || idle
  }

  set(active: boolean, leaseMs: number, screen = false): AwakeBackendStatus {
    const nextScreen = active && screen && this.screenSupported
    // Changing whether the display is held needs a new assertion process; an active one is replaced.
    const relaunch = this.process !== null && nextScreen !== this.screen
    this.screen = nextScreen
    this.desired = active
    this.clearLease()
    if (!active) {
      this.stop()
      return this.status()
    }
    this.leaseTimer = setTimeout(() => {
      this.desired = false
      this.stop()
    }, leaseMs)
    this.leaseTimer.unref()
    if (relaunch) this.stop()
    this.start()
    return this.status()
  }

  status(): AwakeBackendStatus {
    return {
      active: this.process !== null,
      supported: this.supported,
      problem: this.supported ? this.problem : `unsupported platform: ${this.platform}`,
      screenSupported: this.screenSupported
    }
  }

  dispose(): void {
    this.desired = false
    this.clearLease()
    this.stop()
  }

  private start(): void {
    if (!this.desired || this.process || !this.supported) return
    const launch = awakeCommand(this.platform, this.screen, this.idleSupported)
    if (!launch) return
    this.problem = null
    const child = this.spawnProcess(launch.file, launch.args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
    this.process = child
    child.once('error', (error) => {
      if (this.process !== child) return
      this.process = null
      this.problem = error.message
      this.retry()
    })
    child.once('exit', (code, signal) => {
      if (this.process !== child) return
      this.process = null
      if (this.desired) {
        this.problem = `awake assertion exited (${signal ?? code ?? 'unknown'})`
        this.retry()
      }
    })
  }

  private retry(): void {
    if (!this.desired || this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.start()
    }, RETRY_MS)
    this.retryTimer.unref()
  }

  private stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    const child = this.process
    this.process = null
    child?.stdin?.end()
    child?.kill()
  }

  private clearLease(): void {
    if (this.leaseTimer) clearTimeout(this.leaseTimer)
    this.leaseTimer = null
  }
}
