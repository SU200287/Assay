type CopyKey = Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'preventDefault'>

type SelectionClipboard = {
  getSelection: () => string
  writeText: (text: string) => void
}

// 有选区时 Ctrl+C 复制；没有选区时保留终端的 SIGINT 语义。
export function terminalCopyHandler({ getSelection, writeText }: SelectionClipboard) {
  return (event: CopyKey): boolean => {
    if (!event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== 'c') return true
    const text = getSelection()
    if (!text) return true
    event.preventDefault()
    if (event.type === 'keydown') writeText(text)
    return false
  }
}
