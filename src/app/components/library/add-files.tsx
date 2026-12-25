import { Plus } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, type ButtonProps } from '@/components/ui/button'
import { ACCEPTED_FILES } from '@/lib/upload'

interface AddFilesProps {
  onFiles: (files: File[]) => void
}

/** Opens the device's own file picker. */
export function AddFilesButton({ onFiles, ...button }: AddFilesProps & Omit<ButtonProps, 'onClick' | 'icon' | 'children'>) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPTED_FILES}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          // So that picking the same file again counts as a change.
          event.target.value = ''
          if (files.length > 0) onFiles(files)
        }}
      />
      <Button icon={Plus} onClick={() => input.current?.click()} {...button}>
        Add files
      </Button>
    </>
  )
}

/**
 * While mounted, takes files dropped or pasted anywhere in the window, before
 * anything underneath sees them. Shows `label` over the page during a drag.
 */
export function FileDropArea({ onFiles, label }: AddFilesProps & { label: string }) {
  const [dragging, setDragging] = useState(false)
  const receive = useEffectEvent(onFiles)

  useEffect(() => {
    // Dragging a picture that is already on the page also reports files.
    let fromPage = false
    const hasFiles = (event: DragEvent) => !fromPage && Boolean(event.dataTransfer?.types.includes('Files'))

    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer!.dropEffect = 'copy'
      setDragging(true)
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      setDragging(false)
      const files = [...event.dataTransfer!.files]
      if (files.length > 0) receive(files)
    }
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setDragging(false)
    }
    const onPaste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])]
      const typing = (event.target as Element).closest?.('input, textarea, [contenteditable]')
      // Text copied from a document can carry a picture of itself. In a text box, the text is what was meant.
      if (files.length === 0 || (typing && event.clipboardData!.types.includes('text/plain'))) return
      event.preventDefault()
      event.stopPropagation()
      receive(files.map(nameScreenshot))
    }
    const onDragStart = () => {
      fromPage = true
    }
    const onDragEnd = () => {
      fromPage = false
    }

    const stop = new AbortController()
    const options = { capture: true, signal: stop.signal }
    window.addEventListener('dragenter', onDragOver, options)
    window.addEventListener('dragover', onDragOver, options)
    window.addEventListener('dragleave', onDragLeave, options)
    window.addEventListener('drop', onDrop, options)
    window.addEventListener('dragstart', onDragStart, options)
    window.addEventListener('dragend', onDragEnd, options)
    window.addEventListener('paste', onPaste, options)
    return () => stop.abort()
  }, [])

  if (!dragging) return null
  return createPortal(
    <div aria-hidden className="pointer-events-none fixed inset-0 z-60 flex items-center justify-center border-4 border-pine bg-surface/90 text-xl font-semibold">
      {label}
    </div>,
    document.body,
  )
}

/** Browsers call every pasted picture image.png. */
function nameScreenshot(file: File): File {
  if (file.name !== 'image.png') return file
  const stamp = new Date().toLocaleString('sv').replace(' ', ' at ').replaceAll(':', '.')
  return new File([file], `Pasted ${stamp}.png`, { type: file.type })
}
