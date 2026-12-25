import clsx from 'clsx'
import type { LucideIcon } from 'lucide-react'
import { Slot } from 'radix-ui'
import type { ComponentProps, ReactNode } from 'react'
import { Spinner } from './feedback'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
type Size = 'sm' | 'md'

const variants: Record<Variant, string> = {
  primary: 'bg-pine text-white hover:bg-pine-deep disabled:bg-line-strong',
  secondary: 'bg-surface text-ink border border-line-strong hover:bg-sunken disabled:text-muted',
  ghost: 'text-ink hover:bg-ink/8 disabled:text-muted',
  danger: 'bg-brick text-white hover:bg-brick-deep disabled:bg-line-strong',
}
const sizes: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-sm pointer-coarse:h-10',
  md: 'h-9 px-3.5 text-base pointer-coarse:h-11',
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: Variant
  size?: Size
  icon?: LucideIcon
  /** Shows a spinner and blocks presses while keeping the button's width and label. */
  busy?: boolean
  /** Renders the only child (such as a Link) with the button's look. */
  asChild?: boolean
}

export function Button({ variant = 'secondary', size = 'md', icon: Icon, busy, asChild, className, children, disabled, ...props }: ButtonProps) {
  const classes = clsx(
    'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-semibold',
    variants[variant],
    sizes[size],
    className,
  )
  if (asChild) {
    return (
      <Slot.Root className={classes} {...props}>
        {children}
      </Slot.Root>
    )
  }
  return (
    <button type="button" className={classes} disabled={disabled || busy} aria-busy={busy || undefined} {...props}>
      {busy ? <Spinner /> : Icon ? <Icon size={16} aria-hidden /> : null}
      {children}
    </button>
  )
}

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
  icon: LucideIcon
  /** Read by screen readers and shown as the tooltip. */
  label: string
  variant?: Extract<Variant, 'secondary' | 'ghost'>
  size?: Size
}

export function IconButton({ icon: Icon, label, variant = 'ghost', size = 'md', className, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-control',
        variants[variant],
        size === 'sm' ? 'size-7 pointer-coarse:size-10' : 'size-9 pointer-coarse:size-11',
        className,
      )}
      {...props}
    >
      <Icon size={size === 'sm' ? 15 : 17} aria-hidden />
    </button>
  )
}

/** Two to four choices where one is always on, such as Week and Month. */
export function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: T
  onChange: (value: T) => void
  options: { value: T; label: ReactNode }[]
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-control border border-line-strong bg-surface p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={clsx(
            'h-7 rounded-slab px-2.5 text-sm font-semibold pointer-coarse:h-9',
            option.value === value ? 'bg-ink text-white' : 'text-muted hover:text-ink',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
