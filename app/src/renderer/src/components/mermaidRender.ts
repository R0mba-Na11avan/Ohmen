import mermaid from 'mermaid'
import { color, type } from '../theme'

// Mermaid now only draws ```mermaid blocks in chat Markdown. Traces on the bench:
// dark surface, copper edges, mono labels.
mermaid.initialize({
  startOnLoad: false,
  theme: 'base',
  themeVariables: {
    darkMode: true,
    background: color.benchBase,
    primaryColor: color.benchRaised,
    primaryBorderColor: color.benchLineStrong,
    primaryTextColor: color.inkPrimary,
    secondaryColor: color.benchRaised,
    tertiaryColor: color.benchBase,
    lineColor: color.copper,
    textColor: color.inkPrimary,
    fontFamily: type.mono,
    fontSize: '13px',
  },
})

// Unique per render: two blocks can render in the same tick.
let renderSeq = 0
export const renderSvg = (code: string) => mermaid.render(`pcb-mermaid-${++renderSeq}`, code).then((r) => r.svg)
