// The board diagram as SVG: block cards with their key parts as chips, signal
// links between blocks, power rails as coloured tabs on the parts that make them
// and ⊤ flags on the blocks they feed. The power zone's rail tree is wired.
//
// Interactive (the Diagram tab): click a block to focus it and its neighbours,
// hover a rail to light its source and loads, hover a part or wire for details.
// Not interactive (the chat card): a still picture scaled to its box.
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BoardGraph, GraphBlock, GraphRail } from '../../types/boardGraph'
import { color, type } from '../../theme'
import { layoutGraph, M, railLabel, shortLabel, type Edge, type Layout } from './layout'

// ---------- vocabulary ----------

export const KINDS: [string, string, string][] = [
  ['power', '242, 96, 76', 'Power'],
  ['compute', '98, 142, 230', 'Compute'],
  ['analog', '214, 138, 76', 'Analog'],
  ['comms', '56, 178, 172', 'Comms'],
  ['ui', '224, 145, 47', 'User interface'],
  ['io', '159, 176, 168', 'I/O & other'],
]
const NEUTRAL = '159, 176, 168'
// The understanding names each block's kind; older or proposed blocks may not.
const GUESS: [RegExp, string][] = [
  [/power|buck|boost|ldo|regulat|supply|rail|batter|charg/i, 'power'],
  [/mcu|esp|micro|processor|controller|logic|fpga|cpu/i, 'compute'],
  [/can\b|usb|uart|i2c|spi|ethernet|rs-?485|transceiver|comm|radio|wireless/i, 'comms'],
  [/led|button|switch|user|\bui\b|indicator|display|buzzer|knob|encoder/i, 'ui'],
  [/amp|filter|dac|adc|analog|signal|bias|offset|ch\d/i, 'analog'],
]
export function kindOf(b: GraphBlock): string {
  if (b.kind) return b.kind
  const text = `${b.id} ${b.name}`
  return GUESS.find(([re]) => re.test(text))?.[1] ?? 'other'
}
export const tintOf = (kind: string) => KINDS.find(([k]) => k === kind)?.[1] ?? NEUTRAL
export const kindLabel = (kind: string) => KINDS.find(([k]) => k === kind)?.[2] ?? 'Other'

// Rails by voltage, like a bench supply's leads: low logic cool, high warm,
// negative violet.
export function railColor(r: Pick<GraphRail, 'voltage'>): string {
  const v = r.voltage
  if (v === null || v === undefined) return '#9FB0A8'
  if (v < 0) return '#B08CF5'
  if (v <= 2) return '#4FC3D9'
  if (v <= 4) return '#46C88A'
  if (v <= 6) return '#E9B949'
  if (v <= 15) return '#F2604C'
  return '#F59E6B'
}
const linkColor = (e: Edge) => (e.link?.protocol ? '#38B2AC' : color.copper)
const shortNet = (n: string) => (n.startsWith('Net-(') ? n : (n.split('/').pop() ?? n))

function roundedPath(pts: { x: number; y: number }[], r = 7): string {
  let d = `M${pts[0].x},${pts[0].y}`
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]]
    const d1 = Math.min(r, Math.hypot(p.x - a.x, p.y - a.y) / 2)
    const d2 = Math.min(r, Math.hypot(b.x - p.x, b.y - p.y) / 2)
    const [ux, uy] = [Math.sign(p.x - a.x), Math.sign(p.y - a.y)]
    const [vx, vy] = [Math.sign(b.x - p.x), Math.sign(b.y - p.y)]
    d += ` L${p.x - ux * d1},${p.y - uy * d1} Q${p.x},${p.y} ${p.x + vx * d2},${p.y + vy * d2}`
  }
  const z = pts[pts.length - 1]
  return `${d} L${z.x},${z.y}`
}
const markerId = (c: string) => `bd-m${c.replace(/[^0-9a-z]/gi, '')}`

// Widths are measured with the real fonts; wait for them so cards fit their text.
let fontsReady: Promise<unknown> | null = null
const whenFonts = () =>
  (fontsReady ??= Promise.all([
    document.fonts?.load('500 10.5px "IBM Plex Mono"'),
    document.fonts?.load('600 10px "IBM Plex Mono"'),
    document.fonts?.load('600 12.5px "IBM Plex Sans"'),
  ]).catch(() => undefined))

export function useBoardLayout(graph: BoardGraph | null | undefined): Layout | null {
  const [layout, setLayout] = useState<Layout | null>(null)
  useEffect(() => {
    if (!graph) {
      setLayout(null)
      return
    }
    let alive = true
    whenFonts()
      .then(() => layoutGraph(graph))
      .then((l) => alive && setLayout(l))
      .catch(() => alive && setLayout(null))
    return () => {
      alive = false
    }
  }, [graph])
  return layout
}

// ---------- the drawing ----------

interface Tip {
  x: number
  y: number
  title: string
  lines: string[]
}

export function BoardDiagram({
  graph,
  layout,
  interactive = true,
  focused = null,
  onFocus,
  flow = false,
}: {
  graph: BoardGraph
  layout: Layout
  interactive?: boolean
  focused?: string | null
  onFocus?: (id: string | null) => void
  flow?: boolean
}) {
  const [rail, setRail] = useState<string | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const proposed = graph.mode === 'proposed'
  const blocks = useMemo(() => new Map((graph.blocks ?? []).map((b) => [b.id, b])), [graph])
  const rails = useMemo(() => new Map((graph.rails ?? []).map((r) => [r.name, r])), [graph])
  const title = (id: string) => blocks.get(id)?.name ?? id

  // What stays lit: a focused block and its neighbours, or a hovered rail's ends.
  const lit = useMemo(() => {
    if (focused) {
      const near = new Set([focused])
      for (const e of layout.edges) {
        if (e.source === focused) near.add(e.target)
        if (e.target === focused) near.add(e.source)
      }
      const mine = new Set(
        (graph.rails ?? [])
          .filter((r) => r.source_block === focused || (r.loads ?? []).includes(focused))
          .map((r) => r.name),
      )
      return { blocks: near, edge: (e: Edge) => e.source === focused || e.target === focused, rail: (n: string) => mine.has(n) }
    }
    if (rail) {
      const r = rails.get(rail)
      const ends = new Set([r?.source_block ?? '', ...(r?.loads ?? []), ...(r?.wired ?? [])])
      return { blocks: ends, edge: (e: Edge) => e.rail?.name === rail, rail: (n: string) => n === rail }
    }
    return null
  }, [focused, rail, layout, graph, rails])

  const on = interactive
  const show = (ev: React.MouseEvent, t: string, lines: string[]) =>
    on && setTip({ x: ev.clientX, y: ev.clientY, title: t, lines })
  const hide = () => on && setTip(null)
  const hoverRail = (name: string | null) => on && !focused && setRail(name)

  const markers = new Set<string>()
  for (const e of layout.edges) markers.add(e.kind === 'tree' && e.rail ? railColor(e.rail) : linkColor(e))
  const size = interactive
    ? { width: layout.width, height: layout.height }
    : { width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' }

  // Risers: from each wired rail's tab down through its card to the tree wire.
  const risers: { name: string; x: number; y1: number; y2: number; c: string }[] = []
  const seen = new Set<string>()
  for (const e of layout.edges) {
    if (e.kind !== 'tree' || !e.rail || seen.has(e.rail.name)) continue
    seen.add(e.rail.name)
    const t = layout.tabs.get(e.rail.name)
    if (t) risers.push({ name: e.rail.name, x: t.x, y1: t.y, y2: e.points[0].y, c: railColor(e.rail) })
  }

  return (
    <>
      <svg
        {...size}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        style={{ display: 'block', overflow: 'visible' }}
        className={`board-diagram${flow ? ' flow-on' : ''}${lit ? ' has-lit' : ''}`}
      >
        <defs>
          {[...markers].map((c) => (
            <marker
              key={c}
              id={markerId(c)}
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={c} />
            </marker>
          ))}
        </defs>

        {/* zones */}
        {layout.zones.map((z) => {
          const rgb = z.zone === 'power' ? '242, 96, 76' : '98, 142, 230'
          return (
            <g key={z.zone}>
              <rect
                x={z.x}
                y={z.y}
                width={z.w}
                height={z.h}
                rx={14}
                fill={`rgba(${rgb}, 0.03)`}
                stroke={`rgba(${rgb}, 0.26)`}
                strokeDasharray="4 5"
              />
              <text
                x={z.x + 16}
                y={z.y + 22}
                fill={`rgba(${rgb}, 0.8)`}
                style={{ font: `600 10px ${type.mono}`, letterSpacing: '0.14em' }}
              >
                {z.label.toUpperCase()}
              </text>
            </g>
          )
        })}

        {/* wires */}
        {layout.edges.map((e) => {
          const tree = e.kind === 'tree'
          const c = tree && e.rail ? railColor(e.rail) : linkColor(e)
          const d = roundedPath(e.points)
          const isLit = !lit || lit.edge(e)
          const both = !tree && e.link?.both_ways
          const info = tree
            ? [`${e.rail?.source_part ?? ''} in ${title(e.source)} feeds ${title(e.target)}`]
            : (e.link?.nets ?? []).map(shortNet)
          const head = tree ? railLabel(e.rail?.name ?? '') : `${title(e.source)} ${both ? '⇄' : '→'} ${title(e.target)}`
          return (
            <g
              key={e.id}
              className={`bd-wire${lit && !isLit ? ' bd-dim' : ''}${lit && isLit ? ' bd-hl' : ''}`}
              onMouseMove={(ev) => show(ev, head, info)}
              onMouseEnter={() => tree && e.rail && hoverRail(e.rail.name)}
              onMouseLeave={() => {
                hide()
                if (tree) hoverRail(null)
              }}
            >
              <path
                className={tree ? 'bd-w power-flow' : 'bd-w'}
                d={d}
                fill="none"
                stroke={c}
                strokeWidth={tree ? 2.4 : 1.8}
                strokeLinejoin="round"
                strokeDasharray={proposed && !tree ? '6 5' : undefined}
                markerEnd={`url(#${markerId(c)})`}
                markerStart={both ? `url(#${markerId(c)})` : undefined}
              />
              {on && <path d={d} fill="none" stroke="transparent" strokeWidth={12} />}
              {e.label && (
                <g>
                  <rect
                    x={e.label.x}
                    y={e.label.y}
                    width={e.label.w}
                    height={e.label.h}
                    rx={4}
                    fill={color.benchBase}
                    stroke={c}
                  />
                  <text
                    x={e.label.x + e.label.w / 2}
                    y={e.label.y + 11.5}
                    textAnchor="middle"
                    fill={c}
                    style={{ font: `500 10px ${type.mono}` }}
                  >
                    {e.label.text}
                  </text>
                </g>
              )}
            </g>
          )
        })}

        {/* blocks */}
        {[...layout.boxes.values()].map((b) => {
          const kind = kindOf(b.block)
          const rgb = tintOf(kind)
          const { x, y, w, h } = b
          const dim = lit && !lit.blocks.has(b.block.id)
          const isFocus = focused === b.block.id
          const ungrouped = b.block.id === 'ungrouped'
          return (
            <g
              key={b.block.id}
              className={`bd-block${dim ? ' bd-dim' : ''}`}
              style={{ cursor: on ? 'pointer' : undefined }}
              onClick={(ev) => {
                if (!on) return
                ev.stopPropagation()
                onFocus?.(isFocus ? null : b.block.id)
              }}
            >
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                rx={9}
                fill={color.benchRaised}
                stroke={`rgba(${rgb}, ${isFocus ? 0.95 : 0.55})`}
                strokeWidth={isFocus ? 2 : 1.2}
                strokeDasharray={ungrouped ? '5 4' : undefined}
              />
              <path
                d={`M${x},${y + 9} a9,9 0 0 1 9,-9 h${w - 18} a9,9 0 0 1 9,9 v${M.HEAD - 12} h${-w} z`}
                fill={`rgba(${rgb}, 0.13)`}
              />
              <rect x={x} y={y + 6} width={3} height={M.HEAD - 12} rx={1.5} fill={`rgb(${rgb})`} />
              <text
                x={x + M.PAD}
                y={y + 16}
                fill={`rgba(${rgb}, 0.95)`}
                style={{ font: `500 9.5px ${type.mono}`, letterSpacing: '0.08em', textTransform: 'uppercase' }}
              >
                {ungrouped ? 'Not placed yet' : kindLabel(kind)}
              </text>
              <text x={x + M.PAD} y={y + 32} fill={color.inkPrimary} style={{ font: `600 12.5px ${type.sans}` }}>
                {b.block.name}
              </text>

              {b.chips.map((ch) => {
                const cx = x + ch.x
                const cy = y + ch.y
                const shared = (ch.part.shared_with ?? []).map(title)
                const sibs = ch.part.siblings ?? []
                const lines = [
                  shortLabel(ch.part.label, 40),
                  ...(ch.part.purpose ? [ch.part.purpose] : []),
                  ...(shared.length ? [`also used by ${shared.join(', ')}`] : []),
                  ...(sibs.length ? [`other units: ${sibs.join(', ')}`] : []),
                ]
                return (
                  <g key={ch.part.id}>
                    <g
                      onMouseMove={(ev) => show(ev, ch.part.id, lines)}
                      onMouseLeave={hide}
                    >
                      <rect
                        x={cx}
                        y={cy}
                        width={ch.base}
                        height={M.CHIP_H}
                        rx={5}
                        fill="rgba(255,255,255,0.035)"
                        stroke={color.benchLineStrong}
                        strokeDasharray={proposed && !ch.part.ref ? '3 3' : undefined}
                      />
                      <text x={cx + 8} y={cy + 14.5} style={{ font: `500 10.5px ${type.mono}` }} fill={color.inkPrimary}>
                        {ch.part.id}{' '}
                        <tspan fill={color.inkSecondary} fontWeight={400}>
                          {shortLabel(ch.part.label)}
                        </tspan>
                        {shared.length > 0 && <tspan fill={color.copper}> ↔</tspan>}
                      </text>
                    </g>
                    {ch.tabs.map((t) => {
                      const c = railColor(t.rail)
                      const tx = cx + t.x
                      const isLitRail = !lit || lit.rail(t.rail.name)
                      return (
                        <g
                          key={t.rail.name}
                          className={lit && !isLitRail ? 'bd-dim' : undefined}
                          onMouseEnter={() => hoverRail(t.rail.name)}
                          onMouseLeave={() => {
                            hoverRail(null)
                            hide()
                          }}
                          onMouseMove={(ev) => show(ev, railLabel(t.rail.name), railLines(t.rail, title))}
                        >
                          <path
                            d={`M${tx},${cy} h${t.w - 8} l8,${M.CHIP_H / 2} l-8,${M.CHIP_H / 2} h${-(t.w - 8)} z`}
                            fill={proposed ? color.benchBase : c}
                            stroke={c}
                            strokeLinejoin="round"
                          />
                          <text
                            x={tx + (t.w - 8) / 2 + 1}
                            y={cy + 14.5}
                            textAnchor="middle"
                            fill={proposed ? c : color.benchBase}
                            style={{ font: `600 10px ${type.mono}` }}
                          >
                            {railLabel(t.rail.name)}
                          </text>
                        </g>
                      )
                    })}
                  </g>
                )
              })}
              {b.passives > 0 && (
                <text x={x + M.PAD} y={y + h - 10} fill={color.inkMuted} style={{ font: `400 10px ${type.mono}` }}>
                  + {b.passives} passive{b.passives > 1 ? 's' : ''}
                </text>
              )}

              {/* power flags: the schematic ⊤ for each rail this block draws from */}
              {b.flags.map((f) => {
                const c = railColor(f.rail)
                const fx = x + f.x + f.w / 2
                const isLitRail = !lit || lit.rail(f.rail.name)
                return (
                  <g
                    key={f.rail.name}
                    className={lit && !isLitRail ? 'bd-dim' : undefined}
                    onMouseEnter={() => hoverRail(f.rail.name)}
                    onMouseLeave={() => {
                      hoverRail(null)
                      hide()
                    }}
                    onMouseMove={(ev) => show(ev, railLabel(f.rail.name), railLines(f.rail, title))}
                  >
                    <path
                      d={`M${fx},${y} V${y - 12} M${fx - 8},${y - 12} h16`}
                      stroke={c}
                      strokeWidth={1.8}
                      strokeDasharray={proposed ? '3 2' : undefined}
                      fill="none"
                    />
                    <text x={fx} y={y - 17} textAnchor="middle" fill={c} style={{ font: `600 10px ${type.mono}` }}>
                      {railLabel(f.rail.name)}
                    </text>
                    {on && <rect x={fx - f.w / 2 - 4} y={y - 30} width={f.w + 8} height={30} fill="transparent" />}
                  </g>
                )
              })}
            </g>
          )
        })}

        {/* risers sit over their source card */}
        {risers.map((r) => (
          <line
            key={r.name}
            className={lit && !lit.rail(r.name) ? 'bd-dim' : undefined}
            x1={r.x}
            y1={r.y1}
            x2={r.x}
            y2={r.y2}
            stroke={r.c}
            strokeWidth={2.4}
            pointerEvents="none"
          />
        ))}
      </svg>
      {on && tip && createPortal(<TipBox tip={tip} />, document.body)}
    </>
  )
}

function railLines(r: GraphRail, title: (id: string) => string): string[] {
  const from =
    r.source_kind === 'input'
      ? `comes in on ${r.source_part ?? 'a connector'}`
      : r.source_kind === 'passed'
        ? `${r.source_part} passes it on from ${r.came_from ?? 'its input'}`
        : r.source_part
          ? `made by ${r.source_part}${r.source_block ? ` in ${title(r.source_block)}` : ''}`
          : 'no source found'
  const loads = r.loads ?? []
  return [from, loads.length ? `feeds ${loads.map(title).join(', ')}` : 'feeds nothing drawn']
}

function TipBox({ tip }: { tip: Tip }) {
  const left = Math.min(tip.x + 14, window.innerWidth - 320)
  return (
    <div
      style={{
        position: 'fixed',
        left,
        top: tip.y + 16,
        zIndex: 50,
        maxWidth: 300,
        pointerEvents: 'none',
        background: color.benchRaised,
        border: `1px solid ${color.benchLineStrong}`,
        borderRadius: 6,
        padding: '6px 9px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
        fontFamily: type.mono,
        fontSize: type.size.xs,
        lineHeight: '16px',
        color: color.inkSecondary,
      }}
    >
      <div style={{ color: color.inkPrimary, fontWeight: 600 }}>{tip.title}</div>
      {tip.lines.map((l, i) => (
        <div key={i}>{l}</div>
      ))}
    </div>
  )
}

// Fixed-height still for the chat card: the whole board scaled to fit.
export function DiagramThumb({ graph }: { graph: BoardGraph }) {
  const layout = useBoardLayout(graph)
  return (
    <div style={{ height: 150, overflow: 'hidden', pointerEvents: 'none' }}>
      {layout ? (
        <BoardDiagram graph={graph} layout={layout} interactive={false} />
      ) : (
        <div style={{ color: color.inkMuted, fontSize: type.size.xs }}>drawing…</div>
      )}
    </div>
  )
}
