import { describe, expect, it } from 'vitest'
import { addCheck, readChecks } from './environment-history'

describe('项目复验历史', () => {
  it('只保留最近十次结果，不接收未知字段或日志', () => {
    let entries = readChecks('broken')
    expect(entries).toEqual([])
    expect(readChecks('[{"at":1,"result":"running","log":"private"}]')).toEqual([])
    for (let at = 1; at <= 12; at++) {
      entries = addCheck(entries, at, at === 12 ? 'running' : 'failed')
    }
    expect(entries).toHaveLength(10)
    expect(entries[0]).toEqual({ at: 12, result: 'running' })
    expect(entries.at(-1)?.at).toBe(3)
    expect(readChecks(JSON.stringify(entries))).toEqual(entries)
  })
})
