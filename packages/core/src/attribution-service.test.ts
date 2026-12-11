import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lineHash } from '@antumi/protocol'
import { AttributionService } from './attribution-service'

describe('AttributionService', () => {
  let root: string
  let service: AttributionService
  let clock: number
  const now = () => clock

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-attribution-'))
    clock = 1_000
    service = new AttributionService(path.join(root, 'attribution.db'), now)
  })

  afterEach(() => {
    service.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('records each distinct non-blank line once', () => {
    const result = service.record('conv-1', '/repo/src/a.ts', 'stage-1', 'claude', [
      'const a = 1',
      'const a = 1',
      '',
      '   ',
      '\t',
      'const b = 2'
    ])

    expect(result).toEqual({ recorded: 2, total: 2 })
    expect(service.read('conv-1', '/repo/src/a.ts')).toEqual([
      { hash: lineHash('const a = 1'), agent: 'claude', stageId: 'stage-1', at: 1_000 },
      { hash: lineHash('const b = 2'), agent: 'claude', stageId: 'stage-1', at: 1_000 }
    ])
  })

  it('records nothing for a batch of blank lines', () => {
    const result = service.record('conv-1', '/repo/src/a.ts', 'stage-1', 'claude', ['', '  ', '\t\r\n'])

    expect(result).toEqual({ recorded: 0, total: 0 })
    expect(service.read('conv-1', '/repo/src/a.ts')).toEqual([])
  })

  // 同一内容再次写入是“覆盖轮次”，不是新增一行。
  it('overwrites the round and agent when the same line is written again', () => {
    service.record('conv-1', '/repo/src/a.ts', 'stage-1', 'claude', ['const a = 1'])

    clock = 2_000
    const result = service.record('conv-1', '/repo/src/a.ts', 'stage-2', 'codex', ['const a = 1'])

    expect(result).toEqual({ recorded: 1, total: 1 })
    expect(service.read('conv-1', '/repo/src/a.ts')).toEqual([
      { hash: lineHash('const a = 1'), agent: 'codex', stageId: 'stage-2', at: 2_000 }
    ])
  })

  // 读取方按当前内容重算哈希；内容改了，旧归属自然匹配不到。
  it('does not match a line whose content changed', () => {
    service.record('conv-1', '/repo/src/a.ts', 'stage-1', 'claude', ['before'])

    const hashes = service.read('conv-1', '/repo/src/a.ts').map((line) => line.hash)
    expect(hashes).toEqual([lineHash('before')])
    expect(hashes).not.toContain(lineHash('after'))

    service.record('conv-1', '/repo/src/a.ts', 'stage-2', 'claude', ['after'])
    expect(service.read('conv-1', '/repo/src/a.ts').map((line) => line.hash).sort()).toEqual(
      [lineHash('before'), lineHash('after')].sort()
    )
  })

  it('treats a trailing carriage return as the same line', () => {
    service.record('conv-1', '/repo/src/a.ts', 'stage-1', 'claude', ['const a = 1\r'])

    expect(service.read('conv-1', '/repo/src/a.ts')[0]?.hash).toBe(lineHash('const a = 1'))
  })

  it('keeps conversations and paths apart', () => {
    service.record('conv-1', '/repo/src/a.ts', 'stage-1', 'claude', ['shared'])
    service.record('conv-2', '/repo/src/a.ts', 'stage-1', 'claude', ['shared'])
    service.record('conv-1', '/repo/src/b.ts', 'stage-1', 'claude', ['shared'])

    expect(service.read('conv-1', '/repo/src/a.ts')).toHaveLength(1)
    expect(service.read('conv-2', '/repo/src/a.ts')).toHaveLength(1)
    expect(service.read('conv-1', '/repo/src/b.ts')).toHaveLength(1)
  })
})
