import { afterEach, describe, expect, it, vi } from 'vitest'
import { bufferedOutput } from './terminal-output'

const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1

function installFrames() {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
}

function runFrames() {
  const callbacks = [...frames.values()]
  frames.clear()
  for (const callback of callbacks) callback(0)
}

afterEach(() => {
  frames.clear()
  nextFrame = 1
  vi.unstubAllGlobals()
})

describe('terminal output buffering', () => {
  it('dedupes the attach snapshot and writes it immediately', () => {
    installFrames()
    const writes: string[] = []
    const output = bufferedOutput({ write: (data: string) => writes.push(data) })
    output.data({ offset: 6, data: 'world' })
    output.attach({ offset: 0, data: 'hello ' })
    expect(writes).toEqual(['hello world'])
    runFrames()
    expect(writes).toEqual(['hello world'])
  })

  it('coalesces live chunks into one write per frame', () => {
    installFrames()
    const writes: string[] = []
    const output = bufferedOutput({ write: (data: string) => writes.push(data) })
    output.attach({ offset: 0, data: '' })
    output.data({ offset: 0, data: 'a' })
    output.data({ offset: 1, data: 'b' })
    output.data({ offset: 2, data: 'c' })
    expect(writes).toEqual([])
    runFrames()
    expect(writes).toEqual(['abc'])
  })

  it('drops pending output when the view is disposed', () => {
    installFrames()
    const write = vi.fn()
    const output = bufferedOutput({ write })
    output.attach({ offset: 0, data: '' })
    output.data({ offset: 0, data: 'secret' })
    output.dispose()
    runFrames()
    expect(write).not.toHaveBeenCalled()
  })
})
