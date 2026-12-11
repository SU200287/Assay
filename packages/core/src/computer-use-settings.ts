import { z } from 'zod'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'

// 用户允许桌面控制使用的显示器 id（ComputerMonitor.id）。空数组表示所有显示器。
// 列表单独存放，改范围不需要重启 core，也不会影响已启动的 Agent。
const SettingsFile = z
  .object({ version: z.literal(1), monitors: z.array(z.string().max(200)).max(16) })
  .catch({ version: 1 as const, monitors: [] as string[] })

// 去重、去空白并限制数量；空结果就是“所有显示器”，避免用户误把所有显示器都取消后无法操作。
export function normalizeMonitorScope(monitors: readonly string[]): string[] {
  return [...new Set(monitors.map((monitor) => monitor.trim()).filter((monitor) => monitor.length > 0))].slice(0, 16)
}

export class ComputerUseSettings {
  private monitors: string[] = []
  private loaded = false

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      this.monitors = normalizeMonitorScope(SettingsFile.parse(await readJsonIfExists(this.file)).monitors)
    } catch (error) {
      console.error('[antumi-core] cannot read computer-use settings', error)
      this.monitors = []
    }
  }

  async monitorScope(): Promise<string[]> {
    await this.load()
    return [...this.monitors]
  }

  async setMonitorScope(monitors: readonly string[]): Promise<string[]> {
    await this.load()
    this.monitors = normalizeMonitorScope(monitors)
    await writePrivateJson(this.file, { version: 1, monitors: this.monitors })
    return [...this.monitors]
  }
}
