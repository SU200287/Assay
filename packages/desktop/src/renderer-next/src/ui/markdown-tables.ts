// 窄容器里表格的每一行会堆叠成卡片，表头被隐藏；把表头文字写到每个单元格上，
// 堆叠后 CSS 用 attr(data-label) 显示字段名。必须排在 remark-gfm 之后。

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  data?: { hProperties?: Record<string, unknown> }
}

function plainText(node: MarkdownNode): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value ?? ''
  if (node.type === 'break') return ' '
  return (node.children ?? []).map(plainText).join('')
}

export function remarkTableLabels() {
  const walk = (node: MarkdownNode): void => {
    if (node.type === 'table') {
      const [header, ...rows] = node.children ?? []
      const labels = (header?.children ?? []).map((cell) => plainText(cell).replace(/\s+/g, ' ').trim())
      for (const row of rows) {
        for (const [index, cell] of (row.children ?? []).entries()) {
          const label = labels[index]
          if (label) {
            cell.data = {
              ...cell.data,
              hProperties: { ...cell.data?.hProperties, dataLabel: label }
            }
          }
        }
      }
      return
    }
    for (const child of node.children ?? []) walk(child)
  }
  return walk
}
