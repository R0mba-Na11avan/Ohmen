import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { Maximize, Minus, PanelRightClose, PanelRightOpen, Plus, Zap } from 'lucide-react'
import { diagram, getDiagram, revertDiagram, type DiagramResponse } from '../api'
import type { BoardGraph, GraphBlock } from '../types/boardGraph'
import { color, radius, type } from '../theme'
import { IconButton } from './IconButton'
import { BoardDiagram, KINDS, kindLabel, kindOf, railColor, tintOf, useBoardLayout } from './diagram/BoardDiagram'
import { railLabel } from './diagram/layout'

// ---------- pan / zoom canvas ----------

interface View {
  x: number
  y: number
  k: number
}
const K_MIN = 0.05
const K_MAX = 8
const clampK = (k: number) => Math.min(K_MAX, Math.max(K_MIN, k))

// Engineering-paper grid in diagram space: it pans and zooms with the drawing.
// Minor lines every 20 units, major every 100; when zoomed out far enough that
// minor lines crowd (<10px apart), step up by 5x so density stays constant.
function gridStyle(v: View): React.CSSProperties {
  let minor = 20 * v.k
  while (minor < 10) minor *= 5
  const major = minor * 5
  const line = (a: number) => `rgba(159, 176, 168, ${a})`
  return {
    backgroundImage: [
      `linear-gradient(to right, ${line(0.09)} 1px, transparent 1px)`,
      `linear-gradient(to bottom, ${line(0.09)} 1px, transparent 1px)`,
      `linear-gradient(to right, ${line(0.04)} 1px, transparent 1px)`,
      `linear-gradient(to bottom, ${line(0.04)} 1px, transparent 1px)`,
    ].join(','),
    backgroundSize: `${major}px ${major}px, ${major}px ${major}px, ${minor}px ${minor}px, ${minor}px ${minor}px`,
    backgroundPosition: `${v.x}px ${v.y}px`,
  }
}

const FLOW_KEY = 'pcb.diagram.flow'
const readFlow = () => {
  try {
    return localStorage.getItem(FLOW_KEY) === 'on'
  } catch {
    return false
  }
}

// A moved view is remembered per drawing (keyed by its blocks) while the app
// runs, so it comes back after switching tabs; a fresh launch opens fitted.
const savedViews = new Map<string, View>()
const viewKeyOf = (g: BoardGraph) =>
  `${g.mode}:${(g.blocks ?? []).map((b) => `${b.id}(${(b.parts ?? []).length})`).join(',')}`

// The drawing at its natural size inside a transformed layer. Wheel zooms about
// the cursor, drag pans, double-click fits. Until the user moves it, the view
// refits whenever the pane resizes (tab shown, side panel toggled, window).
function PanZoom({
  viewId,
  w,
  h,
  onBackground,
  children,
}: {
  viewId: string
  w: number
  h: number
  onBackground: () => void
  children: React.ReactNode
}) {
  const frame = useRef<HTMLDivElement>(null)
  const size = useRef({ w, h })
  size.current = { w, h }
  const touched = useRef(false)
  const drag = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null)
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 })
  const [panning, setPanning] = useState(false)
  const [flow, setFlow] = useState(readFlow)
  const idRef = useRef(viewId)
  idRef.current = viewId

  const anim = useRef<number | null>(null)
  const viewRef = useRef(view)
  viewRef.current = view
  const stopAnim = useCallback(() => {
    if (anim.current !== null) cancelAnimationFrame(anim.current)
    anim.current = null
  }, [])

  // `animate` (double-click / fit button): glide there; any user input cancels it.
  // Interpolate what's under the pane centre (in diagram coordinates) and the zoom
  // (in log space), then derive the offset. Automatic refits snap.
  const fit = useCallback(
    (animate = false) => {
      const f = frame.current
      const { w, h } = size.current
      if (!f || !w || !h || !f.clientWidth || !f.clientHeight) return
      const pad = 40
      const k = clampK(Math.min((f.clientWidth - pad * 2) / w, (f.clientHeight - pad * 2) / h, 1.4))
      const to = { k, x: (f.clientWidth - w * k) / 2, y: (f.clientHeight - h * k) / 2 }
      stopAnim()
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!animate || reduced) {
        setView(to)
      } else {
        const from = viewRef.current
        const cx = f.clientWidth / 2
        const cy = f.clientHeight / 2
        const a = { x: (cx - from.x) / from.k, y: (cy - from.y) / from.k }
        const b = { x: (cx - to.x) / to.k, y: (cy - to.y) / to.k }
        const start = performance.now()
        const DUR = 320
        const step = (now: number) => {
          const p = Math.min(1, (now - start) / DUR)
          const e = 1 - Math.pow(1 - p, 3) // ease-out cubic
          const k = Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e)
          const px = a.x + (b.x - a.x) * e
          const py = a.y + (b.y - a.y) * e
          setView({ k, x: cx - px * k, y: cy - py * k })
          anim.current = p < 1 ? requestAnimationFrame(step) : null
        }
        anim.current = requestAnimationFrame(step)
      }
      touched.current = false
      savedViews.delete(idRef.current) // fitted = nothing to restore
    },
    [stopAnim],
  )
  useEffect(() => stopAnim, [stopAnim])

  // Remember a moved view (debounced; the wheel fires fast).
  useEffect(() => {
    if (!touched.current) return
    const t = setTimeout(() => savedViews.set(idRef.current, view), 250)
    return () => clearTimeout(t)
  }, [view])

  // A new drawing: restore its saved view, or fit.
  useEffect(() => {
    const saved = savedViews.get(viewId)
    if (saved) {
      touched.current = true
      setView(saved)
    } else fit()
  }, [viewId, w, h, fit])

  useEffect(() => {
    const f = frame.current
    if (!f) return
    const ro = new ResizeObserver(() => !touched.current && fit())
    ro.observe(f)
    return () => ro.disconnect()
  }, [fit])

  // Wheel must be non-passive to stop the page scrolling.
  useEffect(() => {
    const f = frame.current
    if (!f) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      stopAnim()
      const r = f.getBoundingClientRect()
      const cx = e.clientX - r.left
      const cy = e.clientY - r.top
      touched.current = true
      setView((v) => {
        const k = clampK(v.k * Math.exp(-e.deltaY * 0.0015))
        return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k }
      })
    }
    f.addEventListener('wheel', onWheel, { passive: false })
    return () => f.removeEventListener('wheel', onWheel)
  }, [stopAnim])

  const zoomBy = (factor: number) => {
    const f = frame.current
    if (!f) return
    const cx = f.clientWidth / 2
    const cy = f.clientHeight / 2
    stopAnim()
    touched.current = true
    setView((v) => {
      const k = clampK(v.k * factor)
      return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k }
    })
  }

  return (
    <div
      ref={frame}
      className={flow ? 'flow-on' : undefined}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        stopAnim()
        drag.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, moved: false }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        if (!d.moved && Math.hypot(e.clientX - d.px, e.clientY - d.py) < 4) return
        if (!d.moved) {
          d.moved = true
          frame.current?.setPointerCapture(e.pointerId)
          setPanning(true)
        }
        touched.current = true
        setView((v) => ({ ...v, x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py }))
      }}
      onPointerUp={() => {
        // a drag is a pan, not a click on what's under the pointer
        if (drag.current?.moved) {
          const swallow = (ev: Event) => ev.stopPropagation()
          window.addEventListener('click', swallow, { capture: true, once: true })
          setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0)
        }
        drag.current = null
        setPanning(false)
      }}
      onClick={onBackground}
      onDoubleClick={() => fit(true)}
      style={{
        ...gridStyle(view),
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        cursor: panning ? 'grabbing' : 'grab',
        touchAction: 'none',
        userSelect: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          transformOrigin: '0 0',
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
        }}
      >
        {children}
      </div>
      {/* zoom controls — bottom right, over the canvas */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        style={{
          position: 'absolute',
          right: 14,
          bottom: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          padding: 3,
          background: color.benchRaised,
          border: `1px solid ${color.benchLineStrong}`,
          borderRadius: radius.md,
          cursor: 'default',
        }}
      >
        <IconButton label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
          <Minus size={15} strokeWidth={1.75} />
        </IconButton>
        <span
          style={{
            fontFamily: type.mono,
            fontSize: type.size.xs,
            color: color.inkSecondary,
            minWidth: 44,
            textAlign: 'center',
          }}
        >
          {Math.round(view.k * 100)}%
        </span>
        <IconButton label="Zoom in" onClick={() => zoomBy(1.25)}>
          <Plus size={15} strokeWidth={1.75} />
        </IconButton>
        <span style={{ width: 1, height: 16, background: color.benchLine, margin: '0 3px' }} />
        <IconButton
          label={flow ? 'Stop power-flow animation' : 'Animate power flow'}
          active={flow}
          onClick={() =>
            setFlow((on) => {
              try {
                localStorage.setItem(FLOW_KEY, on ? 'off' : 'on')
              } catch {
                /* per-viewer nicety only */
              }
              return !on
            })
          }
        >
          <Zap size={14} strokeWidth={1.75} />
        </IconButton>
        <IconButton label="Fit to view (double-click)" onClick={() => fit(true)}>
          <Maximize size={14} strokeWidth={1.75} />
        </IconButton>
      </div>
    </div>
  )
}

// ---------- side panel ----------

function PanelSection({ label, tone, children }: { label: string; tone?: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 20 }}>
      <div
        style={{
          fontFamily: type.mono,
          fontSize: type.size.sm,
          fontWeight: type.weight.semi,
          color: tone ?? color.inkPrimary,
          textTransform: 'uppercase',
          letterSpacing: '0.07em',
          marginBottom: 10,
        }}
      >
        {label}
      </div>
      <div style={{ color: color.inkSecondary, lineHeight: type.line.base, fontSize: type.size.base }}>{children}</div>
    </section>
  )
}

// Key to the block kinds: each swatch is drawn the way a card's header is.
function KindLegend() {
  return (
    <div
      style={{
        marginTop: 'auto',
        paddingTop: 14,
        borderTop: `1px solid ${color.benchLine}`,
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: '8px 12px',
      }}
    >
      {KINDS.map(([kind, rgb, label]) => (
        <div key={kind} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span
            style={{
              flexShrink: 0,
              width: 18,
              height: 12,
              borderRadius: 3,
              border: `1px solid rgba(${rgb}, 0.55)`,
              background: `linear-gradient(rgba(${rgb}, 0.13), rgba(${rgb}, 0.13)), ${color.benchRaised}`,
            }}
          />
          <span style={{ fontFamily: type.mono, fontSize: type.size.xs, color: color.inkSecondary }}>{label}</span>
        </div>
      ))}
    </div>
  )
}

const mono = { fontFamily: type.mono, fontSize: type.size.xs } as const
const shortNet = (n: string) => (n.startsWith('Net-(') ? n : (n.split('/').pop() ?? n))

// The focused block, in words: what it does, its parts, power in and out, and
// what it talks to.
function BlockDetails({ block, graph }: { block: GraphBlock; graph: BoardGraph }) {
  const name = (id: string) => (graph.blocks ?? []).find((b) => b.id === id)?.name ?? id
  const kind = kindOf(block)
  const rails = graph.rails ?? []
  const ins = rails.filter((r) => (r.loads ?? []).includes(block.id))
  const outs = rails.filter((r) => r.source_block === block.id)
  const links = (graph.links ?? []).filter((l) => l.source === block.id || l.target === block.id)
  const parts = block.parts ?? []
  const keyParts = parts.filter((p) => p.key)
  const passives = parts.length - keyParts.length
  const Rail = ({ n, v }: { n: string; v?: number | null }) => (
    <span style={{ ...mono, color: railColor({ voltage: v }), marginRight: 8 }}>{railLabel(n)}</span>
  )
  return (
    <>
      <PanelSection label={block.name} tone={`rgb(${tintOf(kind)})`}>
        <div style={{ ...mono, color: color.inkMuted, marginBottom: 6 }}>{kindLabel(kind)}</div>
        {block.purpose || 'No description yet.'}
      </PanelSection>
      <PanelSection label="Parts">
        {keyParts.map((p) => (
          <div key={p.id} style={{ marginBottom: 6 }}>
            <span style={{ ...mono, color: color.inkPrimary }}>{p.id}</span>{' '}
            <span style={{ ...mono }}>{p.label}</span>
            {p.purpose && <div style={{ fontSize: type.size.sm }}>{p.purpose}</div>}
          </div>
        ))}
        {passives > 0 && (
          <div style={{ ...mono, color: color.inkMuted }}>
            + {passives} passive{passives > 1 ? 's' : ''}
          </div>
        )}
      </PanelSection>
      {(ins.length > 0 || outs.length > 0) && (
        <PanelSection label="Power">
          {outs.length > 0 && (
            <div>
              makes{' '}
              {outs.map((r) => (
                <Rail key={r.name} n={r.name} v={r.voltage} />
              ))}
            </div>
          )}
          {ins.length > 0 && (
            <div>
              runs on{' '}
              {ins.map((r) => (
                <Rail key={r.name} n={r.name} v={r.voltage} />
              ))}
            </div>
          )}
        </PanelSection>
      )}
      {links.length > 0 && (
        <PanelSection label="Signals">
          {links.map((l) => {
            const out = l.source === block.id
            const arrow = l.both_ways ? '⇄' : out ? '→' : '←'
            return (
              <div key={l.id} style={{ marginBottom: 6 }}>
                {arrow} {name(out ? l.target : l.source)}{' '}
                <span style={{ ...mono, color: color.inkMuted }}>{l.label}</span>
                <div style={{ ...mono, color: color.inkMuted }}>{(l.nets ?? []).map(shortNet).join(', ')}</div>
              </div>
            )
          })}
        </PanelSection>
      )}
    </>
  )
}

function Banner({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '6px 10px',
        background: color.benchRaised,
        border: `1px solid ${tone}`,
        borderRadius: radius.md,
        fontSize: type.size.sm,
        color: color.inkSecondary,
      }}
    >
      {children}
    </div>
  )
}

const PANEL_KEY = 'pcb.diagram.panel'
const readPanel = () => {
  try {
    return localStorage.getItem(PANEL_KEY) !== 'closed'
  } catch {
    return true
  }
}

// The Diagram tab: the whole pane is a pan/zoom canvas; the board's story (or
// the focused block's) lives in a collapsible panel on the right.
//
// As wired, the drawing follows the netlist and costs nothing; only grouping
// parts into blocks takes an LLM pass, run once on first open and again on
// "Update blocks". Without a netlist it's a proposed sketch from the BOM.
export function DiagramTab({ model, loaded, refreshKey }: { model: string; loaded: boolean; refreshKey: number }) {
  const [data, setData] = useState<DiagramResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [panel, setPanel] = useState(readPanel)
  const [focused, setFocused] = useState<string | null>(null)
  const autoRan = useRef(false)

  const graph = data?.graph ?? null
  const layout = useBoardLayout(graph)

  const run = useCallback(
    async (force: boolean) => {
      setErr('')
      setBusy(true)
      try {
        setData(await diagram(model, force))
      } catch (e) {
        setErr(String(e))
      } finally {
        setBusy(false)
      }
    },
    [model],
  )

  // Refetched on `refreshKey` so an agent change from chat (or a new netlist)
  // shows up here. Free: no LLM call.
  useEffect(() => {
    if (!loaded) {
      setData(null)
      return
    }
    getDiagram()
      .then(setData)
      .catch((e) => setErr(String(e)))
  }, [loaded, refreshKey])

  // First open of a board with a netlist: group it into blocks once.
  useEffect(() => {
    if (data?.needs_blocks && model && !busy && !autoRan.current) {
      autoRan.current = true
      void run(false)
    }
  }, [data?.needs_blocks, model, busy, run])

  // A focused block that's gone (regrouped) unfocuses.
  useEffect(() => {
    if (focused && !(graph?.blocks ?? []).some((b) => b.id === focused)) setFocused(null)
  }, [graph, focused])

  function togglePanel() {
    setPanel((open) => {
      try {
        localStorage.setItem(PANEL_KEY, open ? 'closed' : 'open')
      } catch {
        /* per-viewer nicety only */
      }
      return !open
    })
  }

  const proposed = data?.mode === 'proposed'
  const focusedBlock = (graph?.blocks ?? []).find((b) => b.id === focused) ?? null
  const hasText = !!(data?.purpose || data?.note || focusedBlock)
  const behind = !!graph && !proposed && (graph.stale || (graph.ungrouped ?? 0) > 0)
  const noModel = model ? undefined : 'Connect a model first (gear icon, top right)'

  let empty = ''
  if (!loaded) empty = 'Open a project first.'
  else if (!graph && data?.needs_blocks)
    empty = busy ? 'Grouping the parts into blocks…' : model ? '' : 'Connect a model to group the parts into blocks.'
  else if (!graph && data) empty = 'No diagram yet. Sketch one from the BOM, or import a schematic to draw it as wired.'

  return (
    <div style={{ display: 'flex', flex: 1, minWidth: 0, height: '100%' }}>
      <div style={{ position: 'relative', flex: 1, minWidth: 0, background: color.benchBase }}>
        {graph && layout && (
          <PanZoom viewId={viewKeyOf(graph)} w={layout.width} h={layout.height} onBackground={() => setFocused(null)}>
            <BoardDiagram graph={graph} layout={layout} focused={focused} onFocus={setFocused} />
          </PanZoom>
        )}

        {empty && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
              color: color.inkMuted,
              textAlign: 'center',
            }}
          >
            {empty}
          </div>
        )}

        {/* actions and notices — top left, over the canvas */}
        <div
          style={{
            position: 'absolute',
            left: 14,
            top: 14,
            right: 60,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
            pointerEvents: 'none',
          }}
        >
          <div style={{ display: 'contents', pointerEvents: 'auto' }}>
            {loaded && proposed && (
              <>
                <Banner tone={color.agentDim}>
                  <span style={{ ...mono, color: color.agent, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                    Proposed
                  </span>
                  {graph ? 'Sketched from the BOM; import a schematic to see it as wired.' : 'Sketch from the BOM'}
                  <button onClick={() => run(false)} disabled={busy || !model} title={noModel} style={btn}>
                    {busy ? 'Sketching…' : graph ? 'Regenerate' : 'Generate diagram'}
                  </button>
                  {/* one-step undo: swaps with the sketch the last regenerate replaced (free) */}
                  {data?.has_previous && (
                    <button
                      onClick={() => revertDiagram().then(setData).catch((e) => setErr(String(e)))}
                      disabled={busy}
                      style={btn}
                      title="Swap back to the sketch the last regenerate replaced"
                    >
                      Restore previous
                    </button>
                  )}
                </Banner>
              </>
            )}
            {behind && (
              <Banner tone={color.statusCaution}>
                {graph?.stale
                  ? 'The schematic changed since the parts were grouped.'
                  : `${graph?.ungrouped} part${graph?.ungrouped === 1 ? ' is' : 's are'} not in a block yet.`}
                <button onClick={() => run(true)} disabled={busy || !model} title={noModel} style={btn}>
                  {busy ? 'Grouping…' : 'Update blocks'}
                </button>
              </Banner>
            )}
            {!proposed && graph && !behind && busy && <Banner tone={color.benchLineStrong}>Grouping…</Banner>}
            {!proposed && data?.needs_blocks && !busy && !graph && model && (
              <Banner tone={color.benchLineStrong}>
                The parts aren't grouped into blocks yet.
                <button onClick={() => run(false)} style={btn}>
                  Group parts
                </button>
              </Banner>
            )}
          </div>
        </div>
        {err && (
          <pre
            style={{
              position: 'absolute',
              left: 14,
              bottom: 54,
              right: 14,
              margin: 0,
              color: color.statusCritical,
              whiteSpace: 'pre-wrap',
              pointerEvents: 'none',
            }}
          >
            {err}
          </pre>
        )}

        {/* panel toggle — top right */}
        {hasText && (
          <div style={{ position: 'absolute', right: 14, top: 14 }}>
            <button
              onClick={togglePanel}
              aria-label={panel ? 'Hide details' : 'Show details'}
              title={panel ? 'Hide details' : 'Show details'}
              style={{ display: 'inline-flex', alignItems: 'center', padding: 6, background: color.benchRaised }}
            >
              {panel ? (
                <PanelRightClose size={15} strokeWidth={1.75} />
              ) : (
                <PanelRightOpen size={15} strokeWidth={1.75} />
              )}
            </button>
          </div>
        )}
      </div>

      {hasText && panel && (
        <aside
          style={{
            width: 340,
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'auto',
            padding: '18px 20px',
            borderLeft: `1px solid ${color.benchLine}`,
            background: color.benchRaised,
          }}
        >
          {focusedBlock && graph ? (
            <>
              <button
                onClick={() => setFocused(null)}
                style={{ ...btn, alignSelf: 'flex-start', marginBottom: 14, fontSize: type.size.xs }}
              >
                ← Whole board
              </button>
              <BlockDetails block={focusedBlock} graph={graph} />
            </>
          ) : (
            data?.purpose && (
              <PanelSection label="Purpose" tone={color.copper}>
                {/* Markdown: overview line + numbered power path + bulleted signals */}
                <div className="md caption">
                  <ReactMarkdown>{data.purpose}</ReactMarkdown>
                </div>
              </PanelSection>
            )
          )}
          {data?.note && !focusedBlock && (
            <PanelSection label="Last change" tone={color.agent}>
              {data.note}
            </PanelSection>
          )}
          {/* pinned to the panel's foot; follows the text when that overflows */}
          <KindLegend />
        </aside>
      )}
    </div>
  )
}

const btn: React.CSSProperties = { background: color.benchBase, padding: '3px 10px', fontSize: type.size.sm }
