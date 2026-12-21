import { z } from 'zod'
import { ComputerAwakeMode } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'

const DEFAULTS = { mode: 'auto' as const, keepScreenOn: false }
const AwakeConfig = z.object({
  version: z.literal(1),
  mode: ComputerAwakeMode.catch(DEFAULTS.mode),
  // The display follows the machine awake state only when the user asks for it; off by default.
  keepScreenOn: z.boolean().catch(DEFAULTS.keepScreenOn)
}).catch({ version: 1, ...DEFAULTS })

export type AwakeConfig = { mode: z.infer<typeof ComputerAwakeMode>; keepScreenOn: boolean }

export class AwakeConfigStore {
  private config: AwakeConfig = { ...DEFAULTS }

  constructor(private readonly file: string) {}

  async load(): Promise<AwakeConfig> {
    const saved = AwakeConfig.parse(await readJsonIfExists(this.file))
    this.config = { mode: saved.mode, keepScreenOn: saved.keepScreenOn }
    return this.config
  }

  async save(patch: Partial<AwakeConfig>): Promise<AwakeConfig> {
    const next = { ...this.config, ...patch }
    await writePrivateJson(this.file, { version: 1, ...next })
    this.config = next
    return next
  }
}
