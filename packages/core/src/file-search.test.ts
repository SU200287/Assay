import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MAX_CONTENT_MATCHES } from '@antumi/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_CONTENT_MATCHES_PER_FILE, MAX_CONTENT_PREVIEW_CHARS, findFiles, parseGitGrep, searchContent, searchFiles } from './file-search'

describe('findFiles', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-find-file-'))
    execFileSync('git', ['init', '-q'], { cwd: root })
    mkdirSync(path.join(root, 'src/rules/deep'), { recursive: true })
    mkdirSync(path.join(root, 'node_modules/pkg'), { recursive: true })
    writeFileSync(path.join(root, 'src/rules/inventory.json'), '{}')
    writeFileSync(path.join(root, 'src/rules/deep/inventory.json'), '{}')
    writeFileSync(path.join(root, 'node_modules/pkg/inventory.json'), '{}')
    writeFileSync(path.join(root, '.gitignore'), 'node_modules\n')
    execFileSync('git', ['add', 'src/rules/inventory.json'], { cwd: root })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('finds a file by its name, tracked or not, the shallowest first, never an ignored one', async () => {
    expect(await findFiles([root], 'inventory.json')).toEqual([
      path.join(root, 'src/rules/inventory.json'),
      path.join(root, 'src/rules/deep/inventory.json')
    ])
  })

  it('takes the tail of a path, and finds nothing outside a repo', async () => {
    expect(await findFiles([root], 'deep/inventory.json')).toEqual([path.join(root, 'src/rules/deep/inventory.json')])
    expect(await findFiles([root], './rules/inventory.json')).toEqual([path.join(root, 'src/rules/inventory.json')])
    expect(await findFiles([os.tmpdir()], 'inventory.json')).toEqual([])
  })
})

describe('searchFiles', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-search-files-'))
    execFileSync('git', ['init', '-q'], { cwd: root })
    mkdirSync(path.join(root, 'src/components'), { recursive: true })
    mkdirSync(path.join(root, 'dist'), { recursive: true })
    writeFileSync(path.join(root, 'src/components/ChatComposer.tsx'), '')
    writeFileSync(path.join(root, 'src/composer.ts'), '')
    writeFileSync(path.join(root, 'src/chat-composer-notes.md'), '')
    writeFileSync(path.join(root, 'README.md'), '')
    writeFileSync(path.join(root, 'dist/composer.js'), '')
    writeFileSync(path.join(root, '.gitignore'), 'dist\n')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const relatives = async (roots: string[], query: string) => (await searchFiles(roots, query)).map((match) => `${match.kind === 'directory' ? 'd' : 'f'}:${match.relative}`)

  it('ranks a name starting with the query over one containing it, then paths, then scattered letters', async () => {
    expect(await relatives([root], 'compo')).toEqual([
      'd:src/components',
      'f:src/composer.ts',
      'f:src/chat-composer-notes.md',
      'f:src/components/ChatComposer.tsx'
    ])
    expect(await relatives([root], 'notesmd')).toEqual(['f:src/chat-composer-notes.md'])
  })

  it('gives the top level for an empty query, folders first, never an ignored one', async () => {
    expect(await relatives([root], '')).toEqual(['d:src', 'f:README.md', 'f:.gitignore'])
  })

  it('answers with absolute paths and the root each came from', async () => {
    const [first] = await searchFiles([root], 'readme')
    expect(first).toEqual({ path: path.join(root, 'README.md'), root, relative: 'README.md', kind: 'file' })
  })

  it('walks a folder outside git, skipping dot folders and node_modules', async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), 'antumi-search-plain-'))
    try {
      mkdirSync(path.join(plain, 'notes'), { recursive: true })
      mkdirSync(path.join(plain, 'node_modules/pkg'), { recursive: true })
      mkdirSync(path.join(plain, '.cache'), { recursive: true })
      writeFileSync(path.join(plain, 'notes/plan.md'), '')
      writeFileSync(path.join(plain, 'node_modules/pkg/plan.md'), '')
      writeFileSync(path.join(plain, '.cache/plan.md'), '')
      expect(await relatives([plain], 'plan')).toEqual(['f:notes/plan.md'])
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })
})

describe('parseGitGrep', () => {
  it('reads the NUL-delimited path and line number, even when the path holds a newline', () => {
    expect(parseGitGrep('src/a b.ts\0' + '12\0const needle = 1\r\n' + 'weird\nname.ts\0' + '3\0needle here\n')).toEqual({
      lines: [
        { file: 'src/a b.ts', lineNumber: 12, text: 'const needle = 1' },
        { file: 'weird\nname.ts', lineNumber: 3, text: 'needle here' }
      ],
      truncated: false
    })
  })

  it('drops a malformed record and stops at the scan limit', () => {
    expect(parseGitGrep('broken\0x\0')).toEqual({ lines: [], truncated: false })
    expect(parseGitGrep('a.ts\0' + '1\0needle\n' + 'b.ts\0' + '1\0needle\n', 1)).toEqual({
      lines: [{ file: 'a.ts', lineNumber: 1, text: 'needle' }],
      truncated: true
    })
  })
})

describe('searchContent', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-search-content-'))
    execFileSync('git', ['init', '-q'], { cwd: root })
    mkdirSync(path.join(root, 'src/deep'), { recursive: true })
    mkdirSync(path.join(root, 'dist'), { recursive: true })
    writeFileSync(path.join(root, 'README.md'), 'intro\nNeedle in readme\n')
    writeFileSync(path.join(root, 'src/alpha.ts'), 'first\nconst needle = 1\n')
    writeFileSync(path.join(root, 'src/beta.ts'), 'NEEDLE at the top\n')
    writeFileSync(path.join(root, 'src/deep/gamma.ts'), 'a\nb\nneedle deep\n')
    writeFileSync(path.join(root, 'dist/ignored.js'), 'needle ignored\n')
    writeFileSync(path.join(root, '.gitignore'), 'dist\n')
    // A NUL byte marks it binary; git grep -I and the fallback reader both leave it out.
    writeFileSync(path.join(root, 'binary.bin'), Buffer.from([0, 110, 101, 101, 100, 108, 101]))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('finds literal case-insensitive matches, shallowest first, skipping ignored and binary files', async () => {
    const result = await searchContent([root], 'NEEDLE')
    expect(result.truncated).toBe(false)
    expect(result.matches.map((match) => `${match.relative}:${match.lineNumber}`)).toEqual([
      'README.md:2',
      'src/alpha.ts:2',
      'src/beta.ts:1',
      'src/deep/gamma.ts:3'
    ])
  })

  it('returns the absolute path, project root and a trimmed, shortened preview', async () => {
    writeFileSync(path.join(root, 'src/long.ts'), `   needle ${'x'.repeat(MAX_CONTENT_PREVIEW_CHARS + 20)}   \n`)
    const result = await searchContent([root], 'needle')
    const match = result.matches.find((each) => each.relative === 'src/long.ts')
    expect(match).toMatchObject({ path: path.join(root, 'src/long.ts'), root, relative: 'src/long.ts', lineNumber: 1 })
    expect(match?.preview.length).toBe(MAX_CONTENT_PREVIEW_CHARS)
    expect(match?.preview.startsWith('needle xxx')).toBe(true)
    expect(match?.preview.endsWith('…')).toBe(true)
  })

  it('caps one file at a handful of lines and says results were cut', async () => {
    writeFileSync(path.join(root, 'many.ts'), Array.from({ length: 20 }, (_, index) => `needle ${index}`).join('\n'))
    const result = await searchContent([root], 'needle')
    const many = result.matches.filter((match) => match.relative === 'many.ts')
    expect(many).toHaveLength(MAX_CONTENT_MATCHES_PER_FILE)
    expect(many.map((match) => match.lineNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(result.truncated).toBe(true)
  })

  it('stops at the overall result cap', async () => {
    for (let file = 0; file < 12; file += 1) {
      const name = `cap${String(file).padStart(2, '0')}.ts`
      writeFileSync(path.join(root, name), Array.from({ length: 10 }, (_, line) => `needle ${line}`).join('\n'))
    }
    const result = await searchContent([root], 'needle')
    expect(result.matches).toHaveLength(MAX_CONTENT_MATCHES)
    expect(result.truncated).toBe(true)
  })

  it('reads a folder outside git with the same bounds, skipping build output and binary files', async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), 'antumi-content-plain-'))
    try {
      mkdirSync(path.join(plain, 'notes'), { recursive: true })
      mkdirSync(path.join(plain, 'dist'), { recursive: true })
      mkdirSync(path.join(plain, 'node_modules/pkg'), { recursive: true })
      writeFileSync(path.join(plain, 'notes/plan.md'), 'first\nneedle here\n')
      writeFileSync(path.join(plain, 'dist/bundle.js'), 'needle\n')
      writeFileSync(path.join(plain, 'node_modules/pkg/index.js'), 'needle\n')
      writeFileSync(path.join(plain, 'binary.bin'), Buffer.from([0, 110, 101, 101, 100, 108, 101]))
      expect(await searchContent([plain], 'NEEDLE')).toEqual({
        matches: [{ path: path.join(plain, 'notes/plan.md'), root: plain, relative: 'notes/plan.md', lineNumber: 2, preview: 'needle here' }],
        truncated: false
      })
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })

  it('answers a blank query or a projectless chat with nothing', async () => {
    expect(await searchContent([root], '   ')).toEqual({ matches: [], truncated: false })
    expect(await searchContent([''], 'needle')).toEqual({ matches: [], truncated: false })
  })
})
