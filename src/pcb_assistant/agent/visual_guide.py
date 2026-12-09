"""How to write a visual for the chat (returned by the visual_guide tool).

Kept out of the system prompt: it is long, and most turns draw nothing. The
SCH part documents app/src/main/visual/ohmenSch.js — change both together.
"""
from __future__ import annotations

from pcb_assistant.agent.chat_visuals import DEFAULT_WIDTH, MAX_HEIGHT, MAX_PREVIEWS, MIN_HEIGHT

PAGE = f"""Visuals: one self-contained HTML page, shown live and interactive in a sandboxed
frame in the chat. Scripts run: buttons, sliders, canvas, requestAnimationFrame,
keyboard input all work.

Workflow: preview_visual(html) -> look at the screenshot and console, fix what's off
(overlaps, clipped labels, errors) -> show_visual(html, title, height) with the
contentHeight the preview reported. At most {MAX_PREVIEWS} previews per turn. Then answer in
prose: what to notice or try, not a restatement of the page.

Page rules:
- Inline <style> and <script>. Libraries only from cdnjs.cloudflare.com,
  cdn.jsdelivr.net or unpkg.com (pin exact versions). No fetch/XHR/WebSocket, no
  remote images (data:/blob: only), no forms, no localStorage reliance: all blocked.
  Prefer plain SVG/JS or ohmen.sch; a library is only worth it for real charts/3D.
- Width is the reply column (~{DEFAULT_WIDTH}px, narrower windows shrink it): use fluid
  widths, never fixed page widths. Let content set the height; never use vh units or
  height:100% on html/body. Give canvases and charts fixed pixel heights.
  Height range {MIN_HEIGHT}-{MAX_HEIGHT}px; keep it compact (most visuals 250-600px).
- No outer card, page background, border or banner title: the page sits on the
  chat background (Ohmen sets html/body background, text color and font). A box
  that needs its own background gets 12-16px padding and var(--radius) corners.
- Colors only through these CSS variables (dark theme):
  --bg (page), --surface (raised box), --line / --line-strong (borders, grid),
  --ink / --ink-2 / --ink-3 (text: primary / secondary / muted),
  --copper / --copper-bright (active, highlight, the engineer's action),
  --agent (purple accent), --critical / --caution / --ok (status only),
  --chart-1 .. --chart-6 (series), --radius, --font-sans, --font-mono.
- Controls: native <button>, <input type=range>, <select> are pre-styled to match
  the app; label every control. Keyboard-usable. Respect prefers-reduced-motion.
- Units and numbers: engineering notation (4.7 µF, 3.3 V, 1.2 A); compute values in
  the script from the real component values when simulating.
- Links (<a href=https://...>) open in the system browser.
"""

SCH = r"""ohmen.sch: SVG schematic library, already loaded in the page (do not include or redefine it).
Coordinates are GRID UNITS (1 unit = 20px), integers, x right, y DOWN. Pins are [x,y] arrays.

EXAMPLE (complete page body):
<button id="b">toggle current</button><div id="s"></div>
<script>
const d = ohmen.sch.create('#s', { width: 14, height: 12 });
const v = d.vcc({ at: [6, 2], label: '3V3' });
const r = d.resistor({ at: [6, 2], dir: 'down', label: 'R1', value: '330' });  // spans y 2..5
const led = d.led({ at: [6, 6], dir: 'down', label: 'D1', value: 'green' });   // spans y 6..9
const w = d.wire(r.b, led.anode);
const g = d.ground({ at: led.cathode });
let f = null;
document.getElementById('b').onclick = () => {
  if (f) { d.clear(); f = null; return; }          // clear() stops flows and highlights
  d.group(v, r, w, led, g).highlight();
  f = d.flow([v, r, w, led, g]);
};
</script>

create(selectorOrElement, { width, height })  grid units; view grows to fit. Use HTML for buttons and prose.

TWO-TERMINAL  d.NAME({ at:[x,y], dir:'right'|'down'|'left'|'up', label, value, length: 3 })
  First pin .a is at "at"; second pin .b is "length" units away in "dir" (default 'right', 3).
  resistor, inductor, fuse, currentSource (arrow points along dir)
  capacitor (polarized:true) .p=.a .n=.b      battery, source (ac:true) .p=.a .n=.b (dir 'down' = + on top)
  diode, led, zener, schottky .anode=.a .cathode=.b (conducts along dir)
  switch (closed:false)  .toggle()  .set(bool)  .closed

TRANSISTORS  d.npn | d.pnp | d.nmos | d.pmos({ at, label, value, flip, rotate })
  "at" is the base/gate pin. Unrotated, the other two pins are at x+2, y-2 and x+2, y+2:
  npn .b, .c top, .e bottom     nmos .g, .d top, .s bottom
  pnp .b, .e top, .c bottom     pmos .g, .s top, .d bottom
  flip:true mirrors left-right (base/gate on the right). rotate:90|180|270 turns clockwise about "at".
  High-side series switch: nmos rotate:270 = gate below, .d at [x-2,y-2] (left), .s at [x+2,y-2] (right).

OPAMP  d.opamp({ at, label, value, flip, power })  "at" = middle of left side.
  .inn [x,y-1] (top), .inp [x,y+1], .out [x+4,y]; flip:true puts + on top.
  power:true draws supply stubs .vp [x+2,y-2], .vn [x+2,y+2].

IC  d.ic({ at, width, label, value, pinsLeft:[], pinsRight:[], pinsTop:[], pinsBottom:[] })
  "at" = top-left corner of the box; width auto if omitted. Pins stick out 1 unit; use .pin('VIN').
  Side pins 2 units apart, first at y+1 (y+2 if pinsTop). '' = gap. Repeated names: 'GND', 'GND2'.

NETS  d.ground({at})  d.vcc({at, label})  d.netLabel({at, label, dir:'right'|'left'|'up'|'down'})
  d.junction([x,y])  d.text({at, text, anchor:'start'|'middle'|'end'})
  "at" is the connection point (ground hangs below it, vcc sits above, netLabel extends toward dir).

WIRES  d.wire(p1, p2, ...more, { via:'hv'|'vh' })  non-aligned points get one bend (default hv).
  Pass pins (r.b), not whole parts. Junction dots are automatic. Split wires at branch points
  so each branch can be highlighted or dimmed on its own.

EVERY PART AND WIRE  .highlight(on=true, color='var(--copper)')  .dim(on=true)  .on('click', fn)
  .el (SVG <g>)  .pin(name). Two-terminal, transistor, opamp and ic also have .setValue(text).
d.group(...handles or arrays).highlight(...) / .dim(...) / .on(...)
d.flow(path, { speed:1, color, reverse }) -> { stop() }  moving current dots. path = array of points,
  wires and parts in order; wires/parts are followed end to end (a transistor handle: through c-e / d-s).
  For loops with T-junctions, list corner points: [[3,3],[13,3],[13,9],[3,9],[3,3]].
d.clear()  removes all highlights, dims and flows (call before showing the next phase).
d.probe([x,y], '3.3 V', { side:'up'|'down'|'left'|'right' }) -> { set(text), show(bool), remove() }

LAYOUT: leave 3+ units between parallel vertical parts and rows (labels need room). Supply on top,
ground at bottom, signal left to right. Colors: only var(--ink|--ink-2|--copper|--ok|--caution|--critical|--agent).
"""

GUIDE = PAGE + "\n" + SCH
