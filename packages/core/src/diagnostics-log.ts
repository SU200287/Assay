import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { format } from 'node:util'

export type DiagnosticEntry = { at: number; level: 'warn' | 'error'; message: string }

export const DIAGNOSTIC_LIMIT = 200
const MAX_MESSAGE = 4000
const MAX_FILE_BYTES = 512 * 1024

// Logs are written to a file the user may share, so credentials and the home path never leave
// core. The patterns cover the shapes the agent CLIs and core put in their errors.
export function redactDiagnosticText(text: string, home: string): string {
  let out = text
  if (home) {
    out = out.split(home).join('~')
    out = out.split(home.replaceAll('\\', '/')).join('~')
  }
  out = out.replace(/\b(token|secret|password|api[_-]?key|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1$2[redacted]')
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[redacted]')
  return out.length > MAX_MESSAGE ? `${out.slice(0, MAX_MESSAGE)}…` : out
}

// A small in-memory ring buffer, mirrored to a rolling file. Logging must never break core, so
// every disk operation is best effort.
export class DiagnosticLog {
  private entries: DiagnosticEntry[] = []
  private installed = false
  private readonly originalWarn = console.warn.bind(console)
  private readonly originalError = console.error.bind(console)

  constructor(
    private readonly file: string,
    private readonly home: string,
    private readonly limit = DIAGNOSTIC_LIMIT,
    private readonly maxBytes = MAX_FILE_BYTES,
    private readonly now: () => number = Date.now
  ) {}

  install(): void {
    if (this.installed) return
    this.installed = true
    console.warn = (...args: unknown[]) => {
      this.append('warn', args)
      this.originalWarn(...args)
    }
    console.error = (...args: unknown[]) => {
      this.append('error', args)
      this.originalError(...args)
    }
    process.on('uncaughtExceptionMonitor', this.onUncaught)
  }

  uninstall(): void {
    if (!this.installed) return
    this.installed = false
    console.warn = this.originalWarn
    console.error = this.originalError
    process.off('uncaughtExceptionMonitor', this.onUncaught)
  }

  append(level: DiagnosticEntry['level'], args: readonly unknown[]): void {
    const entry: DiagnosticEntry = {
      at: this.now(),
      level,
      message: redactDiagnosticText(format(...args), this.home)
    }
    this.entries.push(entry)
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit)
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      const size = statSync(this.file, { throwIfNoEntry: false })?.size ?? 0
      if (size > this.maxBytes) {
        rmSync(`${this.file}.1`, { force: true })
        renameSync(this.file, `${this.file}.1`)
      }
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
    } catch {
      // A log that cannot be written must not take the process with it.
    }
  }

  recent(): DiagnosticEntry[] {
    return [...this.entries]
  }

  path(): string {
    return this.file
  }

  private readonly onUncaught = (error: Error): void => {
    this.append('error', [error])
  }
}
