import { PLATFORMS } from '@shared/platforms'

/** Longest side of a stored image. No platform shows more. */
const MAX_SIDE = 2160
/** Every image fits every platform, so nobody has to think about it. Bluesky is the strictest. */
const MAX_BYTES = Math.min(...Object.values(PLATFORMS).map((platform) => platform.media.maxImageBytes))
const QUALITIES = [0.92, 0.85, 0.78, 0.7]

export interface JpegImage {
  blob: Blob
  width: number
  height: number
}

/**
 * Re-encodes an image as a JPEG that every platform accepts: turned the right
 * way up, on white where it was see-through, and small enough. Drawing it
 * afresh also leaves behind everything the camera wrote into the file, such as
 * where the photo was taken. Null when this browser cannot open the image.
 */
export async function toJpeg(file: Blob, signal?: AbortSignal): Promise<JpegImage | null> {
  const url = URL.createObjectURL(file)
  try {
    const image = await load(url)
    if (!image) return null
    return await fitInto(MAX_BYTES, image.naturalWidth, image.naturalHeight, (width, height) => {
      const canvas = draw(image, width, height)
      return (quality) => encode(canvas, quality)
    }, signal)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Resolves once the size is known. Browsers apply the EXIF rotation to it and to what is drawn from it. */
function load(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null)
    image.onerror = () => resolve(null)
    image.src = url
  })
}

function draw(image: HTMLImageElement, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser is out of memory for images. Close some tabs and try again.')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, width, height)
  return canvas
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const done = (blob: Blob | null) => (blob ? resolve(blob) : reject(new Error('This browser could not save the image as JPEG. Try another browser.')))
    canvas.toBlob(done, 'image/jpeg', quality)
  })
}

type Encoder = (quality: number) => Promise<Blob>

/** Lowers the quality first, because that is harder to see, and only then the size. */
export async function fitInto(maxBytes: number, fullWidth: number, fullHeight: number, render: (width: number, height: number) => Encoder, signal?: AbortSignal): Promise<JpegImage> {
  let scale = Math.min(1, MAX_SIDE / Math.max(fullWidth, fullHeight))
  for (;;) {
    const width = Math.max(1, Math.round(fullWidth * scale))
    const height = Math.max(1, Math.round(fullHeight * scale))
    const encodeAt = render(width, height)
    for (const quality of QUALITIES) {
      signal?.throwIfAborted()
      const blob = await encodeAt(quality)
      if (blob.size < maxBytes) return { blob, width, height }
    }
    scale *= 0.85
  }
}
