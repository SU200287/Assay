import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatItem } from '@antumi/protocol'
import { ChatLog } from './chat-log'

let root: string | null = null

function user(id: string, at: number): ChatItem {
  return { kind: 'user', id, text: id, images: [], stageId: 'stage', revision: 1, at }
}

function file(): string {
  root ??= mkdtempSync(path.join(os.tmpdir(), 'antumi-chat-log-'))
  return path.join(root, `${Math.random().toString(36).slice(2)}.jsonl`)
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

describe('ChatLog read cache', () => {
  it('reuses the parsed records while the file is unchanged', () => {
    const log = new ChatLog(file())
    log.append([{ dir: 'item', at: 1, item: user('u:1', 1) }])
    const first = log.read()
    const second = log.read()
    expect(second).toBe(first)
    expect(second.records.map((record) => record.dir)).toEqual(['item'])
  })

  it('parses again after an append, without losing earlier records', () => {
    const log = new ChatLog(file())
    log.append([{ dir: 'item', at: 1, item: user('u:1', 1) }])
    const first = log.read()
    log.append([{ dir: 'item', at: 2, item: user('u:2', 2) }])
    const next = log.read()
    expect(next).not.toBe(first)
    expect(next.records.flatMap((record) => (record.dir === 'item' ? [record.item.id] : []))).toEqual(['u:1', 'u:2'])
  })

  it('drops a replaced imported snapshot', () => {
    const log = new ChatLog(file())
    log.append([{ dir: 'item', at: 1, item: user('u:1', 1) }])
    expect(log.read().records).toHaveLength(1)
    log.replaceImported([{ dir: 'item', at: 2, item: user('u:2', 2) }])
    const replaced = log.read()
    expect(replaced.records.flatMap((record) => (record.dir === 'item' ? [record.item.id] : []))).toEqual(['u:2'])
  })

  it('keeps one copy of an input frame written twice at the same output offset', () => {
    const log = new ChatLog(file())
    const frame = { type: 'result', subtype: 'success' }
    log.append([
      { dir: 'in', at: 1, frame, end: 10 },
      { dir: 'in', at: 2, frame, end: 10 },
      { dir: 'in', at: 3, frame: { type: 'assistant' }, end: 20 }
    ])
    const records = log.read().records
    expect(records.map((record) => (record.dir === 'in' ? record.end : null))).toEqual([10, 20])
    expect(log.read().end).toBe(20)
  })

  it('does not drop input frames that have no output offset', () => {
    const log = new ChatLog(file())
    const frame = { type: 'result', subtype: 'success' }
    log.append([
      { dir: 'in', at: 1, frame },
      { dir: 'in', at: 2, frame }
    ])
    expect(log.read().records).toHaveLength(2)
  })

  it('keeps queue afterStop and editLease when records are read back', () => {
    const log = new ChatLog(file())
    log.append([
      { dir: 'queue', at: 1, text: 'held until stop', ref: 'stop-ref', afterStop: true },
      { dir: 'queue', at: 2, text: null, ref: 'edit-ref', edit: true, editLease: 'lease-a' }
    ])
    expect(log.read().records).toMatchObject([
      { dir: 'queue', ref: 'stop-ref', afterStop: true },
      { dir: 'queue', ref: 'edit-ref', editLease: 'lease-a' }
    ])
  })
})
