import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COMPUTER_AUDIT_MAX_ENTRIES } from '@antumi/protocol'
import { ComputerUseAudit, computerAuditOutcome } from './computer-use-audit'

describe('ComputerUseAudit', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function auditFile(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'antumi-audit-'))
    dirs.push(dir)
    return path.join(dir, 'computer-use-audit.json')
  }

  it('keeps the newest entries first and caps the ring', async () => {
    const audit = new ComputerUseAudit()
    for (let index = 0; index < COMPUTER_AUDIT_MAX_ENTRIES + 5; index++) {
      audit.record({ method: 'action', app: 'notepad', action: 'click', outcome: 'ok' })
    }
    const recent = await audit.recent(COMPUTER_AUDIT_MAX_ENTRIES)
    expect(recent).toHaveLength(COMPUTER_AUDIT_MAX_ENTRIES)
    // recent() reverses the storage order, so the last recorded entry comes first.
    expect(recent[0]?.id).not.toBe(recent[1]?.id)
    expect((recent[0]?.at ?? '') >= (recent[recent.length - 1]?.at ?? '')).toBe(true)
  })

  it('persists entries and truncates details across instances', async () => {
    const file = await auditFile()
    const first = new ComputerUseAudit(file)
    await first.load()
    first.record({
      method: 'action',
      app: 'notepad',
      windowId: 7,
      action: 'typeText',
      outcome: 'refused',
      code: 'sensitive_target',
      detail: 'x'.repeat(2000)
    })
    first.record({ method: 'launch', app: 'notepad', outcome: 'ok', detail: '已启动应用', delivery: 'background' })
    await first.flush()

    const second = new ComputerUseAudit(file)
    await second.load()
    const entries = await second.recent(10)
    expect(entries.map((entry) => entry.method)).toEqual(['launch', 'action'])
    expect(entries[1]?.code).toBe('sensitive_target')
    expect(entries[1]?.detail).toHaveLength(1000)
    expect(entries[1]?.windowId).toBe(7)
  })

  it('clears both memory and the persisted file', async () => {
    const file = await auditFile()
    const audit = new ComputerUseAudit(file)
    await audit.load()
    audit.record({ method: 'action', app: 'notepad', action: 'click', outcome: 'ok' })
    await audit.flush()

    await audit.clear()
    expect(await audit.recent(10)).toEqual([])

    const reopened = new ComputerUseAudit(file)
    await reopened.load()
    expect(await reopened.recent(10)).toEqual([])
  })

  it('separates policy refusals from runtime errors', () => {
    expect(computerAuditOutcome('sensitive_target')).toBe('refused')
    expect(computerAuditOutcome('monitor_not_allowed')).toBe('refused')
    expect(computerAuditOutcome('computer-disabled')).toBe('refused')
    expect(computerAuditOutcome('action_timeout')).toBe('error')
    expect(computerAuditOutcome(null)).toBe('error')
  })

  it('starts empty when the audit file is corrupt', async () => {
    const file = await auditFile()
    await writeFile(file, '{not json', 'utf8')
    const audit = new ComputerUseAudit(file)
    await audit.load()
    audit.record({ method: 'apps', app: null, outcome: 'ok' })
    await audit.flush()
    expect((await audit.recent(10)).map((entry) => entry.method)).toEqual(['apps'])
  })
})
