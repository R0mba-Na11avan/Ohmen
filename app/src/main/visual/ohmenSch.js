/* ohmen.sch: small SVG schematic library injected into every Ohmen visual page.
 * Inlined as raw text into a script tag, so no imports and no closing script tag text.
 * API reference for the model lives in ohmenSchDoc.ts; keep the two in step.
 */
;(() => {
  'use strict'

  const NS = 'http://www.w3.org/2000/svg'
  const ANGLE = { right: 0, down: 90, left: 180, up: 270 }
  const DOT_GAP = 16
  const PX_PER_SECOND = 40

  const CSS = `
.ohmen-sch{display:block;width:100%;height:auto;margin:0 auto;font-family:var(--font-mono);user-select:none}
.ohmen-sch g.sch-item{color:var(--ink);fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;transition:opacity .15s}
.ohmen-sch g.sch-wire{color:var(--ink-2)}
.ohmen-sch .sch-fill{fill:currentColor}
.ohmen-sch text{stroke:none;fill:var(--ink-2);font-size:11px}
.ohmen-sch text.sch-pin{fill:var(--ink);font-size:10px}
.ohmen-sch text.sch-strong{fill:var(--ink)}
.ohmen-sch .sch-box{fill:var(--surface)}
.ohmen-sch .sch-hit{fill:transparent;stroke:none;pointer-events:all}
.ohmen-sch path.sch-hitline{fill:none;stroke:transparent;stroke-width:12;pointer-events:stroke}
.ohmen-sch g.sch-hl .sch-sym{stroke-width:var(--sch-hl-width,2.6)}
.ohmen-sch g.sch-wire.sch-hl{stroke-width:2.6}
.ohmen-sch g.sch-hl text{fill:currentColor}
.ohmen-sch g.sch-hl .sch-tri{fill:currentColor;fill-opacity:.4}
.ohmen-sch g.sch-dim{opacity:.22}
.ohmen-sch g.sch-click{cursor:pointer}
.ohmen-sch .sch-flow{fill:none;stroke-width:6;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.ohmen-sch .sch-probe rect{fill:var(--surface);stroke:var(--copper);stroke-width:1}
.ohmen-sch .sch-probe path{stroke:var(--copper);stroke-width:1;fill:none}
.ohmen-sch .sch-probe circle{fill:var(--copper)}
.ohmen-sch .sch-probe text{fill:var(--copper-bright)}
`

  const warn = (...args) => console.warn('ohmen.sch:', ...args)

  function el(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag)
    for (const key in attrs) {
      if (attrs[key] !== undefined && attrs[key] !== null) node.setAttribute(key, attrs[key])
    }
    if (parent) parent.appendChild(node)
    return node
  }

  const shape = (parent, d, cls) => el('path', { d, class: cls }, parent)
  const dot = (parent, x, y, r, cls = 'sch-fill') => el('circle', { cx: x, cy: y, r, class: cls }, parent)

  function textEl(parent, x, y, str, anchor = 'middle', cls) {
    const node = el('text', { x, y, 'text-anchor': anchor, class: cls }, parent)
    node.textContent = String(str)
    return node
  }

  const isNum = (n) => typeof n === 'number' && Number.isFinite(n)

  /** Read a point from [x,y], {x,y} or a single-terminal handle. Returns null if unusable. */
  function toPoint(p) {
    if (Array.isArray(p) && isNum(p[0]) && isNum(p[1])) return [p[0], p[1]]
    if (p && isNum(p.x) && isNum(p.y)) return [p.x, p.y]
    if (p && p._single) return p._single.slice()
    return null
  }

  function pointOr(p, what) {
    const q = toPoint(p)
    if (q) return q
    warn(`bad point for ${what}:`, p)
    return [0, 0]
  }

  const samePoint = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
  const heading = (from, to) => `${Math.sign(to[0] - from[0])},${Math.sign(to[1] - from[1])}`

  /** Rotate a local offset by a multiple of 90 degrees (clockwise on screen). */
  function rotate([u, v], angle) {
    switch (((angle % 360) + 360) % 360) {
      case 90:
        return [-v, u]
      case 180:
        return [-u, -v]
      case 270:
        return [v, -u]
      default:
        return [u, v]
    }
  }

  // Two-terminal symbols, drawn for dir 'right' in a 20px grid, centred on (0,0).
  // half: half the body length along the axis (leads stop there).
  // box: [u0, v0, u1, v1] extent used to keep labels clear of the body.
  const TWO = {
    resistor: {
      half: 15,
      box: [-15, -6, 15, 6],
      draw(g) {
        if (api.style === 'iec') shape(g, 'M-15,-6H15V6H-15Z')
        else shape(g, 'M-15,0L-12.5,-6L-7.5,6L-2.5,-6L2.5,6L7.5,-6L12.5,6L15,0')
      }
    },
    capacitor: {
      half: 3,
      box: [-3, -10, 3, 10],
      draw(g, o, glyph) {
        shape(g, 'M-3,-10V10')
        if (o.polarized) {
          shape(g, 'M6,-10Q0,0 6,10')
          glyph('+', -9, -9)
        } else shape(g, 'M3,-10V10')
      }
    },
    inductor: {
      half: 18,
      box: [-18, -6, 18, 2],
      draw(g) {
        shape(g, 'M-18,0a4.5,5 0 0 1 9,0a4.5,5 0 0 1 9,0a4.5,5 0 0 1 9,0a4.5,5 0 0 1 9,0')
      }
    },
    diode: {
      half: 8,
      box: [-8, -8, 8, 8],
      draw(g) {
        shape(g, 'M-8,-8L8,0L-8,8Z')
        shape(g, 'M8,-8V8')
      }
    },
    led: {
      half: 8,
      box: [-8, -20, 14, 8],
      draw(g) {
        shape(g, 'M-8,-8L8,0L-8,8Z', 'sch-tri')
        shape(g, 'M8,-8V8')
        shape(g, 'M-3,-10L4,-18M5,-9L12,-17')
        shape(g, 'M4.8,-18.9L4,-18L3,-18.2M4,-18L4.2,-16.8M12.8,-17.9L12,-17L11,-17.2M12,-17L12.2,-15.8')
      }
    },
    zener: {
      half: 8,
      box: [-8, -10, 12, 10],
      draw(g) {
        shape(g, 'M-8,-8L8,0L-8,8Z')
        shape(g, 'M12,-10L8,-8V8L4,10')
      }
    },
    schottky: {
      half: 8,
      box: [-8, -8, 12, 8],
      draw(g) {
        shape(g, 'M-8,-8L8,0L-8,8Z')
        shape(g, 'M4,-5V-8H8V8H12V5')
      }
    },
    battery: {
      half: 8,
      box: [-8, -11, 8, 11],
      draw(g, o, glyph) {
        shape(g, 'M-8,-11V11M-3,-5V5M3,-11V11M8,-5V5')
        glyph('+', -14, -9)
      }
    },
    source: {
      half: 14,
      box: [-14, -14, 14, 14],
      draw(g, o, glyph) {
        el('circle', { cx: 0, cy: 0, r: 14 }, g)
        if (o.ac || o.type === 'ac') glyph('~', 0, 0)
        else {
          glyph('+', -6.5, 0)
          glyph('-', 6.5, 0)
        }
      }
    },
    currentSource: {
      half: 14,
      box: [-14, -14, 14, 14],
      draw(g) {
        el('circle', { cx: 0, cy: 0, r: 14 }, g)
        shape(g, 'M-8,0H7')
        shape(g, 'M8,0L2,-4V4Z', 'sch-fill')
      }
    },
    switch: {
      half: 12,
      box: [-12, -13, 12, 3],
      draw(g) {
        el('circle', { cx: -9.5, cy: 0, r: 2.5 }, g)
        el('circle', { cx: 9.5, cy: 0, r: 2.5 }, g)
      }
    },
    fuse: {
      half: 15,
      box: [-15, -5, 15, 5],
      draw(g) {
        shape(g, 'M-15,-5H15V5H-15ZM-15,0H15')
      }
    }
  }

  const POLAR = {
    diode: ['anode', 'cathode'],
    led: ['anode', 'cathode'],
    zener: ['anode', 'cathode'],
    schottky: ['anode', 'cathode'],
    capacitor: ['p', 'n'],
    battery: ['p', 'n'],
    source: ['p', 'n']
  }

  /** Common behaviour of everything drawable. */
  function makeHandle(drawing, g, extra) {
    const handle = {
      el: g,
      _pins: {},
      _leads: [], // [point, heading] pairs, for automatic junction dots
      _color: null,
      _dimmed: false,
      highlight(on = true, color = 'var(--copper)') {
        if (typeof on === 'string') {
          color = on
          on = true
        }
        handle._color = on ? color : null
        g.classList.toggle('sch-hl', !!on)
        g.style.color = on ? color : ''
        if (on && g.parentNode) g.parentNode.appendChild(g) // draw above its neighbours
        drawing._later()
        return handle
      },
      dim(on = true) {
        handle._dimmed = !!on
        g.classList.toggle('sch-dim', !!on)
        drawing._later()
        return handle
      },
      on(event, fn) {
        if (typeof fn !== 'function') {
          warn('on() needs a function')
          return handle
        }
        if (event === 'click') g.classList.add('sch-click')
        g.addEventListener(event, (e) => fn(handle, e))
        return handle
      },
      pin(name) {
        const p = handle._pins[name]
        if (p) return p.slice()
        warn(`no pin "${name}"; pins are: ${Object.keys(handle._pins).join(', ')}`)
        return Object.values(handle._pins)[0]?.slice() ?? [0, 0]
      },
      ...extra
    }
    return handle
  }

  function addPin(handle, names, point, towards) {
    for (const name of names) {
      handle._pins[name] = point
      if (!(name in handle)) handle[name] = point.slice()
    }
    if (towards) handle._leads.push([point, towards])
  }

  function create(container, options) {
    const opts = options || {}
    let host = typeof container === 'string' ? document.querySelector(container) : container
    if (!host || !host.appendChild) {
      warn('container not found, using document.body:', container)
      host = document.body
    }
    const U = isNum(opts.grid) && opts.grid > 0 ? opts.grid : 20
    const K = U / 20 // symbols are designed on a 20px grid
    // width and height are grid units; a large number can only have meant pixels.
    const sizePx = (n) => (!isNum(n) || n <= 0 ? 0 : n > 100 ? n : n * U)
    const W = sizePx(opts.width)
    const H = sizePx(opts.height)

    const svg = el('svg', { class: 'ohmen-sch', viewBox: `0 0 ${W || 400} ${H || 240}` }, host)
    svg.style.maxWidth = `${W || 400}px`
    el('style', {}, svg).textContent = CSS
    const layer = {}
    for (const name of ['wires', 'parts', 'junctions', 'flows', 'probes']) layer[name] = el('g', {}, svg)

    const items = [] // parts and wires
    const wires = []
    const flows = new Set()
    const px = ([x, y]) => [x * U, y * U]

    let pending = false
    const drawing = {
      svg,
      _later() {
        if (pending) return
        pending = true
        queueMicrotask(() => {
          pending = false
          drawJunctions()
          fit()
        })
      }
    }

    // Grow the view to hold everything drawn, so labels and stray parts are never clipped.
    function fit() {
      let box
      try {
        box = svg.getBBox()
      } catch {
        return
      }
      if (!box.width && !box.height) return
      const pad = 6
      let x0 = box.x - pad
      let y0 = box.y - pad
      let x1 = box.x + box.width + pad
      let y1 = box.y + box.height + pad
      if (W) {
        x0 = Math.min(0, x0)
        x1 = Math.max(W, x1)
      }
      if (H) {
        y0 = Math.min(0, y0)
        y1 = Math.max(H, y1)
      }
      svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`)
      svg.style.maxWidth = `${x1 - x0}px`
    }

    // A dot wherever a wire end or pin meets three or more directions.
    function drawJunctions() {
      layer.junctions.textContent = ''
      if (opts.junctions === false) return
      const candidates = []
      for (const w of wires) candidates.push(w.points[0], w.points[w.points.length - 1])
      for (const item of items) for (const [p] of item._leads) candidates.push(p)
      const done = new Set()
      for (const p of candidates) {
        if (!p || done.has(String(p))) continue
        done.add(String(p))
        const headings = new Map() // direction -> highlight colour running that way
        const meet = (towards, item) => headings.set(towards, headings.get(towards) || item._color)
        const touching = new Set()
        for (const w of wires) {
          for (let i = 1; i < w.points.length; i++) {
            const a = w.points[i - 1]
            const b = w.points[i]
            const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
            const onSegment =
              Math.abs(cross) < 1e-6 &&
              Math.min(a[0], b[0]) - 1e-6 <= p[0] &&
              p[0] <= Math.max(a[0], b[0]) + 1e-6 &&
              Math.min(a[1], b[1]) - 1e-6 <= p[1] &&
              p[1] <= Math.max(a[1], b[1]) + 1e-6
            if (!onSegment) continue
            touching.add(w)
            if (!samePoint(p, a)) meet(heading(p, a), w)
            if (!samePoint(p, b)) meet(heading(p, b), w)
          }
        }
        for (const item of items) {
          for (const [q, towards] of item._leads) {
            if (samePoint(p, q)) {
              meet(towards, item)
              touching.add(item)
            }
          }
        }
        if (headings.size < 3 || !touching.size) continue
        const all = [...touching]
        const lit = [...headings.values()].filter(Boolean)
        const node = dot(layer.junctions, ...px(p), 3.2 * K, '')
        // Lit only when a highlighted path actually runs through (two or more lit directions).
        node.style.fill = lit.length > 1 ? lit[0] : 'var(--ink-2)'
        if (all.every((h) => h._dimmed)) node.style.opacity = 0.22
      }
    }

    const itemGroup = (parent, cls) => el('g', { class: `sch-item ${cls}` }, parent)

    function register(handle) {
      items.push(handle)
      drawing._later()
      return handle
    }

    function hitRect(g, x0, y0, x1, y1) {
      el('rect', { x: x0, y: y0, width: x1 - x0, height: y1 - y0, class: 'sch-hit' }, g)
    }

    // Designator and value, outside the box [x0,y0,x1,y1] on the given side.
    // Side 'split' puts the designator above and the value below; 'sides' puts them left and right.
    function labels(handle, g, [x0, y0, x1, y1], side, label, value) {
      const cx = (x0 + x1) / 2
      const cy = (y0 + y1) / 2
      const hasBoth = label != null && value != null
      const spots = {
        split: [[cx, y0 - 5, 'middle'], [cx, y1 + 12, 'middle']],
        sides: [[x0 - 6, cy + 4, 'end'], [x1 + 6, cy + 4, 'start']],
        top: [[cx, y0 - (hasBoth ? 18 : 5), 'middle'], [cx, y0 - 5, 'middle']],
        bottom: [[cx, y1 + 12, 'middle'], [cx, y1 + (hasBoth ? 25 : 12), 'middle']],
        left: [[x0 - 6, cy + (hasBoth ? -2 : 4), 'end'], [x0 - 6, cy + (hasBoth ? 11 : 4), 'end']],
        right: [[x1 + 6, cy + (hasBoth ? -2 : 4), 'start'], [x1 + 6, cy + (hasBoth ? 11 : 4), 'start']]
      }
      const [refAt, valueAt] = spots[side] || spots.split
      const ref = label != null ? textEl(g, refAt[0], refAt[1], label, refAt[2], 'sch-strong') : null
      let val = value != null ? textEl(g, valueAt[0], valueAt[1], value, valueAt[2]) : null
      handle.setValue = (v) => {
        if (!val) val = textEl(g, valueAt[0], valueAt[1], '', valueAt[2])
        val.textContent = String(v)
        drawing._later()
        return handle
      }
      handle.setLabel = (v) => {
        if (ref) ref.textContent = String(v)
        return handle
      }
    }

    function twoTerminal(type, options) {
      const o = options || {}
      const spec = TWO[type]
      const at = pointOr(o.at, type)
      let dir = o.dir || 'right'
      if (!(dir in ANGLE)) {
        warn(`dir must be right, down, left or up, got "${dir}"`)
        dir = 'right'
      }
      const angle = ANGLE[dir]
      let length = isNum(o.length) ? o.length : 3
      if (length < 2) {
        warn('length must be at least 2')
        length = 2
      }
      const step = rotate([length, 0], angle)
      const end = [at[0] + step[0], at[1] + step[1]]
      const [ax, ay] = px(at)
      const L = length * U
      const mid = rotate([L / 2, 0], angle)
      const cx = ax + mid[0]
      const cy = ay + mid[1]

      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g)
      const sym = el('g', { class: 'sch-sym', transform: `translate(${cx},${cy}) rotate(${angle}) scale(${K})` }, g)
      if (K !== 1) {
        g.style.setProperty('--sch-hl-width', 2.6 / K)
        sym.setAttribute('stroke-width', 1.6 / K)
      }
      // Upright marks (+, -, ~) positioned in the symbol's frame but never rotated.
      const glyph = (kind, u, v) => {
        const [dx, dy] = rotate([u, v], angle)
        const x = cx + dx * K
        const y = cy + dy * K
        const r = 3 * K
        const mark = el('g', { class: 'sch-sym' }, g)
        if (kind === '~') shape(mark, `M${x - 7 * K},${y}q${3.5 * K},${-8 * K} ${7 * K},0t${7 * K},0`)
        else shape(mark, kind === '+' ? `M${x - r},${y}h${2 * r}M${x},${y - r}v${2 * r}` : `M${x - r},${y}h${2 * r}`)
      }
      const half = L / 2 / K
      shape(sym, `M${-half},0H${-spec.half}M${spec.half},0H${half}`)
      spec.draw(sym, o, glyph)

      const [u0, v0, u1, v1] = spec.box
      const corners = [rotate([u0, v0], angle), rotate([u1, v1], angle)]
      const xs = corners.map((c) => cx + c[0] * K)
      const ys = corners.map((c) => cy + c[1] * K)
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      const horizontal = dir === 'right' || dir === 'left'
      hitRect(
        g,
        horizontal ? Math.min(ax, ax + (end[0] - at[0]) * U) : box[0] - 3,
        horizontal ? box[1] - 3 : Math.min(ay, ay + (end[1] - at[1]) * U),
        horizontal ? Math.max(ax, ax + (end[0] - at[0]) * U) : box[2] + 3,
        horizontal ? box[3] + 3 : Math.max(ay, ay + (end[1] - at[1]) * U)
      )

      const polar = POLAR[type] || []
      addPin(handle, ['a', polar[0]].filter(Boolean), at, heading(at, end))
      addPin(handle, ['b', polar[1]].filter(Boolean), end, heading(end, at))
      handle.mid = [(at[0] + end[0]) / 2, (at[1] + end[1]) / 2]
      handle._path = [at, end]
      labels(handle, g, box, o.labelSide || (horizontal ? 'split' : 'sides'), o.label, o.value)

      if (type === 'switch') {
        let closed = !!o.closed
        const lever = shape(sym, '')
        const paint = () => lever.setAttribute('d', closed ? 'M-7,0H7' : 'M-8,-1.5L7,-12')
        paint()
        Object.defineProperty(handle, 'closed', { get: () => closed, enumerable: true })
        handle.set = (on) => {
          closed = !!on
          paint()
          return handle
        }
        handle.toggle = () => handle.set(!closed)
      }
      return register(handle)
    }

    function transistor(type, options) {
      const o = options || {}
      const at = pointOr(o.at, type)
      const mos = type === 'nmos' || type === 'pmos'
      const p = type === 'pnp' || type === 'pmos'
      let angle = isNum(o.rotate) ? o.rotate : 0
      if (angle % 90 !== 0) {
        warn('rotate must be 0, 90, 180 or 270')
        angle = 0
      }
      const flip = o.flip ? -1 : 1
      const [x, y] = px(at)
      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g)
      const sym = el(
        'g',
        { class: 'sch-sym', transform: `translate(${x},${y}) rotate(${angle}) scale(${flip * K},${K})` },
        g
      )
      if (K !== 1) {
        g.style.setProperty('--sch-hl-width', 2.6 / K)
        sym.setAttribute('stroke-width', 1.6 / K)
      }
      // Drawn for the n-type with c/d on top; p-types are the vertical mirror (e/s on top).
      const m = el('g', { transform: p ? 'scale(1,-1)' : undefined }, sym)
      if (mos) {
        shape(m, 'M0,0H15M15,-13V13')
        shape(m, 'M21,-15V-7M21,-4V4M21,7V15')
        shape(m, 'M21,-11H40V-40M21,11H40V40M21,0H40V11')
        shape(m, p ? 'M37,0L29,-4V4Z' : 'M22,0L30,-4V4Z', 'sch-fill')
      } else {
        shape(m, 'M0,0H18M18,-13V13')
        shape(m, 'M18,-6L40,-20V-40M18,6L40,20V40')
        // Emitter arrow on the lower leg (mirrored to the top for pnp): out for npn, in for pnp.
        const [ex, ey] = [22 / Math.hypot(22, 14), 14 / Math.hypot(22, 14)]
        const tip = p ? [23, 9.2] : [36, 17.45]
        const s = p ? -1 : 1
        const back = [tip[0] - s * ex * 9, tip[1] - s * ey * 9]
        shape(
          m,
          `M${tip}L${back[0] - ey * 4},${back[1] + ex * 4}L${back[0] + ey * 4},${back[1] - ex * 4}Z`,
          'sch-fill'
        )
      }

      const world = (local) => {
        const r = rotate([local[0] * flip, local[1]], angle)
        return [at[0] + r[0], at[1] + r[1]]
      }
      const top = world([2, -2])
      const bottom = world([2, 2])
      const control = mos ? 'g' : 'b'
      const [hi, lo] = mos ? ['d', 's'] : ['c', 'e']
      addPin(handle, [control], at, heading(at, world([1, 0])))
      addPin(handle, [p ? lo : hi], top, heading(top, world([2, -1])))
      addPin(handle, [p ? hi : lo], bottom, heading(bottom, world([2, 1])))
      handle.mid = world([1.2, 0])
      // Current path through the device, following the drawn channel.
      const channel = mos
        ? [[2, -2], [2, -0.55], [1.05, -0.55], [1.05, 0.55], [2, 0.55], [2, 2]]
        : [[2, -2], [2, -1], [0.9, -0.3], [0.9, 0.3], [2, 1], [2, 2]]
      handle._path = channel.map(world)

      const corners = [px(world([0, -2])), px(world([2, 2]))]
      const xs = corners.map((c) => c[0])
      const ys = corners.map((c) => c[1])
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      hitRect(g, ...box)
      // Labels go on the side away from the base/gate.
      const away = rotate([flip, 0], angle)
      const side = away[0] > 0 ? 'right' : away[0] < 0 ? 'left' : away[1] > 0 ? 'bottom' : 'top'
      labels(handle, g, box, o.labelSide || side, o.label, o.value)
      return register(handle)
    }

    function opamp(options) {
      const o = options || {}
      const at = pointOr(o.at, 'opamp')
      const [x, y] = px(at)
      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g)
      const sym = el('g', { class: 'sch-sym', transform: `translate(${x},${y}) scale(${K})` }, g)
      if (K !== 1) {
        g.style.setProperty('--sch-hl-width', 2.6 / K)
        sym.setAttribute('stroke-width', 1.6 / K)
      }
      shape(sym, 'M10,-35L70,0L10,35Z', 'sch-box')
      shape(sym, 'M0,-20H10M0,20H10M70,0H80')
      const invY = o.flip ? 20 : -20
      shape(sym, `M15,${invY}h8`)
      shape(sym, `M15,${-invY}h8M19,${-invY - 4}v8`)
      const inn = [at[0], at[1] + (o.flip ? 1 : -1)]
      const inp = [at[0], at[1] + (o.flip ? -1 : 1)]
      const out = [at[0] + 4, at[1]]
      addPin(handle, ['inn'], inn, '1,0')
      addPin(handle, ['inp'], inp, '1,0')
      addPin(handle, ['out'], out, '-1,0')
      const vp = [at[0] + 2, at[1] - 2]
      const vn = [at[0] + 2, at[1] + 2]
      if (o.power) {
        shape(sym, 'M40,-40V-17.5M40,40V17.5')
        addPin(handle, ['vp'], vp, '0,1')
        addPin(handle, ['vn'], vn, '0,-1')
      } else {
        addPin(handle, ['vp'], vp)
        addPin(handle, ['vn'], vn)
      }
      handle.mid = [at[0] + 2, at[1]]
      handle._path = [inp, out]
      hitRect(g, x, y - 2 * U, x + 4 * U, y + 2 * U)
      let ref = o.label != null ? textEl(g, x + 2.5 * U, y - 1.3 * U, o.label, 'start', 'sch-strong') : null
      let val = o.value != null ? textEl(g, x + 2.5 * U, y + 1.3 * U + 8, o.value, 'start') : null
      handle.setValue = (v) => {
        if (!val) val = textEl(g, x + 2.5 * U, y + 1.3 * U + 8, '', 'start')
        val.textContent = String(v)
        return handle
      }
      handle.setLabel = (v) => {
        if (ref) ref.textContent = String(v)
        return handle
      }
      return register(handle)
    }

    function ic(options) {
      const o = options || {}
      const at = pointOr(o.at, 'ic')
      const list = (v) => (Array.isArray(v) ? v : [])
      const left = list(o.pinsLeft)
      const right = list(o.pinsRight)
      const top = list(o.pinsTop)
      const bottom = list(o.pinsBottom)
      const pitch = isNum(o.pitch) && o.pitch >= 1 ? Math.round(o.pitch) : 2
      const longest = (names) => names.reduce((n, s) => Math.max(n, String(s ?? '').length), 0)
      const across = Math.max(top.length, bottom.length)
      let width = isNum(o.width) && o.width > 0 ? o.width : 0
      if (!width) {
        width = Math.ceil(((longest(left) + longest(right)) * 6 + 28) / U)
        width = Math.max(4, width, across ? (across - 1) * pitch + 4 : 0)
        width += width % 2
      }
      const headroom = top.length ? 1 : 0
      const rows = Math.max(left.length, right.length, 1)
      const height = rows * pitch + headroom + (bottom.length ? 1 : 0)

      const [x, y] = px(at)
      const w = width * U
      const h = height * U
      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g)
      const sym = el('g', { class: 'sch-sym' }, g)
      el('rect', { x, y, width: w, height: h, rx: 2, class: 'sch-box' }, sym)

      const place = (names, side) => {
        names.forEach((name, i) => {
          if (name === null || name === '') return // a gap
          let pin
          let inner
          if (side === 'left' || side === 'right') {
            const py = at[1] + headroom + 1 + i * pitch
            const edge = side === 'left' ? at[0] : at[0] + width
            pin = [side === 'left' ? edge - 1 : edge + 1, py]
            inner = [edge, py]
            textEl(g, edge * U + (side === 'left' ? 5 : -5), py * U + 3.5, name, side === 'left' ? 'start' : 'end', 'sch-pin')
          } else {
            const start = Math.floor((width - (names.length - 1) * pitch) / 2)
            const pxu = at[0] + start + i * pitch
            const edge = side === 'top' ? at[1] : at[1] + height
            pin = [pxu, side === 'top' ? edge - 1 : edge + 1]
            inner = [pxu, edge]
            textEl(g, pxu * U, edge * U + (side === 'top' ? 13 : -6), name, 'middle', 'sch-pin')
          }
          shape(sym, `M${px(pin)}L${px(inner)}`)
          const key = String(name)
          if (key in handle._pins) {
            handle._leads.push([pin, heading(pin, inner)])
            let n = 2
            while (`${key}${n}` in handle._pins) n++
            handle._pins[`${key}${n}`] = pin
          } else {
            handle._pins[key] = pin
            handle._leads.push([pin, heading(pin, inner)])
          }
        })
      }
      place(left, 'left')
      place(right, 'right')
      place(top, 'top')
      place(bottom, 'bottom')
      handle.mid = [at[0] + width / 2, at[1] + height / 2]
      handle.width = width
      handle.height = height
      hitRect(g, x, y, x + w, y + h)

      // Designator above, value below; both move to the free edge if pins use one,
      // or off the corners if pins use both.
      const mx = x + w / 2
      let refAt = [mx, y - 6, 'middle']
      let valAt = [mx, y + h + 13, 'middle']
      if (top.length && bottom.length) {
        refAt = [x - 4, y - 6, 'end']
        valAt = [x - 4, y + h + 13, 'end']
      } else if (bottom.length) {
        refAt = [mx, y - 19, 'middle']
        valAt = [mx, y - 6, 'middle']
      } else if (top.length) {
        refAt = [mx, y + h + 13, 'middle']
        valAt = [mx, y + h + 26, 'middle']
      }
      const ref = o.label != null ? textEl(g, refAt[0], refAt[1], o.label, refAt[2], 'sch-strong') : null
      let val = o.value != null ? textEl(g, valAt[0], valAt[1], o.value, valAt[2]) : null
      handle.setValue = (v) => {
        if (!val) val = textEl(g, valAt[0], valAt[1], '', valAt[2])
        val.textContent = String(v)
        return handle
      }
      handle.setLabel = (v) => {
        if (ref) ref.textContent = String(v)
        return handle
      }
      return register(handle)
    }

    /** Ground, supply and net label: one connection point, a few strokes. */
    function terminal(options, what, towards, draw) {
      const o = options || {}
      const at = pointOr(o.at, what)
      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g, { _single: at })
      const sym = el('g', { class: 'sch-sym' }, g)
      const lead = draw(sym, g, ...px(at), o) || towards
      addPin(handle, ['a'], at, lead)
      handle.mid = at.slice()
      handle._path = [at]
      return register(handle)
    }

    const ground = (options) =>
      terminal(options, 'ground', '0,1', (sym, g, x, y, o) => {
        shape(sym, `M${x},${y}v${8 * K}M${x - 10 * K},${y + 8 * K}h${20 * K}M${x - 6 * K},${y + 13 * K}h${12 * K}M${x - 2 * K},${y + 18 * K}h${4 * K}`)
        hitRect(g, x - 11, y, x + 11, y + 20)
        if (o.label != null) textEl(g, x + 14, y + 16, o.label, 'start')
      })

    const vcc = (options) =>
      terminal(options, 'vcc', '0,-1', (sym, g, x, y, o) => {
        shape(sym, `M${x},${y}v${-12 * K}M${x - 9 * K},${y - 12 * K}h${18 * K}`)
        hitRect(g, x - 11, y - 26, x + 11, y)
        textEl(g, x, y - 12 * K - 6, o.label ?? 'VCC', 'middle', 'sch-strong')
      })

    const netLabel = (options) =>
      terminal(options, 'netLabel', '1,0', (sym, g, x, y, o) => {
        const dir = o.dir in ANGLE ? o.dir : 'right'
        const str = String(o.label ?? o.text ?? 'NET')
        const w = str.length * 6.6 + 10
        if (dir === 'right' || dir === 'left') {
          const s = dir === 'right' ? 1 : -1
          shape(sym, `M${x},${y}l${7 * s},-9h${w * s}v18h${-w * s}Z`, 'sch-box')
          textEl(g, x + s * (7 + w / 2), y + 4, str, 'middle', 'sch-strong')
          return `${s},0`
        }
        const s = dir === 'down' ? 1 : -1
        shape(sym, `M${x},${y}v${8 * s}`)
        const boxTop = s > 0 ? y + 8 : y - 26
        el('rect', { x: x - w / 2, y: boxTop, width: w, height: 18, class: 'sch-box' }, sym)
        textEl(g, x, boxTop + 13, str, 'middle', 'sch-strong')
        return `0,${s}`
      })

    function junction(point) {
      const at = pointOr(Array.isArray(point) || point?._single ? point : point?.at, 'junction')
      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g, { _single: at })
      dot(g, ...px(at), 3.2 * K)
      addPin(handle, ['a'], at)
      handle.mid = at.slice()
      handle._path = [at]
      return register(handle)
    }

    function text(options) {
      const o = options || {}
      const at = pointOr(o.at, 'text')
      const g = itemGroup(layer.parts, 'sch-part')
      const handle = makeHandle(drawing, g)
      const [x, y] = px(at)
      const node = textEl(g, x, y, o.text ?? o.label ?? '', ['start', 'middle', 'end'].includes(o.anchor) ? o.anchor : 'middle')
      node.setAttribute('dominant-baseline', 'central')
      if (o.size) node.style.fontSize = `${o.size}px`
      if (o.color) node.style.fill = o.color
      handle.set = (str) => {
        node.textContent = String(str)
        drawing._later()
        return handle
      }
      return register(handle)
    }

    function wire(...args) {
      let o = {}
      const last = args[args.length - 1]
      if (last && !toPoint(last) && !Array.isArray(last) && typeof last === 'object') o = args.pop()
      // Also accept a single array of points.
      if (args.length === 1 && Array.isArray(args[0]) && Array.isArray(args[0][0])) args = args[0]
      const points = []
      for (const arg of args) {
        const p = toPoint(arg)
        if (!p) {
          warn('wire: skipped a bad point (pass pin coordinates, not a whole part):', arg)
          continue
        }
        const prev = points[points.length - 1]
        if (prev && samePoint(prev, p)) continue
        if (prev && prev[0] !== p[0] && prev[1] !== p[1]) {
          points.push(o.via === 'vh' ? [prev[0], p[1]] : [p[0], prev[1]])
        }
        points.push(p)
      }
      const g = itemGroup(layer.wires, 'sch-wire')
      const handle = makeHandle(drawing, g)
      if (points.length < 2) {
        // Two pins already touching is fine; a lone point is a mistake.
        if (args.length < 2) warn('wire needs two points')
        handle.points = handle._path = points.length ? points : [[0, 0]]
        return handle
      }
      const d = `M${points.map((p) => px(p).join(',')).join('L')}`
      shape(g, d)
      shape(g, d, 'sch-hitline')
      handle.points = handle._path = points
      addPin(handle, ['a'], points[0])
      addPin(handle, ['b'], points[points.length - 1])
      wires.push(handle)
      return register(handle)
    }

    // Join points, wires and parts into one polyline, turning each piece to follow on from the last.
    function route(path) {
      const list = Array.isArray(path) ? (isNum(path[0]) ? [path] : path) : [path]
      const pieces = []
      for (const item of list) {
        const p = toPoint(item)
        if (p) pieces.push([p])
        else if (item && item._path) pieces.push(item._path.slice())
        else warn('flow: skipped a bad path entry:', item)
      }
      const out = []
      pieces.forEach((piece, i) => {
        let pts = piece
        const head = pts[0]
        const tail = pts[pts.length - 1]
        if (out.length) {
          const from = out[out.length - 1]
          if (distance(from, tail) < distance(from, head)) pts = pts.slice().reverse()
        } else if (pts.length > 1 && pieces[i + 1]) {
          const next = pieces[i + 1]
          const gap = (p) => Math.min(distance(p, next[0]), distance(p, next[next.length - 1]))
          if (gap(head) < gap(tail)) pts = pts.slice().reverse()
        }
        for (const p of pts) if (!out.length || !samePoint(out[out.length - 1], p)) out.push(p)
      })
      return out
    }

    function flow(path, options) {
      const o = options || {}
      const points = route(path)
      if (o.reverse) points.reverse()
      if (points.length < 2) {
        warn('flow needs at least two points')
        return { stop() {} }
      }
      const color = o.color || 'var(--copper-bright)'
      const g = el('g', {}, layer.flows)
      const node = el('path', { class: 'sch-flow', d: `M${points.map((p) => px(p).join(',')).join('L')}` }, g)
      node.style.stroke = color
      node.setAttribute('stroke-dasharray', `0.01 ${DOT_GAP - 0.01}`)
      let animation = null
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        // No motion: show direction with an arrowhead on the longest run instead.
        let best = 1
        for (let i = 2; i < points.length; i++) {
          if (distance(points[i - 1], points[i]) > distance(points[best - 1], points[best])) best = i
        }
        const [x0, y0] = px(points[best - 1])
        const [x1, y1] = px(points[best])
        const turn = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI
        const arrow = el('path', { d: 'M7,0L-5,-7V7Z', transform: `translate(${(x0 + x1) / 2},${(y0 + y1) / 2}) rotate(${turn})` }, g)
        arrow.style.fill = color
      } else if (node.animate) {
        const speed = Math.min(8, Math.max(0.1, isNum(o.speed) ? o.speed : 1))
        animation = node.animate([{ strokeDashoffset: DOT_GAP }, { strokeDashoffset: 0 }], {
          duration: (DOT_GAP / (PX_PER_SECOND * speed)) * 1000,
          iterations: Infinity
        })
      }
      const handle = {
        el: g,
        stop() {
          animation?.cancel()
          g.remove()
          flows.delete(handle)
        }
      }
      flows.add(handle)
      return handle
    }

    function probe(point, str, options) {
      const o = options || {}
      const at = pointOr(point, 'probe')
      const [x, y] = px(at)
      const side = o.side in ANGLE ? o.side : 'up'
      const g = el('g', { class: 'sch-item sch-probe' }, layer.probes)
      const leader = el('path', {}, g)
      el('circle', { cx: x, cy: y, r: 2.5 }, g).style.stroke = 'none'
      const rect = el('rect', { height: 18, rx: 3 }, g)
      const label = textEl(g, 0, 0, '', 'middle')
      const handle = {
        el: g,
        set(value) {
          label.textContent = String(value ?? '')
          const w = label.textContent.length * 6.6 + 10
          const [cx, cy] = {
            up: [x + 14, y - 24],
            down: [x + 14, y + 24],
            left: [x - 14 - w / 2, y],
            right: [x + 14 + w / 2, y]
          }[side]
          const bx = side === 'up' || side === 'down' ? Math.max(cx - w / 2, x - 6) : cx - w / 2
          rect.setAttribute('x', bx)
          rect.setAttribute('y', cy - 9)
          rect.setAttribute('width', w)
          label.setAttribute('x', bx + w / 2)
          label.setAttribute('y', cy + 4)
          const anchor = { up: [x + 8, cy + 9], down: [x + 8, cy - 9], left: [bx + w, cy], right: [bx, cy] }[side]
          leader.setAttribute('d', `M${x},${y}L${anchor}`)
          drawing._later()
          return handle
        },
        show(on = true) {
          g.style.display = on ? '' : 'none'
          return handle
        },
        remove() {
          g.remove()
        }
      }
      return handle.set(str)
    }

    function group(...handles) {
      const members = handles.flat().filter((h) => {
        if (h && typeof h.highlight === 'function') return true
        warn('group: skipped something that is not a part or wire:', h)
        return false
      })
      const each = (method) =>
        function (...args) {
          for (const h of members) h[method](...args)
          return this
        }
      return { members, highlight: each('highlight'), dim: each('dim'), on: each('on') }
    }

    function clear() {
      for (const f of [...flows]) f.stop()
      for (const item of items) {
        if (item._color) item.highlight(false)
        if (item._dimmed) item.dim(false)
      }
      return drawing
    }

    for (const type in TWO) drawing[type] = (o) => twoTerminal(type, o)
    for (const type of ['npn', 'pnp', 'nmos', 'pmos']) drawing[type] = (o) => transistor(type, o)
    Object.assign(drawing, { opamp, ic, ground, vcc, netLabel, junction, text, wire, flow, probe, group, clear })

    document.fonts?.ready.then(() => drawing._later())
    return drawing
  }

  const api = { create, style: 'ansi' }
  window.ohmen = window.ohmen || {}
  window.ohmen.sch = api
})()
