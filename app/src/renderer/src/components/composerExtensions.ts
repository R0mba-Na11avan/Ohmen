// What the composer renders. Tiptap's defaults, narrowed: * and ~~ are the only
// inline triggers (never underscores), headings stop at ###, code is highlighted
// with the same highlight.js grammars as sent messages.
import { markInputRule, mergeAttributes, nodeInputRule, textblockTypeInputRule } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Bold } from '@tiptap/extension-bold'
import { Code } from '@tiptap/extension-code'
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight'
import { HardBreak } from '@tiptap/extension-hard-break'
import { HorizontalRule } from '@tiptap/extension-horizontal-rule'
import { Italic } from '@tiptap/extension-italic'
import { Placeholder } from '@tiptap/extension-placeholder'
import { Strike } from '@tiptap/extension-strike'
import { common, createLowlight } from 'lowlight'

// The last group is the text kept; it can't start or end with a space ("a * b * c").
const BOLD = /(?:^|\s)(\*\*(?!\s)([^*]*[^*\s])\*\*)$/
const ITALIC = /(?:^|\s)(\*(?!\s)([^*]*[^*\s])\*)$/
const STRIKE = /(?:^|\s)(~~(?!\s)([^~]*[^~\s])~~)$/
const FENCE = /^(?:```|~~~)([\w+#.-]*)[\s\n]$/

const lowlight = createLowlight(common)
// no language (or one without a grammar) stays plain, as in sent messages: no guessing
const highlighter = { ...lowlight, highlightAuto: () => ({ type: 'root' as const, children: [] }) }

const CodeBlock = CodeBlockLowlight.extend({
  // the language shows as a label (CSS reads data-language)
  renderHTML({ node, HTMLAttributes }) {
    const language: string | null = node.attrs.language
    return [
      'pre',
      mergeAttributes(HTMLAttributes, { 'data-language': language || 'text' }),
      ['code', { class: language ? `language-${language}` : null }, 0],
    ]
  },
  addInputRules() {
    return [textblockTypeInputRule({ find: FENCE, type: this.type, getAttributes: (m) => ({ language: m[1] || null }) })]
  },
})

export function composerExtensions(placeholder: () => string) {
  return [
    StarterKit.configure({
      bold: false,
      italic: false,
      strike: false,
      code: false,
      codeBlock: false,
      hardBreak: false,
      horizontalRule: false,
      underline: false,
      trailingNode: false,
      heading: { levels: [1, 2, 3] },
      link: {
        openOnClick: false,
        linkOnPaste: false,
        // only real URLs: main.py and board.sh are files, not web addresses
        shouldAutoLink: (url) => /^(https?:\/\/|www\.)/i.test(url),
      },
    }),
    Bold.extend({
      addInputRules() {
        return [markInputRule({ find: BOLD, type: this.type })]
      },
    }),
    Italic.extend({
      addInputRules() {
        return [markInputRule({ find: ITALIC, type: this.type })]
      },
    }),
    Strike.extend({
      addInputRules() {
        return [markInputRule({ find: STRIKE, type: this.type })]
      },
    }),
    Code.extend({ excludes: '' }), // **bold with `code`** stays one run
    HardBreak.extend({
      // lets input rules match across a line break
      extendNodeSchema(extension) {
        return extension.name === 'hardBreak' ? { leafText: () => '\n' } : {}
      },
    }),
    HorizontalRule.extend({
      addInputRules() {
        return [nodeInputRule({ find: /^---$/, type: this.type })]
      },
    }),
    CodeBlock.configure({ lowlight: highlighter }),
    Placeholder.configure({ placeholder }),
  ]
}
