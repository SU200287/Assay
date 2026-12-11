import type { MouseEvent } from 'react'
import { Icon } from './Icon'
import { isFileTarget, isFilePath, parseFileTarget } from '../dock/file-target'
import './file-link.css'

export { isFileTarget, isFilePath }

// An absolute path the agent printed, optionally with `:line[:col]`. Hovering or focusing it
// reveals the same actions the desktop shell offers for a file; clicking lands on the line.
export function FileLink({ path }: { path: string }) {
  const target = parseFileTarget(path)
  const file = target?.path ?? path
  const line = target?.line
  // 文件名和菜单项共用同一条打开路径：只切一次页签、只投递一次定位事件，
  // 并阻止点击继续冒泡到消息层的其他入口。
  const openInPanel = (event?: MouseEvent) => {
    event?.stopPropagation()
    // 文件面板可能还挂载在别的页签上；先切过去，等它挂载两帧后再投递定位事件。
    window.dispatchEvent(new CustomEvent('assay:open-dock-tab', { detail: { tab: 'files' } }))
    const detail = {
      path: file,
      ...(line !== undefined ? { line } : {}),
      ...(target?.col !== undefined ? { col: target.col } : {})
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent('assay:open-file', { detail }))
      })
    })
  }
  const openDefault = () => {
    void window.antumi?.openFile?.(file)
  }
  const reveal = () => {
    void window.antumi?.revealFile?.([file])
  }
  const copy = () => {
    void navigator.clipboard.writeText(file)
  }
  return (
    <span className="file-link">
      <button type="button" className="file-link-name" title={line !== undefined ? `打开 ${file} 第 ${line} 行` : file} onClick={openInPanel}>
        {path}
      </button>
      <span className="file-link-menu" role="menu">
        <button type="button" role="menuitem" onClick={openInPanel}>
          <Icon name="file" size={11} />
          {line !== undefined ? `打开第 ${line} 行` : '打开文件'}
        </button>
        <button type="button" role="menuitem" onClick={openDefault}>
          <Icon name="play" size={11} />
          用默认应用打开
        </button>
        <button type="button" role="menuitem" onClick={reveal}>
          <Icon name="folder" size={11} />
          在文件资源管理器中显示
        </button>
        <button type="button" role="menuitem" onClick={copy}>
          <Icon name="copy" size={11} />
          复制路径
        </button>
      </span>
    </span>
  )
}
