import { useEffect, useState } from 'react'

// Where chat visuals sit in a turn: above the answer (default) or below it.
// Saved with the app settings; the chat follows a change made in Settings at once.
export type VisualPlacement = 'above' | 'below'

const EVENT = 'ohmen:visual-placement'
let current: VisualPlacement = 'above'
let loaded: Promise<VisualPlacement> | null = null

function load(): Promise<VisualPlacement> {
  loaded ??= window.pcb
    .getSettings()
    .then((s) => (current = s.visualPlacement === 'below' ? 'below' : 'above'))
    .catch(() => current)
  return loaded
}

export function setVisualPlacement(next: VisualPlacement): void {
  current = next
  window.dispatchEvent(new CustomEvent(EVENT))
  window.pcb.setSettings({ visualPlacement: next }).catch(() => {})
}

export function useVisualPlacement(): VisualPlacement {
  const [value, setValue] = useState(current)
  useEffect(() => {
    let alive = true
    load().then((v) => alive && setValue(v))
    const on = () => setValue(current)
    window.addEventListener(EVENT, on)
    return () => {
      alive = false
      window.removeEventListener(EVENT, on)
    }
  }, [])
  return value
}
