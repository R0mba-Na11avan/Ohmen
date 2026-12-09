import { color } from '../theme'

// A bare icon button for canvas toolbars (diagram, footprint viewer).
export function IconButton({
  label,
  onClick,
  active,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 5,
        border: 0,
        background: 'transparent',
        color: active ? color.copperBright : color.inkSecondary,
      }}
    >
      {children}
    </button>
  )
}
