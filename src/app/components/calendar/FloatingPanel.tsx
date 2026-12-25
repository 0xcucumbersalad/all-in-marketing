import { X } from 'lucide-react'
import { Popover } from 'radix-ui'
import type { ReactNode } from 'react'
import { IconButton } from '@/components/ui/button'
import { Dialog } from '@/components/ui/overlay'

interface FloatingPanelProps {
  title: string
  /** What it points at. Not used on phones, where it is a sheet. */
  anchor: Element | null
  sheet: boolean
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}

/** Beside the slab it belongs to, or a sheet from the bottom on phones. */
export function FloatingPanel({ title, anchor, sheet, onClose, footer, children }: FloatingPanelProps) {
  if (sheet) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()} title={title} footer={footer}>
        {children}
      </Dialog>
    )
  }
  return (
    <Popover.Root open onOpenChange={(open) => !open && onClose()}>
      <Popover.Anchor virtualRef={{ current: anchor ?? document.body }} />
      <Popover.Portal>
        <Popover.Content
          aria-label={title}
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          // Pressing the slab again closes it, rather than closing and opening.
          onInteractOutside={(event) => anchor?.contains(event.target as Node) && event.preventDefault()}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (anchor?.isConnected && document.activeElement === document.body) (anchor as HTMLElement).focus()
          }}
          className="fade-in z-35 flex max-h-(--radix-popover-content-available-height) w-96 flex-col rounded-panel border border-line bg-surface shadow-float focus:outline-none"
        >
          <div className="flex items-center gap-4 pt-3 pr-3 pb-2 pl-4">
            <h2 className="min-w-0 flex-1 text-lg font-semibold">{title}</h2>
            <Popover.Close asChild>
              <IconButton icon={X} label="Close" size="sm" />
            </Popover.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
          {footer ? <div className="flex border-t border-line px-4 py-3">{footer}</div> : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
