import type { Media } from '@shared/contract'

export interface MediaPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Already in the post, in order. Shown as picked. */
  selected: Media[]
  /** The full new selection, in order. */
  onPick: (media: Media[]) => void
  max?: number
}

/** Dialog to pick from the library or upload new files. */
export function MediaPicker(_props: MediaPickerProps) {
  return null
}
