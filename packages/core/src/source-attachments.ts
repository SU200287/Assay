import type { SourceAttachmentInfo } from '@antumi/protocol'

// Word/Excel attachments (including WPS equivalents) are not handled by automated tasks: an issue
// carrying one is skipped before a conversation or task is opened.

const OFFICE_EXTENSIONS = new Set([
  '.doc', '.docx', '.docm', '.dot', '.dotx', '.dotm', '.wps',
  '.xls', '.xlsx', '.xlsm', '.xlsb', '.xlt', '.xltx', '.xltm', '.et'
])

const OFFICE_MIME = [
  /msword/i,
  /wordprocessingml/i,
  /ms-excel/i,
  /spreadsheetml/i,
  /vnd\.ms-excel/i,
  /kswps/i,
  /kset/i
]

export function officeAttachment(attachments: readonly SourceAttachmentInfo[] | undefined): SourceAttachmentInfo | null {
  for (const attachment of attachments ?? []) {
    const name = attachment.name.trim().toLocaleLowerCase()
    const dot = name.lastIndexOf('.')
    if (dot >= 0 && OFFICE_EXTENSIONS.has(name.slice(dot))) return attachment
    if (attachment.mime && OFFICE_MIME.some((pattern) => pattern.test(attachment.mime!))) return attachment
  }
  return null
}
