import clsx from 'clsx'
import { Check, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

/** A value to paste somewhere else. `label` says what it is, for screen readers. */
export function CopyValue({ value, label, className }: { value: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2_000)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      toast.error('The browser did not allow copying. Select the text and copy it yourself.')
    }
  }
  return (
    <span className={clsx('flex w-fit max-w-full items-center gap-2 rounded-control bg-sunken py-1 pr-1 pl-2.5', className)}>
      <code className="min-w-0 text-sm wrap-anywhere select-all">{value}</code>
      <Button size="sm" icon={copied ? Check : Copy} onClick={() => void copy()} aria-label={copied ? `Copied ${label}` : `Copy ${label}`}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </span>
  )
}
