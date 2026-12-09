// A visual's page as the frame gets it: the model's HTML with Ohmen's head
// injected first (theme variables, base styles, the frame bridge, ohmen.sch), so
// the model's own <style> can still override any of it.
//
// Served from the ohmen-visual: scheme with a CSP header the page can't loosen:
// scripts only inline or from three CDNs, no fetch/XHR/WebSocket, images only
// data:/blob:. The chat frame is also sandboxed (allow-scripts only), so the page
// runs on an opaque origin with no access to the app, the project or the sidecar.
import { color, radius, type } from '../../renderer/src/theme'
import schSource from './ohmenSch.js?raw'

const CDNS = 'https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com'

export const VISUAL_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${CDNS}`,
  `style-src 'unsafe-inline' ${CDNS}`,
  `font-src data: ${CDNS}`,
  'img-src data: blob:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

const VARS: Record<string, string> = {
  '--bg': color.benchVoid, // the chat thread's own background
  '--surface': color.benchRaised,
  '--line': color.benchLine,
  '--line-strong': color.benchLineStrong,
  '--ink': color.inkPrimary,
  '--ink-2': color.inkSecondary,
  '--ink-3': color.inkMuted,
  '--copper': color.copper,
  '--copper-bright': color.copperBright,
  '--copper-faint': color.copperFaint,
  '--agent': color.agent,
  '--agent-faint': color.agentFaint,
  '--critical': color.statusCritical,
  '--caution': color.statusCaution,
  '--ok': color.statusVerified,
  '--chart-1': color.copper,
  '--chart-2': '#5FB3C9',
  '--chart-3': color.agent,
  '--chart-4': color.statusVerified,
  '--chart-5': color.statusCaution,
  '--chart-6': color.paperEdge,
  '--radius': radius.md,
  '--font-sans': type.sans,
  '--font-mono': type.mono,
}

const BASE_CSS =
  `:root{${Object.entries(VARS)
    .map(([k, v]) => `${k}:${v}`)
    .join(';')};color-scheme:dark}` +
  'html{box-sizing:border-box;background:var(--bg);color:var(--ink);font-family:var(--font-sans);' +
  'font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;height:auto;overflow-x:hidden;' +
  // no root scrollbar: one appearing narrows the page, which reflows it, which resizes the frame…
  'scrollbar-width:none}html::-webkit-scrollbar{display:none}' +
  '*,*::before,*::after{box-sizing:inherit}body{margin:0;padding:4px 2px}' +
  'code,kbd,pre,samp{font-family:var(--font-mono)}' +
  'button,select,input{font:inherit;color:var(--ink)}' +
  'button{background:var(--surface);border:1px solid var(--line-strong);border-radius:var(--radius);' +
  'padding:4px 10px;cursor:pointer}' +
  'button:hover{border-color:var(--copper)}button[aria-pressed=true],button.on{border-color:var(--copper);color:var(--copper-bright)}' +
  'select{background:var(--surface);border:1px solid var(--line-strong);border-radius:var(--radius);padding:3px 6px}' +
  'input[type=range]{accent-color:var(--copper)}' +
  ':focus-visible{outline:2px solid var(--copper);outline-offset:2px}' +
  'a{color:var(--copper-bright)}::selection{background:var(--copper-faint)}' +
  '::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-thumb{background:var(--line-strong);border-radius:4px}'

// Talks to the chat frame through postMessage (the page's origin is opaque):
// reports its content height as it changes, sends link clicks out to the system
// browser, and forwards Esc so the fullscreen view can close.
const BRIDGE = `(function(){
var post=function(m){try{m.ohmenVisual=1;parent.postMessage(m,'*')}catch(e){}};
var last=-1;
function size(){var h=Math.ceil(document.documentElement.getBoundingClientRect().height);
if(h!==last){last=h;post({type:'size',height:h})}}
addEventListener('load',size);
document.addEventListener('DOMContentLoaded',function(){
if(window.ResizeObserver){var ro=new ResizeObserver(size);ro.observe(document.documentElement);if(document.body)ro.observe(document.body)}
size()});
setTimeout(size,50);setTimeout(size,500);setTimeout(size,1500);
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');
if(!a)return;var u=a.href;if(/^https?:/i.test(u)){e.preventDefault();post({type:'open',url:u})}},true);
window.open=function(u){if(/^https?:/i.test(String(u)))post({type:'open',url:String(u)});return null};
addEventListener('keydown',function(e){if(e.key==='Escape'&&!e.defaultPrevented)post({type:'key',key:'Escape'})});
})();`

// `</script` inside an inline script would end it early.
const inline = (js: string) => js.replace(/<\/script/gi, '<\\/script')

const HEAD =
  '<meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  `<style id="ohmen-base">${BASE_CSS}</style>` +
  `<script id="ohmen-bridge">${inline(BRIDGE)}</script>` +
  `<script id="ohmen-sch">${inline(schSource)}</script>`

/** The model's HTML (a full document or a fragment) with Ohmen's head first. */
export function wrapVisual(html: string): string {
  // no doctype means quirks mode: a different box model than the preview assumed
  if (/<html[\s>]/i.test(html) && !/^\s*<!doctype/i.test(html)) html = `<!doctype html>${html}`
  const head = /<head(\s[^>]*)?>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + HEAD + html.slice(at)
  }
  const root = /<html(\s[^>]*)?>/i.exec(html)
  if (root) {
    const at = root.index + root[0].length
    return html.slice(0, at) + `<head>${HEAD}</head>` + html.slice(at)
  }
  return `<!doctype html><html><head>${HEAD}</head><body>${html}</body></html>`
}
