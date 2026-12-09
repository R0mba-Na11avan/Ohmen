import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Maximize2, RotateCw, X } from 'lucide-react'
import type { ChatVisual } from '../api'
import { color, type } from '../theme'

// A visual the agent showed: its live page in a sandboxed frame. The page runs
// on an opaque origin (allow-scripts only) under a strict CSP set by the main
// process, so it can't reach the app, the project or the network beyond three
// script CDNs. It talks back only through postMessage: its content height, links
// to open in the system browser, and Esc (to leave fullscreen).
const MIN_H = 80
const MAX_H = 4000

interface Bridge {
  ohmenVisual?: number
  type?: string
  height?: number
  url?: string
  key?: string
}

function useBridge(
  frame: React.RefObject<HTMLIFrameElement>,
  on: { size?: (h: number) => void; escape?: () => void },
) {
  const handlers = useRef(on)
  handlers.current = on
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      // the frame's origin is opaque ("null"): trust the window, not the origin
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const m = e.data as Bridge
      if (!m || m.ohmenVisual !== 1) return
      if (m.type === 'size' && typeof m.height === 'number') handlers.current.size?.(m.height)
      else if (m.type === 'open' && typeof m.url === 'string' && /^https?:\/\//i.test(m.url)) openLink(m.url)
      else if (m.type === 'key' && m.key === 'Escape') handlers.current.escape?.()
    }
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [frame])
}

// A link the page asks to open: only on a real click inside it (a click in the
// frame activates this window too), and at most one a second. Otherwise a page
// could open a URL carrying data out, or a flood of tabs, on its own.
let lastOpen = 0
function openLink(url: string) {
  const now = Date.now()
  if (!navigator.userActivation?.isActive || now - lastOpen < 1000) return
  lastOpen = now
  window.open(url, '_blank', 'noopener') // main sends http(s) to the system browser
}

const src = (id: string, nonce: number) => `ohmen-visual://chat/${id}${nonce ? `?r=${nonce}` : ''}`

function Fullscreen({ visual, onClose }: { visual: ChatVisual; onClose: () => void }) {
  const ref = useRef<HTMLIFrameElement>(null)
  useBridge(ref, { escape: onClose })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(
    <div className="visual-full" role="dialog" aria-modal="true" aria-label={visual.title}>
      <div className="visual-full-head">
        <span>{visual.title}</span>
        <button className="visual-btn" onClick={onClose} aria-label="Close full screen" title="Close (Esc)">
          <X size={15} strokeWidth={1.75} />
        </button>
      </div>
      <iframe ref={ref} src={src(visual.id, 0)} title={visual.title} sandbox="allow-scripts" />
    </div>,
    document.body,
  )
}

export function VisualFrame({ visual }: { visual: ChatVisual }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(() => Math.min(MAX_H, Math.max(MIN_H, visual.height)))
  const [nonce, setNonce] = useState(0)
  const [full, setFull] = useState(false)
  useBridge(ref, { size: (h) => setHeight(Math.min(MAX_H, Math.max(MIN_H, h))) })

  return (
    <figure className="visual" style={{ margin: '10px 0 4px' }}>
      <iframe
        ref={ref}
        src={src(visual.id, nonce)}
        title={visual.title}
        sandbox="allow-scripts"
        loading="lazy"
        style={{ height, display: 'block', width: '100%', border: 0, background: color.benchVoid }}
      />
      <figcaption
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          marginTop: 4,
          fontFamily: type.mono,
          fontSize: type.size.xs,
          color: color.inkMuted,
        }}
      >
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {visual.title}
        </span>
        <button className="visual-btn" onClick={() => setNonce((n) => n + 1)} title="Restart" aria-label="Restart visual">
          <RotateCw size={13} strokeWidth={1.75} />
        </button>
        <button className="visual-btn" onClick={() => setFull(true)} title="Full screen" aria-label="Open full screen">
          <Maximize2 size={13} strokeWidth={1.75} />
        </button>
      </figcaption>
      {full && <Fullscreen visual={visual} onClose={() => setFull(false)} />}
    </figure>
  )
}

