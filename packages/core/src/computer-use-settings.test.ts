import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ComputerUseSettings, normalizeMonitorScope } from './computer-use-settings'

describe('ComputerUseSettings', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function settingsFile(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'antumi-computer-settings-'))
    dirs.push(dir)
    return path.join(dir, 'computer-use.json')
  }

  it('normalizes monitor ids: trims, deduplicates and caps the list', () => {
    expect(normalizeMonitorScope([' \\\\.\\DISPLAY1 ', '', '\\\\.\\DISPLAY1', '\\\\.\\DISPLAY2'])).toEqual([
      '\\\\.\\DISPLAY1',
      '\\\\.\\DISPLAY2'
    ])
    expect(normalizeMonitorScope(Array.from({ length: 20 }, (_, index) => `DISPLAY${index}`))).toHaveLength(16)
  })

  it('persists the scope across instances', async () => {
    const file = await settingsFile()
    const first = new ComputerUseSettings(file)
    expect(await first.monitorScope()).toEqual([])
    expect(await first.setMonitorScope(['\\\\.\\DISPLAY2', '\\\\.\\DISPLAY2'])).toEqual(['\\\\.\\DISPLAY2'])

    const second = new ComputerUseSettings(file)
    expect(await second.monitorScope()).toEqual(['\\\\.\\DISPLAY2'])
    expect(await second.setMonitorScope([])).toEqual([])
  })

  it('falls back to all monitors when the file is unreadable JSON', async () => {
    const file = await settingsFile()
    await writeFile(file, '{not json', 'utf8')
    const settings = new ComputerUseSettings(file)
    expect(await settings.monitorScope()).toEqual([])
  })
})
