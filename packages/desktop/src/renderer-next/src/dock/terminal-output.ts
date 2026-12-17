import type { Terminal as Xterm } from '@xterm/xterm'

export type TerminalOutputChunk = { offset: number; data: string }

/**
 * attach 快照与 attach 之后到达的实时输出会重叠；按 offset 去重，保证每个字符只写一次。
 * 同一个动画帧内的多个 chunk 合并成一次 write，构建日志/Agent 长输出不会压满 xterm 的写队列。
 */
export function bufferedOutput(term: Pick<Xterm, 'write'>) {
  let attached = false
  let cursor = 0
  let pending = ''
  let frame = 0
  let disposed = false
  const queued: TerminalOutputChunk[] = []
  const flush = () => {
    frame = 0
    if (disposed || !pending) return
    const data = pending
    pending = ''
    term.write(data)
  }
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(flush)
  }
  const writeAt = ({ offset, data }: TerminalOutputChunk) => {
    const skip = Math.max(0, cursor - offset)
    if (skip >= data.length) return
    pending += data.slice(skip)
    cursor = offset + data.length
    schedule()
  }
  return {
    data: (event: TerminalOutputChunk) => {
      if (attached) writeAt(event)
      else queued.push(event)
    },
    attach: (buffer: TerminalOutputChunk) => {
      writeAt(buffer)
      queued.sort((left, right) => left.offset - right.offset).forEach(writeAt)
      queued.length = 0
      attached = true
      // 首屏快照立即写出，用户不用等下一帧才看到已有输出。
      if (frame) cancelAnimationFrame(frame)
      flush()
    },
    dispose: () => {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      pending = ''
      queued.length = 0
    }
  }
}
