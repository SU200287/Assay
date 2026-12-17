// Jupyter Notebook 预览只读取单元格源和常见输出；HTML 输出不执行，避免把文件里的脚本带进来。
export type NotebookOutput =
  | { kind: 'text'; text: string }
  | { kind: 'markdown'; text: string }
  | { kind: 'image'; mime: string; data: string }

export type NotebookCell = {
  kind: 'markdown' | 'code' | 'raw'
  source: string
  outputs: NotebookOutput[]
}

const MAX_CELLS = 500
const MAX_SOURCE_CHARS = 200_000
const MAX_OUTPUT_CHARS = 100_000

function joined(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.filter((part): part is string => typeof part === 'string').join('')
  return ''
}

function outputOf(raw: unknown): NotebookOutput | null {
  if (!raw || typeof raw !== 'object') return null
  const output = raw as Record<string, unknown>
  if (output.output_type === 'error') {
    const text = [output.ename, output.evalue, ...(Array.isArray(output.traceback) ? output.traceback : [])]
      .filter((part): part is string => typeof part === 'string')
      .join('\n')
    return text ? { kind: 'text', text: text.slice(0, MAX_OUTPUT_CHARS) } : null
  }
  const data = output.data
  if (data && typeof data === 'object') {
    const bundle = data as Record<string, unknown>
    const markdown = joined(bundle['text/markdown'])
    if (markdown) return { kind: 'markdown', text: markdown.slice(0, MAX_OUTPUT_CHARS) }
    const png = joined(bundle['image/png'])
    if (png) return { kind: 'image', mime: 'image/png', data: png }
    const jpeg = joined(bundle['image/jpeg'])
    if (jpeg) return { kind: 'image', mime: 'image/jpeg', data: jpeg }
    const text = joined(bundle['text/plain'])
    if (text) return { kind: 'text', text: text.slice(0, MAX_OUTPUT_CHARS) }
  }
  const text = joined(output.text)
  return text ? { kind: 'text', text: text.slice(0, MAX_OUTPUT_CHARS) } : null
}

export function parseNotebook(text: string): NotebookCell[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { cells?: unknown }).cells)) {
    return null
  }
  const cells = (parsed as { cells: unknown[] }).cells.slice(0, MAX_CELLS)
  return cells.flatMap((raw): NotebookCell[] => {
    if (!raw || typeof raw !== 'object') return []
    const cell = raw as Record<string, unknown>
    const kind =
      cell.cell_type === 'markdown' ? 'markdown' : cell.cell_type === 'code' ? 'code' : 'raw'
    const source = joined(cell.source).slice(0, MAX_SOURCE_CHARS)
    const outputs = Array.isArray(cell.outputs)
      ? cell.outputs.map(outputOf).filter((output): output is NotebookOutput => output !== null).slice(0, 100)
      : []
    return [{ kind, source, outputs }]
  })
}
