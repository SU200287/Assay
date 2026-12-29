import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown, preloadMarkdownHighlight } from './Markdown'
import { MermaidDiagram } from './MermaidDiagram'

const fence = '```ts\nconst answer = 42\n```'

describe('message markdown streaming', () => {
  it('leaves code unhighlighted while the reply is still streaming', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: fence, streaming: true }))
    expect(html).not.toContain('hljs')
    expect(html).toContain('const answer = 42')
  })

  it('highlights the code once the reply has settled', async () => {
    // 高亮插件是按需加载的独立 chunk；等它到位后再做静态渲染验证最终效果。
    await preloadMarkdownHighlight()
    const html = renderToStaticMarkup(createElement(Markdown, { text: fence }))
    expect(html).toContain('hljs')
  })

  it('offers run only for a single-line shell fence', () => {
    const runnable = renderToStaticMarkup(
      createElement(Markdown, { text: '```bash\nnpm test\n```', onRunCommand: () => {} })
    )
    expect(runnable).toContain('md-code-run')
    const multiLine = renderToStaticMarkup(
      createElement(Markdown, { text: '```bash\ncd app\nnpm test\n```', onRunCommand: () => {} })
    )
    expect(multiLine).not.toContain('md-code-run')
    // 多行只粘贴到终端，避免每行被 shell 立刻执行。
    expect(multiLine).toContain('md-code-paste')
  })

  it('renders a GitHub alert as a callout without the marker text', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: '> [!WARNING]\n> 先备份再继续' }))
    expect(html).toContain('md-alert')
    expect(html).toContain('data-alert="warning"')
    expect(html).not.toContain('[!WARNING]')
    expect(html).toContain('先备份再继续')
  })

  it('turns relative project paths in table code into file links', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '| 文件 | 用途 |\n| --- | --- |\n| `Scripts/2026-12-16/uspChangeSMTMaterial.sql` | 脚本 |'
      })
    )
    expect(html).toContain('class="file-link"')
    expect(html.replace(/<[^>]+>/g, '')).toContain('Scripts/2026-12-16/uspChangeSMTMaterial.sql')
  })

  it('turns paths with spaces in a workspace directory into file links', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '- 正向脚本：`net core/06-StaticFiles/sql/20261228_Prod_LinePlan_DictionaryStatus.sql`'
      })
    )
    expect(html).toContain('class="file-link"')
    expect(html.replace(/<[^>]+>/g, '')).toContain('net core/06-StaticFiles/sql/20261228_Prod_LinePlan_DictionaryStatus.sql')
  })

  it('turns absolute paths in prose, headings and emphasis into file links', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '见 E:\\repo\\src\\a.ts，以及 **/srv/app/b.ts:12**。\n\n## C:\\repo\\docs\\guide.md'
      })
    )
    expect((html.match(/class="file-link"/g) ?? []).length).toBe(3)
    expect(html).toContain('E:\\repo\\src\\a.ts')
    expect(html.replace(/<[^>]+>/g, '')).toContain('/srv/app/b.ts:12')
    expect(html).toContain('C:\\repo\\docs\\guide.md')
  })

  it('opens local markdown links in the file panel and keeps web links external', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '[脚本](api/prod/linePlan.ts) [编码](file:///C:/repo/a%20b.ts) [官网](https://example.com/a.ts)'
      })
    )
    expect((html.match(/class="file-link"/g) ?? []).length).toBe(2)
    expect(html).toContain('>脚本<')
    expect(html).toContain('href="https://example.com/a.ts"')
    expect(html).not.toContain('href="api/prod/linePlan.ts"')
  })

  it('labels table cells from their headers and keeps long paths wrappable', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '| 维度 | 路径 |\n| --- | --- |\n| 代码 | `Code/Web/InventoryList.aspx.cs:13` |'
      })
    )
    expect(html).toContain('data-label="维度"')
    expect(html).toContain('data-label="路径"')
    expect(html).toContain('class="md-path-segment"')
    expect(html.replace(/<[^>]+>/g, '')).toContain('Code/Web/InventoryList.aspx.cs:13')
  })

  it('renders a markdown file as a document with GFM tables, aligned cells and sanitized HTML', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '<details open><summary>更多</summary><p>内容</p></details>\n\n<script>alert(1)</script>\n\n> [!NOTE]\n> 备注\n\n| 项 | 值 |\n| :--- | ---: |\n| 状态 | `完成` |',
        filePath: '/project/docs/guide.md'
      })
    )
    expect(html).toContain('markdown-document')
    expect(html).toContain('<details')
    expect(html).toContain('<summary>更多</summary>')
    expect(html).not.toContain('<script')
    expect(html).toContain('md-alert')
    expect(html).toContain('data-alert="note"')
    expect(html).toContain('md-table')
    expect(html).toContain('<table>')
    expect(html).toContain('style="text-align:left"')
    expect(html).toContain('style="text-align:right"')
  })

  it('resolves relative links and images in markdown file previews', () => {
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        text: '[Next](../README.md#L12)\n\n![Diagram](images/a%20b.png)\n\n![Badge](https://example.com/badge.png)\n\n[Web](https://example.com)',
        filePath: 'C:\\project\\docs\\guide.md'
      })
    )
    expect(html).toContain('class="md-file-link"')
    expect(html).toContain('title="C:\\project\\README.md"')
    expect(html).toContain('src="antumi-preview://file/C:/project/docs/images/a%20b.png"')
    expect(html).toContain('href="https://example.com/badge.png"')
    expect(html).not.toContain('src="https://example.com')
    expect(html).toContain('href="https://example.com"')
  })

  it('keeps a mermaid block as source while the reply is streaming', () => {
    const html = renderToStaticMarkup(
      createElement(MermaidDiagram, {
        source: 'graph TD; A-->B',
        streaming: true,
        code: createElement('pre', null, 'graph TD; A-->B')
      })
    )
    expect(html).toContain('graph TD; A--&gt;B')
    expect(html).not.toContain('md-mermaid-figure')
  })
})
