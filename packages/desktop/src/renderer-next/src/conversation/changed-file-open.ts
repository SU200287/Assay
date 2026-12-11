// 回合里的文件行走“文件”页签的编辑器，diff 仍由“查看 Diff”入口打开，与 Orca 的文件卡片一致。
// 返回 null 表示路径无法定位到工作区（相对路径且没有工作区根），调用方此时不给出打开入口。
export function changedFileAbsolutePath(filePath: string, workspacePath: string): string | null {
  // Agent 多数时候上报绝对路径（含 Windows 盘符与 UNC）；原样交给 core 即可。
  if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(filePath)) return filePath
  const root = workspacePath.replace(/[\\/]+$/, '')
  if (!root) return null
  // 工作区用哪种分隔符，拼出来的路径就用哪种，避免 Windows 下把 `/` 原样传给 core。
  const separator = root.includes('\\') ? '\\' : '/'
  return `${root}${separator}${filePath.split(/[\\/]/).filter(Boolean).join(separator)}`
}

// 事件顺序沿用 FileLink：先切到“文件”页签，等 ExplorerPanel 挂载完成后再投递打开请求。
export function openChangedFile(filePath: string, workspacePath: string): boolean {
  const path = changedFileAbsolutePath(filePath, workspacePath)
  if (!path) return false
  window.dispatchEvent(new CustomEvent('assay:open-dock-tab', { detail: { tab: 'files' } }))
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('assay:open-file', { detail: { path } }))
    })
  })
  return true
}
