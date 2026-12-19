import { describe, expect, it } from 'vitest'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { CODE_VIEWER_MAX_CHARS, fallbackLanguageName, isMarkdownPath, showsCodeViewer } from './code-preview'

function tab(overrides: Partial<Parameters<typeof showsCodeViewer>[0]> = {}) {
  return {
    path: 'Code/Web/Hold/Hold.aspx',
    text: '<% Page Language="C#" %>',
    editing: false,
    binary: null,
    source: false,
    ...overrides
  }
}

describe('fallbackLanguageName', () => {
  it('maps ASP.NET/Asp and single-file components to HTML highlighting', () => {
    expect(fallbackLanguageName('Code/Web/Hold/Hold.aspx')).toBe('HTML')
    expect(fallbackLanguageName('Views/Index.cshtml')).toBe('HTML')
    expect(fallbackLanguageName('Views/Web.config.MASTER')).toBe('HTML')
    expect(fallbackLanguageName('src/App.svelte')).toBe('HTML')
    expect(fallbackLanguageName('src/pages/index.astro')).toBe('HTML')
  })

  it('maps CSS-like extensions without a package to CSS highlighting', () => {
    expect(fallbackLanguageName('src/theme.pcss')).toBe('CSS')
    expect(fallbackLanguageName('src/app.wxss')).toBe('CSS')
  })

  it('leaves extensions with dedicated language packages alone', () => {
    expect(fallbackLanguageName('src/App.vue')).toBeNull()
    expect(fallbackLanguageName('src/app.ts')).toBeNull()
    expect(fallbackLanguageName('src/style.scss')).toBeNull()
    expect(fallbackLanguageName('Program.cs')).toBeNull()
    expect(fallbackLanguageName('page.html')).toBeNull()
  })
})

describe('frontend language resolution', () => {
  it('matches Vue/JS/TS/CSS family files to dedicated CodeMirror language packages', () => {
    const cases: [string, string][] = [
      ['src/App.vue', 'Vue'],
      ['src/main.js', 'JavaScript'],
      ['src/main.mjs', 'JavaScript'],
      ['src/App.jsx', 'JSX'],
      ['src/App.tsx', 'TSX'],
      ['src/types.ts', 'TypeScript'],
      ['src/theme.css', 'CSS'],
      ['src/theme.scss', 'SCSS'],
      ['src/theme.less', 'LESS'],
      ['src/theme.sass', 'Sass'],
      ['src/index.html', 'HTML'],
      ['src/data.json', 'JSON']
    ]
    for (const [path, expected] of cases) {
      const fileName = path.split('/').at(-1) ?? path
      expect(LanguageDescription.matchFilename(languages, fileName)?.name, path).toBe(expected)
    }
  })

  it('only falls back to HTML/CSS when no dedicated package matches', () => {
    for (const path of ['App.vue', 'main.js', 'App.tsx', 'style.css', 'theme.scss', 'index.html']) {
      const fileName = path.split('/').at(-1) ?? path
      expect(LanguageDescription.matchFilename(languages, fileName)).not.toBeNull()
      expect(fallbackLanguageName(fileName), path).toBeNull()
    }
  })
})

describe('isMarkdownPath', () => {
  it('recognizes markdown extensions regardless of case', () => {
    expect(isMarkdownPath('README.md')).toBe(true)
    expect(isMarkdownPath('docs/guide.MARKDOWN')).toBe(true)
    expect(isMarkdownPath('notes.txt')).toBe(false)
  })
})

describe('showsCodeViewer', () => {
  it('uses the code viewer for source files, including ASP.NET pages', () => {
    expect(showsCodeViewer(tab())).toBe(true)
    expect(showsCodeViewer(tab({ path: 'Code/Web/App.cs' }))).toBe(true)
    expect(showsCodeViewer(tab({ path: 'notes.txt', text: 'plain' }))).toBe(true)
  })

  it('keeps rendered previews for markdown, delimited and notebooks until 原文 is selected', () => {
    expect(showsCodeViewer(tab({ path: 'README.md', text: '# title' }))).toBe(false)
    expect(showsCodeViewer(tab({ path: 'README.md', text: '# title', source: true }))).toBe(true)
    expect(showsCodeViewer(tab({ path: 'data.csv', text: 'a,b' }))).toBe(false)
    expect(showsCodeViewer(tab({ path: 'data.csv', text: 'a,b', source: true }))).toBe(true)
    expect(showsCodeViewer(tab({ path: 'demo.ipynb', text: '{}' }))).toBe(false)
  })

  it('never uses the code viewer for binary files or the editable branch', () => {
    expect(showsCodeViewer(tab({ binary: { kind: 'image' } }))).toBe(false)
    expect(showsCodeViewer(tab({ editing: true }))).toBe(false)
  })

  it('falls back to plain text for documents over the size limit', () => {
    expect(showsCodeViewer(tab({ text: 'x'.repeat(CODE_VIEWER_MAX_CHARS) }))).toBe(false)
  })
})
