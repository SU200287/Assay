import type { ComputerAwakeMode, ComputerAwakeStatus } from '@antumi/protocol'
import type { SessionHost } from './daemon-client'
import type { AwakeConfigStore } from './awake-config'

const RENEW_MS = 30_000
const LEASE_MS = 90_000

// A scheduled run still waiting counts as work: a computer asleep at its time cannot start it.
export function shouldKeepComputerAwake(mode: ComputerAwakeMode, workingAgents: number, scheduledRuns = 0): boolean {
  return mode === 'on' || (mode === 'auto' && workingAgents + scheduledRuns > 0)
}

export class ComputerAwakeService {
  private mode: ComputerAwakeMode = 'auto'
  private keepScreenOn = false
  private workingAgents = 0
  private scheduledRuns = 0
  private backend: {
    active: boolean
    supported: boolean
    problem: string | null
    screenSupported?: boolean
  } = { active: false, supported: true, problem: null }
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly daemon: SessionHost,
    private readonly config: AwakeConfigStore,
    private readonly emit: (status: ComputerAwakeStatus) => void
  ) {}

  async start(): Promise<void> {
    const saved = await this.config.load()
    this.mode = saved.mode
    this.keepScreenOn = saved.keepScreenOn
    await this.sync()
    this.timer = setInterval(() => void this.sync(), RENEW_MS)
    this.timer.unref()
  }

  status(): ComputerAwakeStatus {
    return {
      mode: this.mode,
      keepScreenOn: this.keepScreenOn,
      workingAgents: this.workingAgents,
      scheduledRuns: this.scheduledRuns,
      ...this.backend,
      // Older daemons cannot hold the display on; the setting stays hidden rather than failing.
      screenSupported: this.backend.screenSupported === true
    }
  }

  async setMode(mode: ComputerAwakeMode, keepScreenOn?: boolean): Promise<ComputerAwakeStatus> {
    const saved = await this.config.save(keepScreenOn === undefined ? { mode } : { mode, keepScreenOn })
    this.mode = saved.mode
    this.keepScreenOn = saved.keepScreenOn
    await this.sync()
    return this.status()
  }

  refresh(workingAgents: number, scheduledRuns = this.scheduledRuns): void {
    if (workingAgents === this.workingAgents && scheduledRuns === this.scheduledRuns) return
    this.workingAgents = workingAgents
    this.scheduledRuns = scheduledRuns
    void this.sync()
  }

  reconnect(): void {
    void this.sync()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    void this.daemon.request('awakeSet', { active: false, leaseMs: LEASE_MS }).catch(() => {})
  }

  private wanted(): boolean {
    return shouldKeepComputerAwake(this.mode, this.workingAgents, this.scheduledRuns)
  }

  private async sync(): Promise<void> {
    try {
      this.backend = await this.daemon.request('awakeSet', {
        active: this.wanted(),
        leaseMs: LEASE_MS,
        screen: this.keepScreenOn
      })
    } catch (error) {
      this.backend = {
        active: false,
        supported: false,
        problem: error instanceof Error ? error.message : String(error),
        screenSupported: false
      }
    }
    this.emit(this.status())
  }
}
