// 输入框里的图片位置占位标记：粘贴/添加图片时把 `[图片 #N]` 插进正文光标处，
// 发送后它随正文写入历史，后续查看聊天记录时能知道每张图片接在哪段文字后面。
// 编号对应待发送图片列表的顺序（1 开始），与缩略图一致。

const IMAGE_MARKER = /\[图片 #(\d+)\]/g

/** 图片胶囊上显示的名字，不含方括号。 */
export function imageMarkerLabel(number: number): string {
  return `图片 #${number}`
}

/** 写进正文的标记文本；发送给 Agent 与历史记录都使用同一份。 */
export function imageMarkerToken(number: number): string {
  return `[${imageMarkerLabel(number)}]`
}

export type ImageMarkerPart = string | { number: number; token: string }

/** 把一段正文拆成普通文本和图片标记，供输入框镜像层和历史消息渲染胶囊。 */
export function splitImageMarkers(text: string): ImageMarkerPart[] {
  const parts: ImageMarkerPart[] = []
  let last = 0
  for (const match of text.matchAll(IMAGE_MARKER)) {
    const index = match.index ?? 0
    if (index > last) parts.push(text.slice(last, index))
    parts.push({ number: Number(match[1]), token: match[0] })
    last = index + match[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

/**
 * 在选区 [from, to) 处插入图片标记，并用空格与前后文字隔开，避免标记和正文粘连。
 * 返回新正文和插入后的光标位置（落在标记后的空格之后）。
 */
export function insertImageMarkers(
  text: string,
  from: number,
  to: number,
  numbers: readonly number[]
): { text: string; caret: number } {
  if (!numbers.length) return { text, caret: from }
  const start = Math.max(0, Math.min(from, text.length))
  const end = Math.max(start, Math.min(to, text.length))
  const before = text.slice(0, start)
  const after = text.slice(end)
  const tokens = numbers.map(imageMarkerToken).join(' ')
  const lead = before === '' || /\s$/.test(before) ? '' : ' '
  const trail = /^\s/.test(after) ? '' : ' '
  const inserted = `${lead}${tokens}${trail}`
  return { text: `${before}${inserted}${after}`, caret: start + inserted.length }
}

/**
 * 移除被删图片的标记（连同其后一个空格），并把后面的编号前移一位，
 * 保证标记编号始终与剩余缩略图顺序一致。
 */
export function removeImageMarkerAndRenumber(text: string, removedNumber: number): string {
  if (!text.includes('[图片 #')) return text
  const token = imageMarkerToken(removedNumber)
  const without = text.replaceAll(`${token} `, '').replaceAll(token, '')
  return without.replace(IMAGE_MARKER, (match, digits: string) => {
    const number = Number(digits)
    return number > removedNumber ? imageMarkerToken(number - 1) : match
  })
}

/** 把正文里所有图片标记的整体编号向后平移，供已带图片的草稿再取回排队消息时对齐顺序。 */
export function offsetImageMarkers(text: string, offset: number): string {
  if (offset <= 0 || !text.includes('[图片 #')) return text
  return text.replace(IMAGE_MARKER, (_match, digits: string) =>
    imageMarkerToken(Number(digits) + offset)
  )
}
