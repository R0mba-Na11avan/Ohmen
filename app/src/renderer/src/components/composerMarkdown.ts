// Markdown <-> the composer's document (ProseMirror JSON). Hand-written rather
// than a markdown library, for two rules a library fights: what isn't rendered
// stays exactly as typed (no escapes added or removed), and underscores never
// mean emphasis (net names like VCC_3V3_EN_ are everyday text here).

export interface Mark {
  type: string
  attrs?: Record<string, unknown>
}
export interface Node {
  type: string
  attrs?: Record<string, unknown>
  content?: Node[]
  text?: string
  marks?: Mark[]
}

// ---------------------------------------------------------------- parse

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`]*)$/
const HEADING = /^ {0,3}(#{1,3})[ \t]+(.*)$/
const RULE = /^ {0,3}(?:-[ \t]*){3,}$|^ {0,3}(?:\*[ \t]*){3,}$/
const QUOTE = /^ {0,3}> ?/
const ITEM = /^( *)([-+*]|\d{1,9}[.)])(?: {1,4}|\t|$)(.*)$/

// Display math is kept whole, so a "- x" or "# y" line inside it stays literal.
const MATH_OPEN: [RegExp, string][] = [
  [/^\s*\$\$/, '$$'],
  [/^\s*\\\[/, '\\]'],
]

const indentOf = (line: string) => line.length - line.trimStart().length

const startsBlock = (line: string) =>
  FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line)

// A list only interrupts a paragraph the way CommonMark lets it: not on an empty
// marker, and an ordered one only from 1 ("born in\n1984. A good year").
function interrupts(line: string): boolean {
  const item = ITEM.exec(line)
  if (item) return item[3].trim() !== '' && (!/\d/.test(item[2]) || parseInt(item[2], 10) === 1)
  return startsBlock(line)
}

export function parseMarkdown(md: string): Node {
  const content = parseBlocks(md.replace(/\r\n?/g, '\n').split('\n'))
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
}

function paragraph(lines: string[]): Node {
  const content = parseInline(lines.join('\n'))
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' }
}

function parseBlocks(lines: string[]): Node[] {
  const out: Node[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    const fence = FENCE.exec(line)
    if (fence) {
      const [, pad, ticks, info] = fence
      const close = new RegExp(`^ {0,3}${ticks[0]}{${ticks.length},}[ \\t]*$`)
      const body: string[] = []
      for (i++; i < lines.length && !close.test(lines[i]); i++) {
        body.push(lines[i].slice(Math.min(pad.length, indentOf(lines[i]))))
      }
      i++
      const text = body.join('\n')
      out.push({
        type: 'codeBlock',
        attrs: { language: info.trim().split(/\s+/)[0] || null },
        ...(text ? { content: [{ type: 'text', text }] } : {}),
      })
      continue
    }

    const math = MATH_OPEN.find(([open]) => open.test(line))
    if (math) {
      const [open, close] = math
      let end = line.replace(open, '').includes(close) ? i : -1
      for (let k = i + 1; end < 0 && k < lines.length; k++) if (lines[k].includes(close)) end = k
      if (end >= 0) {
        out.push(paragraph(lines.slice(i, end + 1)))
        i = end + 1
        continue
      }
    }

    const heading = HEADING.exec(line)
    if (heading) {
      const content = parseInline(heading[2].trim())
      out.push({ type: 'heading', attrs: { level: heading[1].length }, ...(content.length ? { content } : {}) })
      i++
      continue
    }

    if (RULE.test(line)) {
      out.push({ type: 'horizontalRule' })
      i++
      continue
    }

    if (QUOTE.test(line)) {
      const inner: string[] = []
      for (; i < lines.length && QUOTE.test(lines[i]); i++) inner.push(lines[i].replace(QUOTE, ''))
      const content = parseBlocks(inner)
      out.push({ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] })
      continue
    }

    if (ITEM.test(line)) {
      i = parseList(lines, i, out)
      continue
    }

    const para = [line]
    for (i++; i < lines.length && lines[i].trim() && !interrupts(lines[i]); i++) para.push(lines[i])
    out.push(paragraph(para))
  }
  return out
}

function parseList(lines: string[], start: number, out: Node[]): number {
  const first = ITEM.exec(lines[start])!
  const ordered = /\d/.test(first[2])
  const base = first[1].length
  const items: Node[] = []
  let i = start
  while (i < lines.length) {
    const m = ITEM.exec(lines[i])
    if (!m || RULE.test(lines[i]) || /\d/.test(m[2]) !== ordered || m[1].length < base || m[1].length > base + 1) break
    const width = m[0].length - m[3].length || m[2].length + 1
    const body = [m[3]]
    for (i++; i < lines.length; i++) {
      const next = lines[i]
      if (!next.trim()) {
        // a blank line stays in the item only if indented text follows it
        const after = lines.slice(i + 1).find((l) => l.trim())
        if (after === undefined || indentOf(after) < base + 2) break
        body.push('')
      } else if (indentOf(next) >= base + 2) {
        body.push(next.slice(Math.min(width, indentOf(next))))
      } else if (!startsBlock(next) && body[body.length - 1]?.trim()) {
        body.push(next) // lazy continuation
      } else break
    }
    const content = parseBlocks(body)
    // a list item must open with a paragraph
    if (content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph' })
    items.push({ type: 'listItem', content })
    // blank lines between items don't end the list
    let k = i
    while (k < lines.length && !lines[k].trim()) k++
    const next = k < lines.length ? ITEM.exec(lines[k]) : null
    if (next && /\d/.test(next[2]) === ordered && next[1].length >= base && next[1].length <= base + 1) i = k
  }
  out.push(
    ordered
      ? { type: 'orderedList', attrs: { start: parseInt(first[2], 10) }, content: items }
      : { type: 'bulletList', content: items },
  )
  return i
}

// ---------------------------------------------------------------- inline

// A piece of a paragraph: literal text, a code span, a line break, or a run of
// * / ~ that may turn out to open or close emphasis.
interface Piece {
  text: string
  code?: boolean
  link?: string
  br?: boolean
  delim?: { char: string; open: boolean; close: boolean }
  marks: string[]
}

const PUNCT = /[\p{P}\p{S}]/u
const SPACE = /\s/

function tokenize(src: string): Piece[] {
  const out: Piece[] = []
  let text = ''
  const flush = () => {
    if (text) out.push({ text, marks: [] })
    text = ''
  }
  let i = 0
  while (i < src.length) {
    const rest = src.slice(i)
    let m: RegExpExecArray | null
    if (src[i] === '\n') {
      flush()
      out.push({ text: '', br: true, marks: [] })
      i++
    } else if ((m = /^(?:\$\$[\s\S]*?\$\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/.exec(rest))) {
      // math: opaque, but its line breaks still are line breaks
      m[0].split('\n').forEach((part, k) => {
        if (k) {
          flush()
          out.push({ text: '', br: true, marks: [] })
        }
        text += part
      })
      i += m[0].length
    } else if (src[i] === '\\' && i + 1 < src.length && PUNCT.test(src[i + 1])) {
      text += src.slice(i, i + 2) // an escape stays as typed, and escapes
      i += 2
    } else if ((m = /^(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/.exec(rest))) {
      flush()
      let code = m[2]
      if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1)
      out.push({ text: code, code: true, marks: [] })
      i += m[0].length
    } else if (src[i] === '`') {
      m = /^`+/.exec(rest)!
      text += m[0]
      i += m[0].length
    } else if ((m = /^https?:\/\/[^\s<>`]+/i.exec(rest))) {
      flush()
      const url = m[0].replace(/[.,;:!?'"*~)\]]+$/, (tail) =>
        // keep a closing paren that pairs with one inside the URL
        tail.startsWith(')') && m![0].includes('(') ? ')' : '',
      )
      out.push({ text: url, link: url, marks: [] })
      i += url.length
    } else if (src[i] === '*' || src[i] === '~') {
      flush()
      const run = /^(?:\*+|~+)/.exec(rest)![0]
      const before = i ? src[i - 1] : ' '
      const after = src[i + run.length] ?? ' '
      const left = !SPACE.test(after) && (!PUNCT.test(after) || SPACE.test(before) || PUNCT.test(before))
      const right = !SPACE.test(before) && (!PUNCT.test(before) || SPACE.test(after) || PUNCT.test(after))
      // Emphasis never starts or ends inside a word: 2*3*4 stays arithmetic.
      const word = /[\p{L}\p{N}]/u
      const inWord = word.test(before) && word.test(after)
      out.push({ text: run, delim: { char: run[0], open: left && !inWord, close: right && !inWord }, marks: [] })
      i += run.length
    } else {
      text += src[i]
      i++
    }
  }
  flush()
  return out
}

function parseInline(src: string): Node[] {
  const pieces = tokenize(src)
  // Match each closing run with the nearest opener of its kind, innermost first.
  const openers: number[] = []
  pieces.forEach((p, i) => {
    const d = p.delim
    if (!d) return
    if (d.char === '~' && p.text.length !== 2) return
    while (d.close && p.text.length) {
      let at = openers.length - 1
      while (at >= 0 && pieces[openers[at]].delim!.char !== d.char) at--
      if (at < 0) break
      const o = openers[at]
      const opener = pieces[o]
      if (!opener.text.length) {
        openers.splice(at, 1)
        continue
      }
      const use = d.char === '~' || (opener.text.length >= 2 && p.text.length >= 2) ? 2 : 1
      const mark = d.char === '~' ? 'strike' : use === 2 ? 'bold' : 'italic'
      for (let k = o + 1; k < i; k++) pieces[k].marks.push(mark)
      opener.text = opener.text.slice(use)
      p.text = p.text.slice(use)
      openers.length = opener.text.length ? at + 1 : at
    }
    if (d.open && p.text.length) openers.push(i)
  })

  const out: Node[] = []
  for (const p of pieces) {
    if (p.br) {
      out.push({ type: 'hardBreak' })
      continue
    }
    if (!p.text) continue
    const marks: Mark[] = [...new Set(p.marks)].map((type) => ({ type }))
    if (p.code) marks.push({ type: 'code' })
    if (p.link) marks.push({ type: 'link', attrs: { href: p.link } })
    const last = out[out.length - 1]
    const key = JSON.stringify(marks)
    if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === key) last.text += p.text
    else out.push({ type: 'text', text: p.text, ...(marks.length ? { marks } : {}) })
  }
  return out
}

// ---------------------------------------------------------------- serialize

const DELIM: Record<string, string> = { bold: '**', italic: '*', strike: '~~' }

function codeSpan(text: string): string {
  const runs = new Set((text.match(/`+/g) ?? []).map((r) => r.length))
  let n = 1
  while (runs.has(n)) n++
  const tick = '`'.repeat(n)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${tick}${pad}${text}${pad}${tick}`
}

// Text goes out exactly as it reads. Marks become delimiters; whitespace at a
// marked run's edge is moved outside them, where markdown can read them.
function serializeInline(nodes: Node[] = []): string {
  // neighbouring pieces of one code span are joined before it is fenced
  const runs: { text: string; marks: string[]; code: boolean }[] = []
  for (const n of nodes) {
    const marks = (n.marks ?? []).map((m) => m.type).filter((t) => t in DELIM)
    const code = !!n.marks?.some((m) => m.type === 'code')
    const text = n.type === 'hardBreak' ? '\n' : (n.text ?? '')
    const last = runs[runs.length - 1]
    if (code && last?.code && last.marks.join() === marks.join()) last.text += text
    else runs.push({ text, marks, code })
  }

  let out = ''
  const open: string[] = []
  let space = '' // whitespace held back until we know which marks continue
  const closeFrom = (depth: number) => {
    while (open.length > depth) out += DELIM[open.pop()!]
  }
  for (const run of runs) {
    const raw = run.code ? codeSpan(run.text) : run.text
    const [, lead, body, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw)!
    if (!body) {
      space += lead + tail
      continue
    }
    let keep = 0
    while (keep < open.length && run.marks.includes(open[keep])) keep++
    closeFrom(keep)
    out += space + lead
    space = tail
    // the mark that runs furthest goes outermost
    const from = runs.indexOf(run)
    const reach = (mark: string) => {
      let n = from
      while (n < runs.length && runs[n].marks.includes(mark)) n++
      return n
    }
    for (const mark of run.marks.filter((m) => !open.includes(m)).sort((a, b) => reach(b) - reach(a))) {
      out += DELIM[mark]
      open.push(mark)
    }
    out += body
  }
  closeFrom(0)
  return out + space
}

const indent = (text: string, pad: string) =>
  text
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n')

function serializeBlock(node: Node): string {
  const kids = node.content ?? []
  switch (node.type) {
    case 'paragraph':
      return serializeInline(kids)
    case 'heading':
      return `${'#'.repeat(Number(node.attrs?.level ?? 1))} ${serializeInline(kids).replace(/\n/g, ' ')}`
    case 'horizontalRule':
      return '---'
    case 'codeBlock': {
      const text = kids.map((n) => n.text ?? '').join('')
      // a fence longer than any inside the block
      const longest = Math.max(2, ...(text.match(/^ {0,3}`{3,}/gm) ?? []).map((s) => s.trim().length))
      const fence = '`'.repeat(longest + 1)
      return `${fence}${node.attrs?.language ?? ''}\n${text}\n${fence}`
    }
    case 'blockquote':
      return serializeBlocks(kids)
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n')
    case 'bulletList':
    case 'orderedList': {
      const first = Number(node.attrs?.start ?? 1)
      return kids
        .map((item, k) => {
          const marker = node.type === 'orderedList' ? `${first + k}. ` : '- '
          let body = ''
          for (const child of item.content ?? []) {
            const s = serializeBlock(child)
            if (!s) continue
            // a nested list follows its item's text directly; other blocks need a gap
            body += body ? (/List$/.test(child.type) ? '\n' : '\n\n') + s : s
          }
          if (!body) return marker.trimEnd()
          return marker + indent(body, ' '.repeat(marker.length)).slice(marker.length)
        })
        .join('\n')
    }
    default:
      return serializeBlocks(kids)
  }
}

const serializeBlocks = (nodes: Node[]) => nodes.map(serializeBlock).filter(Boolean).join('\n\n')

export function serializeMarkdown(doc: Node): string {
  return serializeBlocks(doc.content ?? []).trimEnd()
}
