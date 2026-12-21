import { rm } from 'node:fs/promises'
import { BrowserHostEndpoint, readJsonIfExists } from '@antumi/protocol/node'

// Shutdown removes only the endpoint this process wrote. During an update or when a dev window
// quits beside the installed app, an older host can outlive the new one briefly; deleting the
// file by path would erase the live app's endpoint and make core think the browser app is closed.
export async function removeHostFileIfOwned(hostFile: string, pid: number): Promise<void> {
  const current = BrowserHostEndpoint.safeParse(await readJsonIfExists(hostFile).catch(() => undefined))
  if (current.success && current.data.pid !== pid) return
  await rm(hostFile, { force: true }).catch(() => {})
}
