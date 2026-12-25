import clsx from 'clsx'
import { Check, ChevronDown } from 'lucide-react'
import { Checkbox as RadixCheckbox, Switch as RadixSwitch } from 'radix-ui'
import { type ComponentProps, createContext, type ReactNode, useContext, useId } from 'react'

const FieldContext = createContext<{ id: string; describedBy?: string; invalid: boolean } | null>(null)

/** Label, hint and error around one control. The control inside picks up its id and error state. */
export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  const id = useId()
  const noteId = `${id}-note`
  return (
    <div className={clsx('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <FieldContext value={{ id, describedBy: error || hint ? noteId : undefined, invalid: Boolean(error) }}>{children}</FieldContext>
      {error || hint ? (
        <p id={noteId} className={clsx('text-sm', error ? 'text-brick' : 'text-muted')}>
          {error || hint}
        </p>
      ) : null}
    </div>
  )
}

function useFieldProps() {
  const field = useContext(FieldContext)
  return field ? { id: field.id, 'aria-describedby': field.describedBy, 'aria-invalid': field.invalid || undefined } : {}
}

const control =
  'w-full rounded-control border border-line-strong bg-surface text-ink placeholder:text-muted/80 disabled:bg-sunken disabled:text-muted aria-invalid:border-brick'
// 16px on touch screens stops iOS from zooming in on focus.
const singleLine = 'h-9 px-2.5 pointer-coarse:h-11 pointer-coarse:text-lg'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input {...useFieldProps()} className={clsx(control, singleLine, className)} {...props} />
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea {...useFieldProps()} className={clsx(control, 'px-2.5 py-2 pointer-coarse:text-lg', className)} {...props} />
}

export function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <span className={clsx('relative inline-flex w-full', className)}>
      <select {...useFieldProps()} className={clsx(control, singleLine, 'appearance-none pr-8')} {...props}>
        {children}
      </select>
      <ChevronDown size={16} aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted" />
    </span>
  )
}

export function Checkbox({ className, ...props }: ComponentProps<typeof RadixCheckbox.Root>) {
  return (
    <RadixCheckbox.Root
      {...useFieldProps()}
      className={clsx(
        'inline-flex size-4.5 shrink-0 items-center justify-center rounded-slab border border-line-strong bg-surface data-[state=checked]:border-pine data-[state=checked]:bg-pine data-[state=checked]:text-white',
        className,
      )}
      {...props}
    >
      <RadixCheckbox.Indicator>
        <Check size={14} strokeWidth={3} aria-hidden />
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  )
}

export function Switch({ className, ...props }: ComponentProps<typeof RadixSwitch.Root>) {
  return (
    <RadixSwitch.Root
      {...useFieldProps()}
      className={clsx('inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-line-strong p-0.5 data-[state=checked]:bg-pine', className)}
      {...props}
    >
      <RadixSwitch.Thumb className="size-4 rounded-full bg-white transition-transform data-[state=checked]:translate-x-4" />
    </RadixSwitch.Root>
  )
}
