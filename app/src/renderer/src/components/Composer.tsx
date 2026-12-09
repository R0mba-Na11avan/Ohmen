import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { composerExtensions } from './composerExtensions'
import { parseMarkdown, serializeMarkdown, type Node as DocNode } from './composerMarkdown'

export interface ComposerHandle {
  focus(): void
  setMarkdown(md: string): void
  clear(): void
}

interface ComposerProps {
  value: string // markdown
  onChange: (md: string) => void
  onSubmit: (md: string) => void
  onStop: () => void
  busy: boolean
  placeholder: string
  ariaLabel: string
  onPasteFiles: (files: File[]) => void
  suggestionsOpen: boolean
  onSuggestionMove: (dir: 1 | -1) => void
  onSuggestionPick: () => void
}

const FENCE_LINE = /^```([\w+#.-]*)$/
// What starts a block when typed on a new line (after Shift+Enter), not only a new paragraph.
const BLOCK_START = /^(?:(?:#{1,3}|[-+*]|\d+\.|>|```[\w+#.-]*) |---)$/

// The current line of a paragraph: what follows its last line break before the caret.
function currentLine(view: EditorView) {
  const { $from } = view.state.selection
  let brk = -1 // offset of that break in the paragraph
  $from.parent.forEach((node, offset) => {
    if (node.type.name === 'hardBreak' && offset < $from.parentOffset) brk = offset
  })
  return { brk, text: $from.parent.textBetween(brk + 1, $from.parentOffset) }
}

// A line that is just ```lang, then Enter: open the code block instead of sending.
function openFence(view: EditorView): boolean {
  const { state } = view
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type.name !== 'paragraph' || $from.parentOffset !== $from.parent.content.size) return false
  const { brk, text } = currentLine(view)
  const fence = FENCE_LINE.exec(text)
  if (!fence) return false
  const block = state.schema.nodes.codeBlock.create({ language: fence[1] || null })
  const tr = state.tr
  let at = $from.before()
  if (brk < 0 && $from.node(-1).canReplaceWith($from.index(-1), $from.index(-1) + 1, block.type)) {
    tr.replaceWith(at, $from.after(), block)
  } else {
    // below the lines before it (or a list item's first line, which must stay a paragraph)
    tr.delete($from.start() + Math.max(brk, 0), $from.pos)
    at = tr.mapping.map($from.after())
    tr.insert(at, block)
  }
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView())
  return true
}

// Text exactly as given: newlines become line breaks, nothing is read as markdown.
function insertLiteral(view: EditorView, text: string) {
  const { schema, tr } = view.state
  if (view.state.selection.$from.parent.type.spec.code) {
    view.dispatch(tr.insertText(text).scrollIntoView())
    return
  }
  const nodes = text.split('\n').flatMap((line, i) => [
    ...(i ? [schema.nodes.hardBreak.create()] : []),
    ...(line ? [schema.text(line)] : []),
  ])
  const para = schema.nodes.paragraph.create(null, nodes)
  view.dispatch(tr.replaceSelection(new Slice(para.content, 0, 0)).scrollIntoView())
}

// Clipboard text is read as markdown; its HTML flavour is never used.
function insertMarkdown(view: EditorView, raw: string) {
  const text = raw.replace(/\r\n?/g, '\n')
  if (view.state.selection.$from.parent.type.spec.code || !text.trim()) {
    insertLiteral(view, text)
    return
  }
  const { content } = view.state.schema.nodeFromJSON(parseMarkdown(text))
  // open ends let the first and last paragraphs merge into the text around the caret
  const open = (node: typeof content.firstChild) => (node?.type.name === 'paragraph' ? 1 : 0)
  view.dispatch(
    view.state.tr.replaceSelection(new Slice(content, open(content.firstChild), open(content.lastChild))).scrollIntoView(),
  )
}

// Copied from a code editor (VS Code and its forks tag the clipboard): its language, '' when
// unknown, null when the text came from anywhere else. Code isn't markdown: "# x" is a comment.
const EDITOR_LANGS: Record<string, string> = { typescriptreact: 'tsx', javascriptreact: 'jsx', plaintext: '' }
function codeEditorLanguage(data: DataTransfer | null): string | null {
  const raw = data?.getData('vscode-editor-data')
  if (!raw) return null
  try {
    const mode = String(JSON.parse(raw).mode ?? '')
    return EDITOR_LANGS[mode] ?? mode
  } catch {
    return ''
  }
}

// Editor code: several lines become a code block in its language; one line stays literal text.
function insertCode(view: EditorView, raw: string, lang: string) {
  const text = raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  const { schema, selection } = view.state
  if (!text.includes('\n') || selection.$from.parent.type.spec.code) {
    insertLiteral(view, text)
    return
  }
  const block = schema.nodes.codeBlock.create({ language: lang || null }, schema.text(text))
  view.dispatch(view.state.tr.replaceSelectionWith(block).scrollIntoView())
}

// What a copy puts on the clipboard: the selection as markdown, so it pastes back as it was.
function copyText(slice: Slice, view: EditorView): string {
  const { $from, $to } = view.state.selection
  const nodes = (slice.content.toJSON() ?? []) as DocNode[]
  if ($from.sameParent($to) && $from.parent.isTextblock) {
    if ($from.parent.type.spec.code) return view.state.doc.textBetween($from.pos, $to.pos)
    const inline = view.state.doc.slice($from.pos, $to.pos).content.toJSON() ?? []
    return serializeMarkdown({ type: 'doc', content: [{ type: 'paragraph', content: inline }] })
  }
  return serializeMarkdown({ type: 'doc', content: nodes })
}

// Markdown of the document. A lone "/command " keeps its space: it closes the suggestions.
function read(view: EditorView): string {
  const { doc } = view.state
  const md = serializeMarkdown(doc.toJSON() as DocNode)
  return doc.childCount === 1 && /^\/\S*\s+$/.test(doc.textContent) ? `${md} ` : md
}

function onKeyDown(view: EditorView, event: KeyboardEvent, props: ComposerProps, editor: Editor): boolean {
  if (event.isComposing || event.keyCode === 229) return false
  const { key, shiftKey, altKey } = event
  const mod = event.ctrlKey || event.metaKey

  if (props.suggestionsOpen) {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      props.onSuggestionMove(key === 'ArrowDown' ? 1 : -1)
      return true
    }
    if (key === 'Tab' || (key === 'Enter' && !shiftKey)) {
      props.onSuggestionPick()
      return true
    }
  }
  if (key === 'Enter' && mod) {
    props.onSubmit(read(view))
    return true
  }
  if (key === 'Escape' && props.busy) {
    props.onStop()
    return true
  }
  // Backspace right after a conversion gives the typed characters back
  if (key === 'Backspace' && !mod && !altKey && !shiftKey) return editor.commands.undoInputRule()

  const { $from, empty } = view.state.selection
  let inList = false
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'listItem') inList = true

  if (key === 'Tab' && !mod && !altKey && inList) {
    if (shiftKey) editor.commands.liftListItem('listItem')
    else editor.commands.sinkListItem('listItem')
    return true // even when there's nowhere to go: focus stays in the list
  }
  if (key !== 'Enter' || altKey) return false

  const parent = $from.parent
  if (parent.type.spec.code) {
    // two empty lines at the end, then Enter once more: leave the block
    if (empty && $from.parentOffset === parent.content.size && parent.textContent.endsWith('\n\n')) {
      view.dispatch(view.state.tr.delete($from.pos - 2, $from.pos))
      editor.commands.exitCode()
    } else {
      view.dispatch(view.state.tr.insertText('\n').scrollIntoView())
    }
    return true
  }
  if (openFence(view)) return true
  if (!shiftKey) {
    props.onSubmit(read(view))
    return true
  }

  // Shift+Enter
  if (inList && $from.node(-1).type.name === 'listItem') {
    if (parent.content.size === 0) editor.commands.liftListItem('listItem')
    else editor.commands.splitListItem('listItem')
    return true
  }
  if (parent.type.name === 'heading') {
    editor.commands.splitBlock()
    return true
  }
  // on an empty line of a quote, leave the quote
  if (empty && $from.depth > 1 && $from.node(-1).type.name === 'blockquote') {
    if (parent.content.size === 0) {
      editor.commands.lift('blockquote')
      return true
    }
    if ($from.parentOffset === parent.content.size && $from.nodeBefore?.type.name === 'hardBreak') {
      view.dispatch(view.state.tr.delete($from.pos - 1, $from.pos))
      editor.commands.splitBlock()
      editor.commands.lift('blockquote')
      return true
    }
  }
  editor.commands.setHardBreak()
  return true
}

// The chat's message field: markdown rendered as you type, read back as markdown.
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const latest = useRef(props)
  latest.current = props
  const emitted = useRef(props.value) // the markdown the editor last showed or reported
  const editorRef = useRef<Editor | null>(null)
  const shift = useRef(false) // Ctrl+Shift+V pastes literal text

  // built once: a new object each render would reconfigure the editor on every streamed token
  const [options] = useState(() => ({
    extensions: composerExtensions(() => latest.current.placeholder),
    content: parseMarkdown(props.value),
    enablePasteRules: false, // pasting goes through insertMarkdown
    editorProps: {
      attributes: {
        class: 'composer-editor',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': props.ariaLabel,
      },
      handleDOMEvents: {
        keydown: (_: EditorView, e: KeyboardEvent) => {
          shift.current = e.shiftKey
          return false
        },
        keyup: (_: EditorView, e: KeyboardEvent) => {
          shift.current = e.shiftKey
          return false
        },
      },
      handleKeyDown: (view: EditorView, event: KeyboardEvent) =>
        !!editorRef.current && onKeyDown(view, event, latest.current, editorRef.current),
      handleTextInput: (view: EditorView, from: number, to: number, text: string) => {
        const { $from } = view.state.selection
        if (view.composing || from !== to || (text !== ' ' && text !== '-') || $from.parent.type.name !== 'paragraph') {
          return false
        }
        const line = currentLine(view)
        if (line.brk < 0 || !BLOCK_START.test(line.text + text)) return false
        // turn the line break into a new paragraph, so the usual input rules apply
        const brk = $from.start() + line.brk
        view.dispatch(view.state.tr.delete(brk, brk + 1).split(brk))
        const at = view.state.selection.from
        const insert = () => view.state.tr.insertText(text, at)
        if (!view.someProp('handleTextInput', (f) => f(view, at, at, text, insert))) view.dispatch(insert())
        return true
      },
      handlePaste: (view: EditorView, event: ClipboardEvent) => {
        const files = [...(event.clipboardData?.files ?? [])]
        const text = event.clipboardData?.getData('text/plain') ?? ''
        // Excel and Word put a picture of the selection beside its text: the text is what was meant
        if (files.length && !text.trim()) {
          latest.current.onPasteFiles(files)
          return true
        }
        const editorLang = codeEditorLanguage(event.clipboardData)
        if (shift.current) insertLiteral(view, text.replace(/\r\n?/g, '\n'))
        else if (editorLang !== null && text) insertCode(view, text, editorLang)
        else if (text) insertMarkdown(view, text)
        return true
      },
      handleDrop: (view: EditorView, event: DragEvent, _slice: Slice, moved: boolean) => {
        if (event.dataTransfer?.files.length) return true // the composer box takes files
        const text = event.dataTransfer?.getData('text/plain')
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
        if (moved || !text || !at) return false
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos))))
        insertMarkdown(view, text)
        return true
      },
      clipboardTextSerializer: copyText,
    },
    onUpdate: ({ editor }: { editor: { view: EditorView } }) => {
      const md = read(editor.view)
      emitted.current = md
      latest.current.onChange(md)
    },
  }))
  const editor = useEditor(options)
  editorRef.current = editor

  const [load] = useState(() => (md: string) => {
    emitted.current = md
    const e = editorRef.current
    if (!e) return
    // not an edit: no change report, and Ctrl+Z doesn't bring a sent message back
    e.chain()
      .setMeta('addToHistory', false)
      .setContent(parseMarkdown(md), { emitUpdate: false })
      .run()
    e.commands.setTextSelection(TextSelection.atEnd(e.state.doc).from)
  })

  // the parent set the text (sent, handed back, a command picked)
  useEffect(() => {
    if (props.value !== emitted.current) load(props.value)
  }, [props.value, load])

  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr) // redraw the placeholder
  }, [editor, props.placeholder])

  useImperativeHandle(
    ref,
    () => ({
      focus: () => void editorRef.current?.commands.focus(),
      setMarkdown: load,
      clear: () => load(''),
    }),
    [load],
  )

  return <EditorContent editor={editor} />
})
