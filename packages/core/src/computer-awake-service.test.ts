import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { daemonSchemas, type DaemonParams } from '@antumi/protocol/node'
import type { ComputerAwakeStatus } from '@antumi/protocol'
import type { SessionHost } from './daemon-client'
import { AwakeConfigStore } from './awake-config'
import { ComputerAwakeService, shouldKeepComputerAwake } from './computer-awake-service'

const roots: string[] = []

afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

describe('computer awake policy', () => {
  it('keeps awake always, only while working or a scheduled run waits, or never', () => {
    expect(shouldKeepComputerAwake('on', 0)).toBe(true)
    expect(shouldKeepComputerAwake('auto', 0)).toBe(false)
    expect(shouldKeepComputerAwake('auto', 2)).toBe(true)
    expect(shouldKeepComputerAwake('auto', 0, 1)).toBe(true)
    expect(shouldKeepComputerAwake('off', 2, 1)).toBe(false)
  })

  it('defaults to auto with the screen free to sleep, and preserves machine settings', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-awake-'))
    roots.push(root)
    const file = path.join(root, 'awake.json')
    const config = new AwakeConfigStore(file)
    expect(await config.load()).toEqual({ mode: 'auto', keepScreenOn: false })
    await config.save({ mode: 'off', keepScreenOn: true })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, mode: 'off', keepScreenOn: true })
    expect(await new AwakeConfigStore(file).load()).toEqual({ mode: 'off', keepScreenOn: true })
    // A machine config written before the screen switch stays valid and defaults it off.
    const root2 = mkdtempSync(path.join(os.tmpdir(), 'antumi-awake-'))
    roots.push(root2)
    const legacy = path.join(root2, 'awake.json')
    writeFileSync(legacy, JSON.stringify({ version: 1, mode: 'on' }))
    expect(await new AwakeConfigStore(legacy).load()).toEqual({ mode: 'on', keepScreenOn: false })
  })

  it('forwards the keep-screen-on switch to the daemon with the awake lease', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-awake-'))
    roots.push(root)
    const calls: DaemonParams<'awakeSet'>[] = []
    const emitted: ComputerAwakeStatus[] = []
    const host: SessionHost = {
      onEvent: () => () => {},
      request: async (method, params) => {
        let result: unknown = { ok: true }
        if (method === 'awakeSet') {
          const parsed = daemonSchemas.awakeSet.params.parse(params)
          calls.push(parsed)
          result = { active: parsed.active, supported: true, problem: null, screenSupported: true }
        }
        return daemonSchemas[method].result.parse(result)
      }
    }
    const service = new ComputerAwakeService(host, new AwakeConfigStore(path.join(root, 'awake.json')), (status) => emitted.push(status))
    await service.start()
    const updated = await service.setMode('on', true)
    expect(updated).toMatchObject({ mode: 'on', keepScreenOn: true, active: true, screenSupported: true })
    expect(calls.at(-1)).toMatchObject({ active: true, screen: true })
    expect(emitted.at(-1)).toMatchObject({ keepScreenOn: true, active: true })
    service.stop()
  })
})
