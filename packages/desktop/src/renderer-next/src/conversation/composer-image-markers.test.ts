import { describe, expect, it } from 'vitest'
import {
  imageMarkerLabel,
  imageMarkerToken,
  insertImageMarkers,
  offsetImageMarkers,
  removeImageMarkerAndRenumber,
  splitImageMarkers
} from './composer-image-markers'

describe('composer image markers', () => {
  it('inserts markers at the caret with spacing around words', () => {
    expect(insertImageMarkers('第一段', 3, 3, [1])).toEqual({
      text: '第一段 [图片 #1] ',
      caret: 12
    })
    expect(insertImageMarkers('前后', 1, 1, [1])).toEqual({
      text: '前 [图片 #1] 后',
      caret: 10
    })
    // 选区被替换成图片标记，多个标记之间仍保留空格。
    expect(insertImageMarkers('前xx后', 1, 3, [1, 2])).toEqual({
      text: '前 [图片 #1] [图片 #2] 后',
      caret: 18
    })
  })

  it('removes a marker and shifts the later numbers down', () => {
    const text = '甲 [图片 #1] 乙 [图片 #2] 丙 [图片 #3]'
    expect(removeImageMarkerAndRenumber(text, 2)).toBe('甲 [图片 #1] 乙 丙 [图片 #2]')
    expect(removeImageMarkerAndRenumber(text, 1)).toBe('甲 乙 [图片 #1] 丙 [图片 #2]')
    expect(removeImageMarkerAndRenumber(text, 9)).toBe(text)
  })

  it('shifts marker numbers when restored images follow existing draft images', () => {
    expect(offsetImageMarkers('前 [图片 #1] 后 [图片 #2]', 2)).toBe(
      '前 [图片 #3] 后 [图片 #4]'
    )
    expect(offsetImageMarkers('无标记', 2)).toBe('无标记')
  })

  it('splits text into plain runs and marker tokens', () => {
    expect(splitImageMarkers('前[图片 #2]后')).toEqual([
      '前',
      { number: 2, token: '[图片 #2]' },
      '后'
    ])
    expect(imageMarkerLabel(1)).toBe('图片 #1')
    expect(imageMarkerToken(3)).toBe('[图片 #3]')
  })
})
