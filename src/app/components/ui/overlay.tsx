import clsx from 'clsx'
import { type LucideIcon, X } from 'lucide-react'
import { AlertDialog, Dialog as RadixDialog, DropdownMenu, Popover as RadixPopover } from 'radix-ui'
import { type ComponentProps, createContext, type ReactNode, useCallback, useContext, useRef, useState } from 'react'
import { Button, IconButton } from './button'

const scrim = 'fade-in fixed inset-0 z-40 bg-ink/45'
const box =
  'fade-in fixed z-50 flex max-h-[92dvh] flex-col bg-surface shadow-float focus:outline-none max-sm:inset-x-0 max-sm:bottom-0 max-sm:rounded-t-panel sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-panel'

/**
 * Radix gives focus back to its own trigger. Ours open from code and have
 * none, so this remembers what had focus and returns to it.
 */
function useReturnFocus() {
  const opener = useRef<Element | null>(null)
  return {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus()
    },
  }
}

/** A sheet from the bottom on phones, a centred box elsewhere. Put actions in `footer`. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  footer,
  size = 'md',
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: ReactNode
  footer?: ReactNode
  size?: 'md' | 'lg'
  children?: ReactNode
}) {
  const returnFocus = useReturnFocus()
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className={scrim} />
        <RadixDialog.Content
          {...returnFocus}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={clsx(box, size === 'lg' ? 'sm:w-[min(56rem,94vw)]' : 'sm:w-[min(30rem,94vw)]')}
        >
          <div className="flex items-start gap-4 px-5 pt-4 pb-3">
            <div className="min-w-0 flex-1">
              <RadixDialog.Title className="text-lg font-semibold">{title}</RadixDialog.Title>
              {description ? <RadixDialog.Description className="mt-1 text-muted">{description}</RadixDialog.Description> : null}
            </div>
            <RadixDialog.Close asChild>
              <IconButton icon={X} label="Close" size="sm" className="-mr-1.5" />
            </RadixDialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div> : null}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

interface ConfirmRequest {
  title: string
  /** What will happen, and what cannot be undone. */
  body: ReactNode
  /** The verb, such as "Delete post". */
  action: string
  danger?: boolean
}

const ConfirmContext = createContext<(request: ConfirmRequest) => Promise<boolean>>(async () => false)

/** `const confirm = useConfirm(); if (await confirm({ title, body, action, danger: true })) …` */
export const useConfirm = () => useContext(ConfirmContext)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<ConfirmRequest | null>(null)
  const [open, setOpen] = useState(false)
  const settle = useRef<(answer: boolean) => void>(() => {})
  const returnFocus = useReturnFocus()

  const confirm = useCallback((next: ConfirmRequest) => {
    settle.current(false)
    setRequest(next)
    setOpen(true)
    return new Promise<boolean>((resolve) => {
      settle.current = resolve
    })
  }, [])
  const close = (answer: boolean) => {
    settle.current(answer)
    setOpen(false)
  }

  return (
    <ConfirmContext value={confirm}>
      {children}
      <AlertDialog.Root open={open} onOpenChange={(next) => !next && close(false)}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={scrim} />
          <AlertDialog.Content {...returnFocus} className={clsx(box, 'gap-2 p-5 sm:w-[min(26rem,94vw)]')}>
            <AlertDialog.Title className="text-lg font-semibold">{request?.title}</AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="text-muted">{request?.body}</div>
            </AlertDialog.Description>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button>Cancel</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild onClick={() => close(true)}>
                <Button variant={request?.danger ? 'danger' : 'primary'}>{request?.action}</Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ConfirmContext>
  )
}

const floating = 'fade-in z-50 rounded-control border border-line bg-surface shadow-float'

export function Popover({ trigger, children, className, ...props }: { trigger: ReactNode } & ComponentProps<typeof RadixPopover.Content>) {
  return (
    <RadixPopover.Root>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content sideOffset={6} collisionPadding={10} className={clsx(floating, 'p-4', className)} {...props}>
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  )
}

export interface MenuItem {
  label: string
  icon?: LucideIcon
  onSelect: () => void
  danger?: boolean
  disabled?: boolean
}

export function Menu({ trigger, items, align = 'end' }: { trigger: ReactNode; items: MenuItem[]; align?: 'start' | 'end' }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align={align} sideOffset={4} collisionPadding={10} className={clsx(floating, 'min-w-44 py-1')}>
          {items.map(({ label, icon: Icon, onSelect, danger, disabled }) => (
            <DropdownMenu.Item
              key={label}
              disabled={disabled}
              onSelect={onSelect}
              className={clsx(
                'flex h-8 cursor-pointer select-none items-center gap-2 px-3 outline-none data-highlighted:bg-sunken data-disabled:cursor-not-allowed data-disabled:text-muted pointer-coarse:h-11',
                danger && 'text-brick',
              )}
            >
              {Icon ? <Icon size={15} aria-hidden /> : null}
              {label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
