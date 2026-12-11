// GitHub 的 callout：引用块以 [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION]
// 开头时画成提示框，并把标记本身从正文里去掉。必须排在 remark-breaks 前面，
// 否则换行插件会先把标记行和正文拆开。

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  data?: { hProperties?: Record<string, unknown> }
}

const ALERT = /^\[!(note|tip|important|warning|caution)\](?:[ \t]*\n|[ \t]+|$)/i

function markAlert(quote: MarkdownNode): void {
  const paragraph = quote.children?.[0]
  const text = paragraph?.type === 'paragraph' ? paragraph.children?.[0] : undefined
  if (!paragraph || text?.type !== 'text' || text.value === undefined) return
  const match = ALERT.exec(text.value)
  const kind = match?.[1]?.toLowerCase()
  if (!match || !kind) return
  text.value = text.value.slice(match[0].length)
  // 标记独占一行时留下空段落，会多出一个间距。
  if (text.value === '' && paragraph.children?.length === 1) quote.children?.shift()
  quote.data = {
    ...quote.data,
    hProperties: {
      ...quote.data?.hProperties,
      className: ['md-alert'],
      dataAlert: kind
    }
  }
}

export function remarkAlerts() {
  const walk = (node: MarkdownNode): void => {
    for (const child of node.children ?? []) {
      if (child.type === 'blockquote') markAlert(child)
      walk(child)
    }
  }
  return walk
}
