// PowerShell asks the terminal for its primary device attributes while starting. xterm answers,
// but at that moment the shell still echoes the answer as text ("[?1;2c") on Windows. Answer for
// the renderer during startup and keep the query out of its output, as Orca does.
const DA1_QUERIES = ['\x1b[c', '\x1b[0c'] as const
export const DA1_RESPONSE = '\x1b[?1;2c'
const STARTUP_WINDOW_MS = 2_000

export type StartupDeviceAttributes = {
  /** Output from the PTY, with startup DA1 queries answered and removed. */
  accept: (data: string) => string
  /** Stop answering and hand any held partial sequence back to the renderer. */
  stop: () => string
}

export function startupDeviceAttributes(reply: (data: string) => void, now: () => number = Date.now): StartupDeviceAttributes {
  const startedAt = now()
  let pending = ''
  let active = true
  return {
    accept(data) {
      if (!active || now() - startedAt > STARTUP_WINDOW_MS) {
        active = false
        const rest = pending + data
        pending = ''
        return rest
      }
      const input = pending + data
      pending = ''
      let output = ''
      let offset = 0
      while (offset < input.length) {
        const escape = input.indexOf('\x1b', offset)
        if (escape === -1) {
          output += input.slice(offset)
          break
        }
        output += input.slice(offset, escape)
        const query = DA1_QUERIES.find((value) => input.startsWith(value, escape))
        if (query) {
          reply(DA1_RESPONSE)
          offset = escape + query.length
          continue
        }
        const tail = input.slice(escape)
        if (DA1_QUERIES.some((value) => value.startsWith(tail))) {
          pending = tail
          break
        }
        output += '\x1b'
        offset = escape + 1
      }
      return output
    },
    stop() {
      active = false
      const rest = pending
      pending = ''
      return rest
    }
  }
}
