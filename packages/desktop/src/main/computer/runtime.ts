import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { HostError } from '../browser/host-error'
import { windowsPowerShellPath } from './runtime-path'

// One PowerShell process serves a whole conversation: Add-Type compiles the P/Invoke assembly once,
// and requests are answered as NDJSON. A hung native UIA call is only interruptible by killing it,
// so a request that misses its deadline stops the process; the next request starts a fresh one.
export const COMPUTER_REQUEST_TIMEOUT_MS = 30_000
const STARTUP_TIMEOUT_MS = 30_000
const IDLE_SHUTDOWN_MS = 600_000
const MAX_RESPONSE_CHARS = 32 * 1024 * 1024
const MAX_STDERR_CHARS = 4 * 1024

type Pending = {
  id: number
  resolve: (response: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export type ComputerRuntimeOptions = {
  powerShellPath?: () => string
  requestTimeoutMs?: number
  idleShutdownMs?: number
}

export class ComputerRuntime {
  private child: ChildProcessWithoutNullStreams | null = null
  private decoder = new StringDecoder('utf8')
  private buffer = ''
  private stderr = ''
  private ready: Promise<void> | null = null
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  private pending: Pending | null = null
  private queueTail: Promise<void> | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private startupTimer: NodeJS.Timeout | null = null
  private nextId = 1
  private disposed = false
  private readonly requestTimeoutMs: number
  private readonly idleShutdownMs: number

  constructor(
    private readonly scriptPath: string,
    private readonly options: ComputerRuntimeOptions = {}
  ) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? COMPUTER_REQUEST_TIMEOUT_MS
    this.idleShutdownMs = options.idleShutdownMs ?? IDLE_SHUTDOWN_MS
  }

  // Requests run strictly in order: the serve loop has one pending request at a time, and two
  // actions must never reach the target app interleaved.
  request(operation: Record<string, unknown>): Promise<Record<string, unknown>> {
    const queuedAt = Date.now()
    const run = () => {
      // Bound only the wait. An operation that starts keeps its full execution timeout.
      if (Date.now() - queuedAt >= this.requestTimeoutMs) {
        return Promise.reject(new HostError('action_timeout', `桌面控制排队超过 ${this.requestTimeoutMs}ms，还没有轮到执行`))
      }
      return this.send(operation)
    }
    const previous = this.queueTail
    return this.track(previous ? previous.then(run, run) : run())
  }

  dispose(): void {
    this.disposed = true
    this.clearIdle()
    this.stop(new HostError('computer-unavailable', '桌面控制宿主已关闭'))
  }

  private track<T>(result: Promise<T>): Promise<T> {
    const tail = result.then(
      () => undefined,
      () => undefined
    )
    this.queueTail = tail
    void tail.finally(() => {
      if (this.queueTail !== tail) return
      this.queueTail = null
      this.armIdle()
    })
    return result
  }

  private async send(operation: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.disposed) throw new HostError('computer-unavailable', '桌面控制宿主已关闭')
    this.clearIdle()
    const child = await this.ensureChild()
    const id = this.nextId++
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stop(new HostError('action_timeout', `桌面控制超过 ${this.requestTimeoutMs}ms 没有响应，已停止该进程`))
      }, this.requestTimeoutMs)
      timer.unref?.()
      this.pending = { id, resolve, reject, timer }
      const line = `${JSON.stringify({ ...operation, requestId: id })}\n`
      try {
        child.stdin.write(line, (error) => {
          // A late callback may belong to a process that was already stopped.
          if (error && this.pending?.id === id) this.stop(new HostError('accessibility_error', error.message))
        })
      } catch (error) {
        this.stop(new HostError('accessibility_error', error instanceof Error ? error.message : String(error)))
      }
    })
  }

  private async ensureChild(): Promise<ChildProcessWithoutNullStreams> {
    if (this.child && this.ready) {
      await this.ready
      if (this.child) return this.child
    }
    const ready = this.start()
    await ready
    if (!this.child) throw new HostError('computer-unavailable', '桌面控制进程没有启动')
    return this.child
  }

  private start(): Promise<void> {
    this.stop(new HostError('computer-unavailable', '桌面控制进程被重新启动'))
    this.buffer = ''
    this.stderr = ''
    this.decoder = new StringDecoder('utf8')
    let readyResolve: () => void = () => {}
    let readyReject: (error: Error) => void = () => {}
    const ready = new Promise<void>((resolve, reject) => {
      readyResolve = resolve
      readyReject = reject
    })
    this.ready = ready
    this.resolveReady = readyResolve
    this.rejectReady = readyReject

    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(
        (this.options.powerShellPath ?? windowsPowerShellPath)(),
        // -Sta is what System.Windows.Forms.Clipboard requires; Windows PowerShell defaults to STA
        // but an explicit flag keeps the paste path working when the host policy changes it.
        ['-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath, '-Serve'],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
      ) as ChildProcessWithoutNullStreams
    } catch (error) {
      this.failReady(new HostError('computer-unavailable', `无法启动桌面控制：${error instanceof Error ? error.message : String(error)}`))
      return ready
    }
    this.child = child
    this.startupTimer = setTimeout(() => {
      this.stop(new HostError('computer-unavailable', `桌面控制在 ${STARTUP_TIMEOUT_MS}ms 内没有就绪`))
    }, STARTUP_TIMEOUT_MS)
    this.startupTimer.unref?.()
    const clearStartup = (): void => {
      if (this.startupTimer) clearTimeout(this.startupTimer)
      this.startupTimer = null
    }

    // A killed process can still deliver events while its replacement is starting; only the live
    // child may touch the buffer or decide that the channel is gone.
    child.stdout.on('data', (chunk: Buffer | string) => {
      if (this.child === child) this.read(chunk)
    })
    child.stderr.on('data', (chunk: Buffer | string) => {
      if (this.child === child) this.stderr = `${this.stderr}${chunk.toString()}`.slice(-MAX_STDERR_CHARS)
    })
    child.stdin.on('error', () => {})
    child.once('error', (error) => {
      clearStartup()
      if (this.child === child) this.handleGone(error.message)
    })
    child.once('close', (code, signal) => {
      clearStartup()
      if (this.child !== child) return
      const detail = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
      this.handleGone([detail, this.stderr.trim()].filter(Boolean).join(': '))
    })
    // The ready line is the handshake: before it, no request can have run, so a failure is safe to
    // retry; after it, an action may have been delivered and must not be replayed.
    return ready
  }

  private read(chunk: Buffer | string): void {
    const decoded = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    this.buffer += decoded
    if (this.buffer.length > MAX_RESPONSE_CHARS) {
      this.buffer = ''
      this.stop(new HostError('accessibility_error', '桌面控制响应超过缓冲区上限'))
      return
    }
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const end = newline > 0 && this.buffer.charCodeAt(newline - 1) === 13 ? newline - 1 : newline
      const line = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(newline + 1)
      if (line.trim()) this.deliver(line)
      newline = this.buffer.indexOf('\n')
    }
  }

  private deliver(line: string): void {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(line) as Record<string, unknown>
    } catch {
      // Console noise must not corrupt the request/response stream.
      return
    }
    if (parsed.ready === true && parsed.requestId === undefined) {
      if (this.startupTimer) clearTimeout(this.startupTimer)
      this.startupTimer = null
      this.resolveReady?.()
      this.resolveReady = null
      this.rejectReady = null
      return
    }
    const pending = this.pending
    if (!pending || parsed.requestId !== pending.id) {
      const reported = typeof parsed.error === 'string' ? `: ${parsed.error}` : ''
      this.stop(new HostError('accessibility_error', `桌面控制响应与请求不匹配${reported}`))
      return
    }
    this.pending = null
    clearTimeout(pending.timer)
    const { requestId: _requestId, ...response } = parsed
    pending.resolve(response)
  }

  private handleGone(detail: string): void {
    if (!this.child) return
    this.child = null
    if (this.pending) {
      const pending = this.pending
      this.pending = null
      clearTimeout(pending.timer)
      pending.reject(new HostError('accessibility_error', `桌面控制进程在请求期间退出：${detail || '未知原因'}；如果是动作，可能已经送出，先重新快照确认再决定是否重试`))
    }
    if (this.rejectReady) {
      this.failReady(new HostError('computer-unavailable', `桌面控制进程没有就绪就退出：${detail || '未知原因'}`))
    } else {
      this.ready = null
    }
    this.armIdle()
  }

  private failReady(error: Error): void {
    const reject = this.rejectReady
    this.rejectReady = null
    this.resolveReady = null
    this.ready = null
    this.stop(error)
    reject?.(error)
  }

  private stop(error: Error): void {
    const child = this.child
    this.child = null
    this.ready = null
    if (this.startupTimer) clearTimeout(this.startupTimer)
    this.startupTimer = null
    const rejectReady = this.rejectReady
    this.rejectReady = null
    this.resolveReady = null
    if (this.pending) {
      const pending = this.pending
      this.pending = null
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    rejectReady?.(error)
    if (!child) return
    try {
      child.stdin.end()
    } catch {
      /* already closed */
    }
    child.kill()
  }

  private armIdle(): void {
    this.clearIdle()
    if (!this.child || this.queueTail || this.pending) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      this.stop(new HostError('computer-unavailable', '桌面控制闲置超时'))
    }, this.idleShutdownMs)
    this.idleTimer.unref?.()
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}
