import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeHostFileIfOwned } from './host-file'

const dirs: string[] = []
function tempHostFile(value?: unknown): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'assay-host-file-'))
  dirs.push(dir)
  const file = path.join(dir, 'host.json')
  if (value !== undefined) writeFileSync(file, JSON.stringify(value))
  return file
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('browser host file ownership', () => {
  it('removes the endpoint written by this process', async () => {
    const file = tempHostFile({ port: 1234, token: 't', pid: 42, protocolVersion: 1 })
    await removeHostFileIfOwned(file, 42)
    expect(() => readFileSync(file)).toThrow()
  })

  it('keeps a newer host endpoint written by another process', async () => {
    const file = tempHostFile({ port: 1234, token: 't', pid: 99, protocolVersion: 1 })
    await removeHostFileIfOwned(file, 42)
    expect(JSON.parse(readFileSync(file, 'utf8')).pid).toBe(99)
  })

  it('removes a missing or unreadable endpoint', async () => {
    const file = tempHostFile()
    await expect(removeHostFileIfOwned(file, 42)).resolves.toBeUndefined()
    const broken = tempHostFile(undefined)
    writeFileSync(broken, '{not json')
    await removeHostFileIfOwned(broken, 42)
    expect(() => readFileSync(broken)).toThrow()
  })
})
