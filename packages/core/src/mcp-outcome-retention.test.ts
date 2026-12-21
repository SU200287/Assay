import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AttachmentStore } from './attachment-store'
import { createOutcomeRetention, estimateOutcomeTokens, MCP_IMAGE_INLINE_TOKENS } from './mcp-outcome-retention'

const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-retention-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAARSURBVBhXY/jPwABC/xlgAAAz3gP9YIrDlwAAAABJRU5ErkJggg=='

describe('MCP outcome retention', () => {
  it('leaves a result under budget untouched', async () => {
    const retain = createOutcomeRetention({ directory: path.join(root, 'under'), maxInlineTokens: 1_000 })
    const result = { content: [{ type: 'text' as const, text: 'short result' }], isError: false }
    expect(await retain('browser_snapshot', result)).toBe(result)
  })

  it('spills an oversized text result and keeps a head/tail preview with the file path', async () => {
    const directory = path.join(root, 'text')
    const retain = createOutcomeRetention({ directory, maxInlineTokens: 400, now: () => 123, nonce: () => 'abc' })
    const full = `${'head '.repeat(400)}MIDDLE-${'tail '.repeat(400)}`
    const result = { content: [{ type: 'text' as const, text: full }], isError: false }
    const retained = await retain('terminal_run', result)
    const block = retained.content.find((item) => item.type === 'text')
    expect(block && block.type === 'text' ? block.text : '').toContain('Tool output trimmed for context')
    expect(retained.content.some((item) => item.type === 'image')).toBe(false)
    expect(retained.content[0]?.type).toBe('text')
    const text = retained.content[0]?.type === 'text' ? retained.content[0].text : ''
    expect(text).toContain('[...]')
    expect(text).toContain('tail tail tail')
    expect(estimateOutcomeTokens(text)).toBeLessThanOrEqual(400)
    const file = path.join(directory, '123-terminal_run-abc.txt')
    expect(existsSync(file)).toBe(true)
    expect(text).toContain(file)
    expect(readFileSync(file, 'utf8')).toContain(full)
    expect(text).toContain('bytes')
    expect(text).toContain('lines')
  })

  it('saves an oversized image and keeps it inline only while the budget allows', async () => {
    const directory = path.join(root, 'image')
    const full = 'x'.repeat(20_000)
    const result = { content: [{ type: 'image' as const, data: PNG_1X1, mimeType: 'image/png' }, { type: 'text' as const, text: full }], isError: false }

    const tight = createOutcomeRetention({ directory, maxInlineTokens: 900, now: () => 1, nonce: () => 'tight' })
    const retainedTight = await tight('browser_screenshot', result)
    expect(retainedTight.content.some((item) => item.type === 'image')).toBe(false)
    const tightText = retainedTight.content.find((item) => item.type === 'text')
    const tightNotice = tightText && tightText.type === 'text' ? tightText.text : ''
    expect(tightNotice).toContain('Omitted 1 image')
    expect(tightNotice).toContain('1-browser_screenshot-tight-image-0.png')
    expect(existsSync(path.join(directory, '1-browser_screenshot-tight-image-0.png'))).toBe(true)

    const loose = createOutcomeRetention({ directory, maxInlineTokens: 4_000, now: () => 2, nonce: () => 'loose' })
    const retainedLoose = await loose('browser_screenshot', result)
    expect(retainedLoose.content.some((item) => item.type === 'image')).toBe(true)
    const looseText = retainedLoose.content.find((item) => item.type === 'text')
    const looseNotice = looseText && looseText.type === 'text' ? looseText.text : ''
    expect(estimateOutcomeTokens(looseNotice) + MCP_IMAGE_INLINE_TOKENS).toBeLessThanOrEqual(4_000)
    expect(existsSync(path.join(directory, '2-browser_screenshot-loose-image-0.png'))).toBe(true)
  })

  it('stores spilled images in the attachment store when one is provided', async () => {
    const directory = path.join(root, 'store-spill')
    const attachmentsDirectory = path.join(root, 'attachments')
    mkdirSync(attachmentsDirectory, { recursive: true })
    const attachments = new AttachmentStore(attachmentsDirectory)
    const retain = createOutcomeRetention({ directory, attachments, maxInlineTokens: 900, now: () => 3, nonce: () => 'store' })
    const result = { content: [{ type: 'image' as const, data: PNG_1X1, mimeType: 'image/png' }, { type: 'text' as const, text: 'y'.repeat(20_000) }], isError: false }
    const retained = await retain('browser_screenshot', result)
    const text = retained.content.find((item) => item.type === 'text')
    const notice = text && text.type === 'text' ? text.text : ''
    const match = /Images: (.+?\.png)/.exec(notice)
    expect(match).not.toBeNull()
    expect(existsSync(match?.[1] ?? '')).toBe(true)
  })

  it('does not split a surrogate pair while trimming', async () => {
    const directory = path.join(root, 'surrogate')
    const retain = createOutcomeRetention({ directory, maxInlineTokens: 60, now: () => 4, nonce: () => 'emoji' })
    const full = '😀'.repeat(500)
    const retained = await retain('some_tool', { content: [{ type: 'text', text: full }], isError: false })
    const text = retained.content[0]?.type === 'text' ? retained.content[0].text : ''
    for (const character of text) {
      const codePoint = character.codePointAt(0) ?? 0
      expect(codePoint >= 0xd800 && codePoint <= 0xdfff).toBe(false)
    }
  })

  it('keeps only the newest spilled files within the file cap', async () => {
    const directory = path.join(root, 'prune')
    const full = { content: [{ type: 'text' as const, text: 'w'.repeat(8_000) }], isError: false }
    for (let i = 1; i <= 3; i++) {
      const retain = createOutcomeRetention({ directory, maxInlineTokens: 100, now: () => i, nonce: () => `n${i}`, maxFiles: 2 })
      await retain('terminal_run', full)
    }
    const { readdirSync } = await import('node:fs')
    expect(readdirSync(directory).filter((name) => name.endsWith('.txt')).sort())
      .toEqual(['2-terminal_run-n2.txt', '3-terminal_run-n3.txt'])
  })

  it('keeps the original result when the spill directory cannot be written', async () => {
    const directory = path.join(root, 'text')
    const blocker = path.join(root, 'not-a-dir')
    const retain = createOutcomeRetention({ directory: path.join(blocker, 'child'), maxInlineTokens: 50 })
    const result = { content: [{ type: 'text' as const, text: 'z'.repeat(10_000) }], isError: false }
    // A file sitting where the directory should be makes mkdir fail; the original stays visible.
    const { writeFileSync } = await import('node:fs')
    writeFileSync(blocker, 'x')
    expect(await retain('terminal_run', result)).toBe(result)
  })
})
