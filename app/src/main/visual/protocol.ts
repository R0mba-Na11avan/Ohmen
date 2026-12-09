// The ohmen-visual: scheme. Chat frames load ohmen-visual://chat/<id> (the page
// the sidecar stored); the off-screen preview loads ohmen-visual://preview/<key>
// (a page held here only while it renders). Every response carries VISUAL_CSP.
import { BrowserWindow, protocol, session, type Session } from 'electron'
import { randomBytes } from 'node:crypto'
import { color } from '../../renderer/src/theme'
import { VISUAL_CSP, wrapVisual } from './page'

export const VISUAL_SCHEME = 'ohmen-visual'

// Must run before app 'ready'. Standard + secure: a real host/path URL, and https
// CDN scripts aren't mixed content.
export function registerVisualScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: VISUAL_SCHEME, privileges: { standard: true, secure: true } },
  ])
}

const previews = new Map<string, string>()

function page(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': VISUAL_CSP,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

const missing = (what: string) =>
  page(
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:12px system-ui;color:#6B7C74;background:#0A0F0D">` +
      `${what}</body>`,
    404,
  )

// The off-screen preview runs the model's page top-level, so it gets a session of
// its own that grants nothing: no camera, mic, notifications, clipboard reads.
const PREVIEW_PARTITION = 'ohmen-visual-preview'
let previewSession: Session | null = null

function serve(ses: Session, load: (id: string) => Promise<string | null>): void {
  ses.protocol.handle(VISUAL_SCHEME, async (req) => {
    const url = new URL(req.url)
    const id = url.pathname.replace(/^\/+/, '')
    if (url.host === 'chat' && /^[0-9a-f]{16}$/.test(id)) {
      const html = await load(id).catch(() => null)
      return html == null ? missing('This visual is no longer stored.') : page(wrapVisual(html))
    }
    if (url.host === 'preview' && previews.has(id)) return page(wrapVisual(previews.get(id)!))
    return missing('Not found.')
  })
}

/** Call after app 'ready'. `load` fetches a stored page's raw HTML by id. */
export function handleVisualScheme(load: (id: string) => Promise<string | null>): void {
  serve(session.defaultSession, load)
  previewSession = session.fromPartition(PREVIEW_PARTITION)
  previewSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  previewSession.setPermissionCheckHandler(() => false)
  serve(previewSession, async () => null)
}

export interface ConsoleLine {
  level: 'log' | 'info' | 'warning' | 'error'
  text: string
}

export interface PreviewResult {
  png: string // base64
  height: number
  console: ConsoleLine[]
}

const LEVELS: ConsoleLine['level'][] = ['log', 'warning', 'error', 'info']
const SETTLE_MS = 900 // CDN scripts, fonts, first animation frames
const LOAD_MS = 15_000
const TOTAL_MS = 25_000 // a page that never yields (while(true){}) is cut off here
const MAX_CAPTURE = 2400
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const deadline = (ms: number, what: string) =>
  new Promise<never>((_, reject) => setTimeout(() => reject(new Error(what)), ms))

/** Render a page off-screen the way the chat frame will, and screenshot it. */
export async function previewVisual(html: string, width = 728): Promise<PreviewResult> {
  if (!previewSession) throw new Error('visual previews are not ready yet')
  const key = randomBytes(9).toString('hex')
  previews.set(key, html)
  width = Math.round(Math.min(1600, Math.max(240, width)))
  const win = new BrowserWindow({
    show: false,
    width,
    height: 600,
    useContentSize: true,
    backgroundColor: color.benchVoid,
    webPreferences: {
      session: previewSession,
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: true,
      backgroundThrottling: false,
    },
  })
  win.webContents.setAudioMuted(true)
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  const logs: ConsoleLine[] = []
  win.webContents.on('console-message', (...args: unknown[]) => {
    // Electron passes one details event ({level, message}); older builds passed (e, level, message)
    const ev = args[0] as { level?: unknown; message?: unknown }
    const level = typeof ev.level === 'string' ? ev.level : LEVELS[Number(args[1])] ?? 'log'
    const text = typeof ev.message === 'string' ? ev.message : String(args[2] ?? '')
    if (text.includes('Electron Security Warning')) return // dev-build noise, not the page's
    if (logs.length < 40)
      logs.push({ level: (LEVELS.includes(level as never) ? level : 'log') as ConsoleLine['level'], text: text.slice(0, 400) })
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (code !== -3) logs.push({ level: 'error', text: `failed to load ${url}: ${desc}` })
  })
  const render = async (): Promise<PreviewResult> => {
    await Promise.race([
      win.loadURL(`${VISUAL_SCHEME}://preview/${key}`),
      wait(LOAD_MS).then(() => logs.push({ level: 'warning', text: `page took over ${LOAD_MS / 1000} s to load` })),
    ])
    await wait(SETTLE_MS)
    const measure = () => win.webContents.executeJavaScript('Math.ceil(document.documentElement.getBoundingClientRect().height)')
    let height = Number(await measure()) || 0
    win.setContentSize(width, Math.max(40, Math.min(MAX_CAPTURE, height)))
    await wait(250)
    height = Number(await measure()) || height // content that reflows with the viewport
    const shot = await win.webContents.capturePage()
    return { png: shot.toPNG().toString('base64'), height, console: logs }
  }
  try {
    return await Promise.race([render(), deadline(TOTAL_MS, 'the page never finished rendering (an endless loop?)')])
  } finally {
    previews.delete(key)
    if (!win.isDestroyed()) win.destroy()
  }
}
