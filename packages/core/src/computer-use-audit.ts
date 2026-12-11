import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  COMPUTER_AUDIT_MAX_ENTRIES,
  ComputerAuditEntry,
  type ComputerAuditEntry as ComputerAuditEntryValue,
  type ComputerAuditOutcome
} from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'

// Append-only in memory, newest last, persisted as one private JSON file. Only what happened to
// which app is kept: typed text, key names, field values and screenshots never enter the log.
const AuditFile = z
  .object({ version: z.literal(1), entries: z.array(ComputerAuditEntry).max(COMPUTER_AUDIT_MAX_ENTRIES) })
  .catch({ version: 1 as const, entries: [] })

// 只有策略拒绝算 refused；超时、宿主崩溃等仍是 error，设置页才能区分“被拦住”和“出错”。
const REFUSAL_REASONS = new Set([
  'computer-disabled',
  'sensitive_target',
  'app_blocked',
  'monitor_not_allowed',
  'system_shortcut_blocked',
  'window_not_focused',
  'background_unavailable',
  'element_not_enabled'
])

export function computerAuditOutcome(reason: string | null | undefined): ComputerAuditOutcome {
  return reason !== null && reason !== undefined && REFUSAL_REASONS.has(reason) ? 'refused' : 'error'
}

export type ComputerAuditInput = {
  // action、launch、snapshot、windows、apps、settings
  method: string
  app?: string | null
  windowId?: number | null
  // 动作类别或配置项名；不含输入内容。
  action?: string | null
  outcome: ComputerAuditOutcome
  code?: string | null
  detail?: string | null
  path?: 'accessibility' | 'synthetic' | 'clipboard' | null
  delivery?: 'background' | 'foreground' | null
}

// 设置页显示“最近操作”用；写入失败只影响持久化，不影响本次操作。
export class ComputerUseAudit {
  private entries: ComputerAuditEntryValue[] = []
  private loaded = false
  private writes: Promise<void> = Promise.resolve()

  constructor(private readonly file: string | null = null) {}

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    if (!this.file) return
    try {
      this.entries = AuditFile.parse(await readJsonIfExists(this.file)).entries.slice(-COMPUTER_AUDIT_MAX_ENTRIES)
    } catch (error) {
      // A corrupt audit file must not stop core; keep what can still be recorded from now on.
      console.error('[antumi-core] cannot read computer-use audit', error)
      this.entries = []
    }
  }

  record(input: ComputerAuditInput): ComputerAuditEntryValue {
    const entry: ComputerAuditEntryValue = {
      id: randomUUID(),
      at: new Date().toISOString(),
      method: input.method.slice(0, 40),
      app: input.app?.slice(0, 500) ?? null,
      windowId: input.windowId ?? null,
      action: input.action?.slice(0, 40) ?? null,
      outcome: input.outcome,
      code: input.code?.slice(0, 80) ?? null,
      detail: input.detail?.slice(0, 1000) ?? null,
      path: input.path ?? null,
      delivery: input.delivery ?? null
    }
    this.entries.push(entry)
    if (this.entries.length > COMPUTER_AUDIT_MAX_ENTRIES) {
      this.entries = this.entries.slice(-COMPUTER_AUDIT_MAX_ENTRIES)
    }
    void this.persist()
    return entry
  }

  // 最新的在前，供设置页直接渲染。
  async recent(limit = 50): Promise<ComputerAuditEntryValue[]> {
    await this.load()
    return this.entries.slice(-Math.max(1, limit)).reverse()
  }

  async clear(): Promise<void> {
    await this.load()
    this.entries = []
    await this.persist()
  }

  // 测试与退出前使用；写入本身不阻塞操作。
  async flush(): Promise<void> {
    await this.writes
  }

  private persist(): Promise<void> {
    const file = this.file
    if (!file) return Promise.resolve()
    const snapshot = [...this.entries]
    this.writes = this.writes
      .then(() => writePrivateJson(file, { version: 1, entries: snapshot }))
      .catch((error: unknown) => console.error('[antumi-core] cannot save computer-use audit', error))
    return this.writes
  }
}
