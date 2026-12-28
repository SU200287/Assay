import { describe, expect, it } from 'vitest'
import { officeAttachment } from './source-attachments'

describe('office attachment detection', () => {
  it('matches Word and Excel names regardless of case or surrounding spaces', () => {
    expect(officeAttachment([{ name: '需求说明.DOCX' }])?.name).toBe('需求说明.DOCX')
    expect(officeAttachment([{ name: ' 工时统计.xlsx ' }])?.name).toBe(' 工时统计.xlsx ')
    expect(officeAttachment([{ name: '旧表.XLS' }])?.name).toBe('旧表.XLS')
    expect(officeAttachment([{ name: 'WPS.wps' }])?.name).toBe('WPS.wps')
    expect(officeAttachment([{ name: 'WPS.et' }])?.name).toBe('WPS.et')
  })

  it('matches by MIME as well and leaves other files alone', () => {
    expect(officeAttachment([{ name: 'noextension', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }])?.name).toBe('noextension')
    expect(officeAttachment([{ name: 'screenshot.png' }, { name: 'readme.pdf' }, { name: 'archive.zip' }])).toBeNull()
    expect(officeAttachment([])).toBeNull()
    expect(officeAttachment(undefined)).toBeNull()
  })
})
