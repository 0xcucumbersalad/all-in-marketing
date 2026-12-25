import clsx from 'clsx'
import { Play } from 'lucide-react'
import type { Media } from '@shared/contract'

/** Fills its box. Give the parent a size. */
export function MediaThumb({ media, className }: { media: Pick<Media, 'kind' | 'url' | 'alt' | 'filename'>; className?: string }) {
  return (
    <span className={clsx('relative block size-full overflow-hidden bg-sunken', className)}>
      {media.kind === 'image' ? (
        <img src={media.url} alt={media.alt || media.filename} loading="lazy" decoding="async" className="size-full object-cover" />
      ) : (
        <>
          <video src={`${media.url}#t=0.1`} preload="metadata" muted playsInline aria-label={media.alt || media.filename} className="size-full object-cover" />
          <span className="absolute bottom-1 left-1 flex rounded-slab bg-ink/80 p-0.5 text-white">
            <Play size={11} fill="currentColor" aria-hidden />
          </span>
        </>
      )}
    </span>
  )
}
