// remark-math reads only $$: inline $$x$$ within a line, display on lines of their
// own. Single $ stays text (prices). Models also write \( \) and \[ \], which
// markdown would unescape to bare brackets, so those become $$ first. Code is left
// alone: fenced blocks line by line, inline spans by their backticks.
export function normalizeMath(text: string): string {
  if (!text.includes('\\(') && !text.includes('\\[')) return text
  const out: string[] = []
  let prose: string[] = []
  let fence: string | null = null
  const flush = () => {
    if (prose.length) out.push(mathInProse(prose.join('\n')))
    prose = []
  }
  for (const line of text.split('\n')) {
    const marker = line.match(/^ {0,3}(```|~~~)/)?.[1]
    if (fence) {
      out.push(line)
      if (marker === fence) fence = null
    } else if (marker) {
      flush()
      fence = marker
      out.push(line)
    } else prose.push(line)
  }
  flush()
  return out.join('\n')
}

const mathInProse = (text: string) =>
  text
    .split(/(`+[^`]*`+)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
            .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$$${m.trim()}$$`),
    )
    .join('')

// What the engineer typed follows the composer's rules: underscores never
// emphasize (net names like VCC_3V3_EN_), nor does a * between letters or
// digits (2*3*4). Escaped here for display only. Left alone: code, math in any
// of its forms (subscripts need their _), and links (a \ would land in the href).
const KEEP = new RegExp(
  [
    '`+[^`]*`+', // inline code
    '\\$\\$[\\s\\S]*?\\$\\$', // $$ math, inline or display
    '\\\\\\([\\s\\S]*?\\\\\\)', // \( math \)
    '\\\\\\[[\\s\\S]*?\\\\\\]', // \[ math \]
    '(?:https?://|www\\.)[^\\s<>]+', // bare links
    '[\\w.+-]+@[\\w-]+\\.[\\w.-]+', // emails
  ].join('|'),
)
const SPLIT = new RegExp(`(${KEEP.source})`)

const escapeProse = (prose: string) =>
  prose
    .split(SPLIT)
    .map((part, i) =>
      i % 2 ? part : part.replace(/(?<!\\)_/g, '\\_').replace(/(?<=[A-Za-z0-9])\*(?=[A-Za-z0-9])/g, '\\*'),
    )
    .join('')

export function literalTyped(text: string): string {
  if (!text.includes('_') && !text.includes('*')) return text
  const out: string[] = []
  let prose: string[] = []
  let fence: string | null = null
  const flush = () => {
    if (prose.length) out.push(escapeProse(prose.join('\n')))
    prose = []
  }
  for (const line of text.split('\n')) {
    const marker = line.match(/^ {0,3}(```|~~~)/)?.[1]
    if (fence) {
      if (marker === fence) fence = null
      out.push(line)
    } else if (marker) {
      flush()
      fence = marker
      out.push(line)
    } else prose.push(line)
  }
  flush()
  return out.join('\n')
}

