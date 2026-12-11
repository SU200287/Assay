// 编辑器统一以 LF 编辑，保存时再按原文件恢复 BOM 和 CRLF。textarea 会悄悄把 CRLF 归一成 LF，
// 所以行尾不能依赖文本框里的值，必须在打开时记住、保存时还原。

export type FileLineEnding = 'lf' | 'crlf'

export type FileFormat = {
  bom: boolean
  lineEnding: FileLineEnding
  mixedLineEndings: boolean
}

export type FormattedFile = FileFormat & { text: string }

/** 把磁盘内容转成编辑器文本，并记住保存时需要的格式。 */
export function readFileFormat(
  raw: string,
  meta?: {
    bom?: boolean
    lineEnding?: FileLineEnding
    mixedLineEndings?: boolean
  }
): FormattedFile {
  const rawBom = raw.startsWith('﻿')
  const body = rawBom ? raw.slice(1) : raw
  const crlf = (body.match(/\r\n/g) ?? []).length
  const newlines = (body.match(/\r\n|\r|\n/g) ?? []).length
  const lineEnding =
    meta?.lineEnding ?? (crlf > 0 && newlines === crlf ? 'crlf' : 'lf')
  return {
    text: body.replace(/\r\n?/g, '\n'),
    bom: meta?.bom === true || rawBom,
    lineEnding,
    mixedLineEndings: meta?.mixedLineEndings ?? (crlf > 0 && newlines > crlf)
  }
}

/** 编辑器文本写回磁盘：先按行尾展开，再补回 BOM。 */
export function diskTextOf(tab: {
  draft: string
  bom?: boolean
  lineEnding?: FileLineEnding
}): string {
  // 草稿理论上已经是 LF，但粘贴或其他来源可能带 CR；先归一，避免 CRLF 被写成 CRCRLF。
  const normalized = tab.draft.replace(/\r\n?/g, '\n')
  const body = tab.lineEnding === 'crlf' ? normalized.replaceAll('\n', '\r\n') : normalized
  return (tab.bom ? '﻿' : '') + body
}
