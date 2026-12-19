import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef
} from 'react'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { languages } from '@codemirror/language-data'
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  LanguageDescription,
  syntaxHighlighting
} from '@codemirror/language'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers
} from '@codemirror/view'
import { indentationMarkers } from '@replit/codemirror-indentation-markers'
import { tags } from '@lezer/highlight'
import { matchesKeybindingAction } from '../app/keybindings-store'
import { fallbackLanguageName } from './code-preview'

export type CodeEditorHandle = { search(): void; focus(): void }

// 与消息代码块共用一套语义色，并补齐 HTML/Vue/JSX/CSS 等前端文件的标签映射：
// 标签名偏暖、属性值偏绿、属性名与变量压暗，字符串、数字和关键字各占一档。
const highlight = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.modifier,
      tags.self,
      tags.meta,
      tags.documentMeta,
      tags.processingInstruction,
      tags.annotation
    ],
    color: 'var(--accent)'
  },
  {
    tag: [
      tags.string,
      tags.regexp,
      tags.escape,
      tags.character,
      tags.attributeValue,
      tags.url,
      tags.special(tags.string)
    ],
    color: 'var(--ok)'
  },
  {
    tag: [
      tags.number,
      tags.integer,
      tags.float,
      tags.bool,
      tags.null,
      tags.atom,
      tags.unit,
      tags.color,
      tags.literal
    ],
    color: 'var(--warn)'
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment, tags.quote],
    color: 'var(--text-3)',
    fontStyle: 'italic'
  },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.heading,
      tags.labelName,
      tags.constant(tags.variableName)
    ],
    color: 'var(--text)',
    fontWeight: '600'
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.macroName],
    color: 'var(--text)',
    fontWeight: '600'
  },
  // HTML / Vue / JSX 标签名和 CSS 元素选择器用暖色，和消息代码块的 hljs-tag 保持一致。
  { tag: tags.tagName, color: 'var(--warn)' },
  // 变量、字段和属性名压到二级文字色，让属性值和关键字更突出。
  { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: 'var(--text-2)' },
  { tag: tags.operator, color: 'var(--text-2)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket, tags.angleBracket], color: 'var(--text-3)' },
  { tag: tags.link, color: 'var(--accent)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.inserted, color: 'var(--ok)' },
  { tag: tags.deleted, color: 'var(--danger)' },
  { tag: tags.changed, color: 'var(--warn)' },
  { tag: tags.invalid, color: 'var(--danger)' }
])

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--code-bg)' },
  '&.cm-focused': { outline: 'none' },
  // 代码字号跟文档代码块一致；12px 在 Windows 中文环境里偏小，长文件阅读吃力。
  '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: 'var(--fs-body-sm)', lineHeight: '1.65' },
  '.cm-content': { padding: '8px 0', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0 10px' },
  '.cm-gutters': {
    color: 'var(--text-3)',
    backgroundColor: 'var(--code-bg)',
    borderRight: '1px solid var(--border)'
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--fill)' },
  '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer', padding: '0 4px' },
  '.cm-foldPlaceholder': {
    color: 'var(--text-3)',
    backgroundColor: 'var(--fill-2)',
    border: 'none',
    borderRadius: 'var(--radius-xs)'
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--fill-2)',
    outline: '1px solid var(--text-3)'
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--accent-bg)'
  },
  '.cm-panels': {
    color: 'var(--text)',
    backgroundColor: 'var(--surface)',
    borderColor: 'var(--border)'
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--fill-2)',
    outline: '1px solid var(--text-3)'
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--accent-bg)',
    outline: '1px solid var(--accent)'
  }
})

const markers = indentationMarkers({
  thickness: 1,
  colors: {
    light: 'var(--border-2)',
    dark: 'var(--border-2)',
    activeLight: 'var(--text-3)',
    activeDark: 'var(--text-3)'
  }
})

// CodeMirror 默认面板是英文；把常用标签换成中文，按钮和输入框仍用默认实现。
const PHRASES = EditorState.phrases.of({
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  'by word': '整词',
  regexp: '正则',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'on line': '行',
  'Go to line': '跳到行',
  go: '跳转'
})

type Props = {
  /** 文件路径；用于语言推断和查找面板的无障碍名称。 */
  path: string
  /** 初次挂载时的文本；后续编辑不会再用它覆盖编辑器。 */
  text: string
  /** 只读预览：保留行号、折叠、语法高亮和查找，但不接受输入也不抢焦点。 */
  readOnly?: boolean
  wrap: boolean
  line?: number | null
  col?: number | null
  scrollTop?: number
  scrollLeft?: number
  onChange: (text: string) => void
  onSave: (text: string) => void
  onScroll: (top: number, left: number) => void
  /** 光标已放到请求的行后清掉父组件的 lineTarget，避免切回标签时再次跳转。 */
  onLineRevealed?: () => void
}

/**
 * 文件编辑器：CodeMirror 6 的行号、折叠、括号匹配、查找和语言高亮。
 *
 * 组件只把首次文本交给 EditorView；之后编辑器的文档是唯一事实，通过 onChange 同步给标签状态。
 * 外部重新加载（自动/手动）由父组件用 resetToken 重新挂载，避免和正在输入的内容抢文档。
 */
export const CodeEditor = memo(forwardRef<CodeEditorHandle, Props>(function CodeEditor({
  path,
  text,
  readOnly = false,
  wrap,
  line = null,
  col = null,
  scrollTop = 0,
  scrollLeft = 0,
  onChange,
  onSave,
  onScroll,
  onLineRevealed
}, ref) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const wrapping = useRef(new Compartment())
  const initialText = useRef(text)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const onScrollRef = useRef(onScroll)
  const onLineRevealedRef = useRef(onLineRevealed)
  onChangeRef.current = onChange
  onSaveRef.current = onSave
  onScrollRef.current = onScroll
  onLineRevealedRef.current = onLineRevealed

  useImperativeHandle(ref, () => ({
    search: () => {
      if (editor.current) openSearchPanel(editor.current)
    },
    focus: () => editor.current?.focus()
  }), [])

  useEffect(() => {
    const parent = host.current
    if (!parent) return
    let disposed = false
    const language = new Compartment()
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initialText.current,
        extensions: [
          lineNumbers(),
          foldGutter(),
          codeFolding(),
          // 只读预览不显示当前行高亮，避免滚动时随便亮起一行让人误以为处于编辑态。
          ...(readOnly ? [] : [highlightActiveLine(), highlightActiveLineGutter(), history(), indentOnInput()]),
          drawSelection(),
          bracketMatching(),
          markers,
          keymap.of([
            ...(readOnly ? [] : [...defaultKeymap, ...historyKeymap, indentWithTab]),
            ...foldKeymap,
            ...searchKeymap
          ]),
          search({ top: true }),
          PHRASES,
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          EditorView.updateListener.of((update) => {
            if (!readOnly && update.docChanged) onChangeRef.current(update.state.sliceDoc())
          }),
          Prec.highest(EditorView.domEventHandlers({
            keydown: (event, current) => {
              if (!readOnly && matchesKeybindingAction('save-file', event)) {
                event.preventDefault()
                if (!event.repeat) onSaveRef.current(current.state.sliceDoc())
                return true
              }
              if (matchesKeybindingAction('find-in-chat', event)) {
                event.preventDefault()
                openSearchPanel(current)
                return true
              }
              return false
            }
          })),
          wrapping.current.of(wrap ? EditorView.lineWrapping : []),
          language.of([]),
          syntaxHighlighting(highlight),
          theme
        ]
      })
    })
    editor.current = view
    const name = path.split(/[\\/]/).at(-1) ?? path
    view.contentDOM.setAttribute('aria-label', `${readOnly ? '预览' : '编辑'} ${name}`)
    view.contentDOM.setAttribute('aria-readonly', String(readOnly))

    // 恢复上次阅读位置；有行号请求时由 line 的 effect 再精确滚动。预览不抢焦点。
    const restore = requestAnimationFrame(() => {
      view.scrollDOM.scrollTop = scrollTop
      view.scrollDOM.scrollLeft = scrollLeft
      if (!readOnly) view.focus()
    })
    let scrollFrame = 0
    const onViewScroll = () => {
      if (scrollFrame) return
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0
        onScrollRef.current(view.scrollDOM.scrollTop, view.scrollDOM.scrollLeft)
      })
    }
    view.scrollDOM.addEventListener('scroll', onViewScroll, { passive: true })
    // Dock 切走时编辑器可能被隐藏；再显示时要重新测量行高，否则会短暂空白或错位。
    const resize = new ResizeObserver(() => view.requestMeasure())
    resize.observe(parent)

    const fallbackName = fallbackLanguageName(name)
    const description =
      LanguageDescription.matchFilename(languages, name) ??
      (fallbackName ? languages.find((candidate) => candidate.name === fallbackName) : undefined)
    if (description) {
      void description.load().then((support) => {
        if (!disposed) view.dispatch({ effects: language.reconfigure(support) })
      }).catch(() => {})
    }

    return () => {
      disposed = true
      cancelAnimationFrame(restore)
      if (scrollFrame) cancelAnimationFrame(scrollFrame)
      view.scrollDOM.removeEventListener('scroll', onViewScroll)
      resize.disconnect()
      view.destroy()
      editor.current = null
    }
    // 只在挂载时创建；父组件通过 key（path + resetToken）处理重新加载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    editor.current?.dispatch({
      effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : [])
    })
  }, [wrap])

  useEffect(() => {
    const view = editor.current
    if (!view || line === null) return
    const frame = requestAnimationFrame(() => {
      const number = Math.max(1, Math.min(view.state.doc.lines, line))
      const lineInfo = view.state.doc.line(number)
      const anchor = lineInfo.from + Math.min(Math.max(0, (col ?? 1) - 1), lineInfo.length)
      if (readOnly) {
        // 只读预览只滚动到目标行，不改选区也不抢焦点。
        view.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
      } else {
        view.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, { y: 'center' })
        })
        view.focus()
      }
      onLineRevealedRef.current?.()
    })
    return () => cancelAnimationFrame(frame)
  }, [path, line, col])

  return <div ref={host} className="explorer-code-editor" />
}))
