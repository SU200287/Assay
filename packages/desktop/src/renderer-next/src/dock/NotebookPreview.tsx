import { useMemo, type UIEvent } from 'react'
import { Markdown } from '../ui/Markdown'
import { parseNotebook } from './notebook'

/** Jupyter Notebook 只读预览：Markdown 单元格照常渲染，代码和常见输出按纯文本/图片显示。 */
export function NotebookPreview({
  path,
  text,
  onScroll
}: {
  path: string
  text: string
  onScroll?: (event: UIEvent<HTMLElement>) => void
}) {
  const cells = useMemo(() => parseNotebook(text), [text])
  if (!cells) {
    return (
      <pre className="explorer-notebook-text explorer-notebook-fallback" data-scroll onScroll={onScroll}>
        {text}
      </pre>
    )
  }
  if (!cells.length) {
    return <div className="explorer-notebook-empty">{path.split(/[\\/]/).at(-1)} 没有单元格</div>
  }
  return (
    <div className="explorer-notebook" data-scroll onScroll={onScroll}>
      {cells.map((cell, index) => (
        <section
          key={index}
          className="explorer-notebook-cell"
          data-kind={cell.kind}
          aria-label={`单元格 ${index + 1} · ${cell.kind}`}
        >
          <span className="explorer-notebook-index mono">{index + 1}</span>
          {cell.kind === 'markdown' ? (
            <div className="explorer-notebook-markdown">
              <Markdown text={cell.source} />
            </div>
          ) : (
            <pre className="explorer-notebook-source">{cell.source}</pre>
          )}
          {cell.outputs.length ? (
            <div className="explorer-notebook-outputs">
              {cell.outputs.map((output, outputIndex) =>
                output.kind === 'image' ? (
                  <img
                    key={outputIndex}
                    className="explorer-notebook-image"
                    src={`data:${output.mime};base64,${output.data}`}
                    alt={`单元格 ${index + 1} 的输出图片`}
                    loading="lazy"
                  />
                ) : output.kind === 'markdown' ? (
                  <div key={outputIndex} className="explorer-notebook-markdown">
                    <Markdown text={output.text} />
                  </div>
                ) : (
                  <pre key={outputIndex} className="explorer-notebook-text">
                    {output.text}
                  </pre>
                )
              )}
            </div>
          ) : null}
        </section>
      ))}
    </div>
  )
}
