// Where everything in the board diagram goes. The BoardGraph (computed by the
// sidecar from the netlist) says what exists and what connects; this sizes each
// block card, hands the boxes to ELK and gets back positions and wire routes.
//
// Two ELK runs, placed side by side: the power zone top-down (its rail tree is
// wired, leaving from ports fixed under each source part's tab) and the signal
// zone left-to-right. Every wire gets its own port on the card's proper side, so
// no wire ends on a corner, and the flags above a card are an ELK margin, not
// part of the node, so wires stop at the card's edge.
import ELK, { type ElkExtendedEdge, type ElkNode, type ElkPort } from 'elkjs/lib/elk.bundled.js'
import type { BoardGraph, GraphBlock, GraphLink, GraphPart, GraphRail } from '../../types/boardGraph'

export const M = {
  W: 228, // card width
  PAD: 12,
  HEAD: 42, // header: kind label + title
  CHIP_H: 22,
  GAP: 6,
  FLAG_ZONE: 34, // room above a card for its power flags
  FOOT: 18, // "+ N passives" line
}
export const FONT = {
  chip: '500 10.5px "IBM Plex Mono"',
  tab: '600 10px "IBM Plex Mono"',
  tag: '500 10px "IBM Plex Mono"',
}

let ctx: CanvasRenderingContext2D | null = null
export function measure(text: string, font: string): number {
  ctx ??= document.createElement('canvas').getContext('2d')
  if (!ctx) return text.length * 7
  ctx.font = font
  return ctx.measureText(text).width
}

// Part values come straight from the schematic ("LM7805_TO220", "Conn_Coaxial_CH1").
export function shortLabel(label: string, max = 18): string {
  const s = label.replace(/_/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
export const railLabel = (name: string) => name.replace(/^-/, '−')

export interface Tab {
  rail: GraphRail
  x: number // relative to the chip's left edge
  w: number
}
export interface Chip {
  part: GraphPart
  x: number // relative to the card
  y: number
  w: number
  base: number // the chip's own width, before its tabs
  tabs: Tab[]
}
export interface Flag {
  rail: GraphRail
  x: number // relative to the card
  w: number
}
export interface Box {
  block: GraphBlock
  x: number // the card's top-left, absolute
  y: number
  w: number
  h: number
  chips: Chip[]
  flags: Flag[]
  passives: number
}
export interface Edge {
  id: string
  kind: 'link' | 'tree'
  link?: GraphLink
  rail?: GraphRail
  source: string // block ids
  target: string
  points: { x: number; y: number }[]
  label?: { x: number; y: number; w: number; h: number; text: string }
}
export interface Zone {
  x: number
  y: number
  w: number
  h: number
  label: string
  zone: 'power' | 'signal'
}
export interface Layout {
  width: number
  height: number
  boxes: Map<string, Box>
  edges: Edge[]
  zones: Zone[]
  // rail name -> the bottom-centre of its source tab, absolute
  tabs: Map<string, { x: number; y: number }>
}

// ---------- card sizing ----------

function sizeCard(block: GraphBlock, g: BoardGraph): Omit<Box, 'x' | 'y'> {
  const rails = g.rails ?? []
  const parts = block.parts ?? []
  const keyParts = parts.filter((p) => p.key)
  const inner = M.W - 2 * M.PAD
  const chips: Chip[] = []
  let x = 0
  let row = 0
  for (const part of keyParts) {
    const tabs: Tab[] = []
    const base = measure(`${part.id} ${shortLabel(part.label)}`, FONT.chip) + 16 + ((part.shared_with ?? []).length ? 14 : 0)
    let tx = base - 1
    for (const rail of rails.filter((r) => r.source_part === part.id && r.source_block === block.id)) {
      const w = measure(railLabel(rail.name), FONT.tab) + 18
      tabs.push({ rail, x: tx, w })
      tx += w + 1
    }
    const w = tx + 1
    if (x && x + w > inner) {
      x = 0
      row++
    }
    chips.push({ part, x: M.PAD + x, y: M.HEAD + 4 + row * (M.CHIP_H + M.GAP), w, base, tabs })
    x += w + M.GAP
  }
  const rows = chips.length ? row + 1 : 0
  const passives = parts.length - keyParts.length
  const flags: Flag[] = []
  let fx = 18
  for (const rail of rails.filter((r) => (r.loads ?? []).includes(block.id))) {
    const w = Math.max(measure(railLabel(rail.name), FONT.tab), 16)
    flags.push({ rail, x: fx, w })
    fx += w + 12
  }
  const h = M.HEAD + 4 + rows * (M.CHIP_H + M.GAP) + (passives ? M.FOOT : 0) + 8
  return { block, w: M.W, h, chips, flags, passives }
}

// ---------- ELK ----------

const BASE: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '76',
  'elk.spacing.nodeNode': '30',
  'elk.layered.spacing.edgeNodeBetweenLayers': '20',
  'elk.spacing.edgeEdge': '12',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '12',
  'elk.spacing.portPort': '14',
  'elk.edgeLabels.placement': 'CENTER',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
  'elk.layered.nodePlacement.favorStraightEdges': 'true',
  // stable input order -> stable picture across rebuilds
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.padding': '[top=48,left=22,bottom=22,right=22]',
}

interface Spec {
  id: string
  from: string
  to: string
  fromPort?: string // a source tab's fixed port
  label?: string
  kind: Edge['kind']
  link?: GraphLink
  rail?: GraphRail
}

const elk = new ELK()

interface Ran {
  w: number
  h: number
  pos: Map<string, { x: number; y: number }>
  edges: Edge[]
}

async function run(cards: Omit<Box, 'x' | 'y'>[], specs: Spec[], dir: 'RIGHT' | 'DOWN'): Promise<Ran> {
  if (!cards.length) return { w: 0, h: 0, pos: new Map(), edges: [] }
  const OUT = dir === 'RIGHT' ? 'EAST' : 'SOUTH'
  const IN = dir === 'RIGHT' ? 'WEST' : 'NORTH'
  const ports = new Map<string, { id: string; side: string }[]>(cards.map((c) => [c.block.id, []]))
  const edges: ElkExtendedEdge[] = specs.map((s) => {
    const src = s.fromPort ?? `${s.id}:s`
    const tgt = `${s.id}:t`
    if (!s.fromPort) ports.get(s.from)?.push({ id: src, side: OUT })
    ports.get(s.to)?.push({ id: tgt, side: IN })
    return {
      id: s.id,
      sources: [src],
      targets: [tgt],
      labels: s.label ? [{ text: s.label, width: measure(s.label, FONT.tag) + 12, height: 16 }] : [],
    }
  })
  const children: ElkNode[] = cards.map((c) => {
    const tabs = c.chips.flatMap((ch) => ch.tabs.map((t) => ({ t, ch })))
    const fixed = dir === 'DOWN' && tabs.length > 0
    const own = ports.get(c.block.id) ?? []
    let elkPorts: ElkPort[]
    if (fixed) {
      // tree wires leave straight down from under each tab; inputs spread along the top
      const ins = own.filter((p) => p.side === IN)
      elkPorts = [
        ...tabs.map(({ t, ch }) => ({
          id: `${c.block.id}::${t.rail.name}`,
          x: ch.x + t.x + (t.w - 8) / 2,
          y: c.h,
          width: 1,
          height: 1,
          layoutOptions: { 'elk.port.side': 'SOUTH' },
        })),
        ...ins.map((p, i) => ({
          id: p.id,
          x: (c.w * (i + 1)) / (ins.length + 1),
          y: 0,
          width: 1,
          height: 1,
          layoutOptions: { 'elk.port.side': 'NORTH' },
        })),
      ]
    } else {
      elkPorts = own.map((p) => ({ id: p.id, width: 1, height: 1, layoutOptions: { 'elk.port.side': p.side } }))
    }
    return {
      id: c.block.id,
      width: c.w,
      height: c.h,
      ports: elkPorts,
      layoutOptions: {
        'elk.portConstraints': fixed ? 'FIXED_POS' : 'FIXED_SIDE',
        'elk.portAlignment.default': 'CENTER',
        'elk.margins': `[top=${c.flags.length ? M.FLAG_ZONE : 0},left=0,bottom=0,right=0]`,
      },
    }
  })
  const out = await elk.layout({ id: 'root', layoutOptions: { ...BASE, 'elk.direction': dir }, children, edges })
  const pos = new Map((out.children ?? []).map((n) => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]))
  const byId = new Map(specs.map((s) => [s.id, s]))
  const laid: Edge[] = []
  for (const e of (out.edges ?? []) as ElkExtendedEdge[]) {
    const s = byId.get(e.id)
    const sec = e.sections?.[0]
    if (!s || !sec) continue
    const lb = e.labels?.[0]
    laid.push({
      id: s.id,
      kind: s.kind,
      link: s.link,
      rail: s.rail,
      source: s.from,
      target: s.to,
      points: [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint].map((p) => ({ x: p.x, y: p.y })),
      label: lb && s.label ? { x: lb.x ?? 0, y: lb.y ?? 0, w: lb.width ?? 0, h: lb.height ?? 0, text: s.label } : undefined,
    })
  }
  return { w: out.width ?? 0, h: out.height ?? 0, pos, edges: laid }
}

export async function layoutGraph(g: BoardGraph): Promise<Layout> {
  const cards = (g.blocks ?? []).map((b) => sizeCard(b, g))
  const power = cards.filter((c) => c.block.zone === 'power')
  const signal = cards.filter((c) => c.block.zone !== 'power')
  const signalIds = new Set(signal.map((c) => c.block.id))
  const powerIds = new Set(power.map((c) => c.block.id))

  const links: Spec[] = (g.links ?? [])
    .filter((l) => signalIds.has(l.source) && signalIds.has(l.target))
    .map((l) => ({ id: `L:${l.id}`, from: l.source, to: l.target, label: l.label, kind: 'link', link: l }))
  const tree: Spec[] = []
  for (const r of g.rails ?? []) {
    if (!r.source_block || !powerIds.has(r.source_block)) continue
    for (const to of r.wired ?? []) {
      if (!powerIds.has(to)) continue
      tree.push({
        id: `T:${r.name}:${to}`,
        from: r.source_block,
        to,
        fromPort: `${r.source_block}::${r.name}`,
        label: railLabel(r.name),
        kind: 'tree',
        rail: r,
      })
    }
  }

  const [P, S] = await Promise.all([run(power, tree, 'DOWN'), run(signal, links, 'RIGHT')])
  const GAP = P.w && S.w ? 56 : 0
  const H = Math.max(P.h, S.h)
  const shifts: [Ran, number, number][] = [
    [P, 0, (H - P.h) / 2],
    [S, P.w + GAP, (H - S.h) / 2],
  ]

  const boxes = new Map<string, Box>()
  const edges: Edge[] = []
  const tabs = new Map<string, { x: number; y: number }>()
  for (const [R, dx, dy] of shifts) {
    for (const c of cards) {
      const p = R.pos.get(c.block.id)
      if (!p) continue
      const box: Box = { ...c, x: p.x + dx, y: p.y + dy }
      boxes.set(c.block.id, box)
      for (const ch of c.chips) {
        for (const t of ch.tabs) {
          tabs.set(t.rail.name, { x: box.x + ch.x + t.x + (t.w - 8) / 2, y: box.y + ch.y + M.CHIP_H })
        }
      }
    }
    for (const e of R.edges) {
      edges.push({
        ...e,
        points: e.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        label: e.label ? { ...e.label, x: e.label.x + dx, y: e.label.y + dy } : undefined,
      })
    }
  }
  const zones: Zone[] =
    P.w && S.w
      ? [
          { x: 0, y: 0, w: P.w, h: H, label: 'Power', zone: 'power' },
          { x: P.w + GAP, y: 0, w: S.w, h: H, label: 'Signal', zone: 'signal' },
        ]
      : []
  return { width: P.w + GAP + S.w, height: H, boxes, edges, zones, tabs }
}
