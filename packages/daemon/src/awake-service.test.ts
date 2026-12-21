import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { AwakeService, awakeCommand } from './awake-service'

const services: AwakeService[] = []

afterEach(() => services.splice(0).forEach((service) => service.dispose()))

describe('awake assertion', () => {
  it('holds a child process only while the lease is active', () => {
    const launches: Array<{ file: string; args: string[] }> = []
    const service = new AwakeService('darwin', (file, args) => {
      launches.push({ file, args })
      return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'ignore', 'ignore'] })
    })
    services.push(service)

    expect(service.set(true, 90_000)).toMatchObject({ active: true, supported: true, screenSupported: true })
    expect(launches).toEqual([{ file: '/usr/bin/caffeinate', args: ['-i', '-s'] }])
    expect(service.set(false, 90_000)).toMatchObject({ active: false, supported: true })
  })

  it('adds display sleep prevention only when the screen setting is on', () => {
    expect(awakeCommand('darwin', true, false)).toEqual({ file: '/usr/bin/caffeinate', args: ['-i', '-s', '-d'] })
    const launched: string[][] = []
    const service = new AwakeService('darwin', (file, args) => {
      launched.push(args)
      return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'ignore', 'ignore'] })
    })
    services.push(service)

    expect(service.set(true, 90_000, true)).toMatchObject({ active: true, screenSupported: true })
    expect(launched).toEqual([['-i', '-s', '-d']])
    // Turning the screen off restarts the assertion so the old -d process does not linger.
    expect(service.set(true, 90_000, false)).toMatchObject({ active: true })
    expect(launched).toEqual([['-i', '-s', '-d'], ['-i', '-s']])
  })

  it('asks Windows for display required only when the screen setting is on', () => {
    const base = awakeCommand('win32', false, false)
    const screen = awakeCommand('win32', true, false)
    expect(base?.args.at(-1)).toContain('$systemRequired')
    expect(base?.args.at(-1)).not.toContain('$displayRequired')
    expect(screen?.args.at(-1)).toContain('$displayRequired')
    expect(screen?.args.at(-1)).toContain('0x00000002')
  })

  it('holds the Linux display on only where systemd-inhibit supports idle', () => {
    const old = new AwakeService('linux', () => spawn(process.execPath), 255)
    const current = new AwakeService('linux', () => spawn(process.execPath), 257)
    services.push(old, current)
    expect(old.status()).toMatchObject({ screenSupported: false, supported: true })
    expect(current.status()).toMatchObject({ screenSupported: true, supported: true })
    expect(awakeCommand('linux', false, true)?.args[0]).toBe('--what=sleep:handle-lid-switch')
    expect(awakeCommand('linux', true, true)?.args[0]).toBe('--what=sleep:handle-lid-switch:idle')
    expect(awakeCommand('linux', true, false)?.args[0]).toBe('--what=sleep:handle-lid-switch')
  })

  it('reports an unsupported platform without launching anything', () => {
    let launched = false
    const service = new AwakeService('aix', () => {
      launched = true
      return spawn(process.execPath)
    })
    services.push(service)

    expect(service.set(true, 90_000)).toEqual({
      active: false,
      supported: false,
      problem: 'unsupported platform: aix',
      screenSupported: false
    })
    expect(launched).toBe(false)
  })
})
