// Runs on both sides: the app names a file's type from its content before
// uploading, and the Worker checks the stored bytes with the same rules.

/** How much of the start of a file `sniffType` needs. */
export const SNIFF_BYTES = 32

export type SniffedType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/gif'
  | 'image/heic'
  | 'image/avif'
  | 'video/mp4'
  | 'video/quicktime'

/** What a file really is, whatever its name or declared type says. Null when it is none of these. */
export function sniffType(bytes: Uint8Array): SniffedType | null {
  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp'
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return 'image/gif'

  const box = text(4, 8)
  if (box === 'ftyp') return typeOfBrand(text(8, 12))
  // QuickTime files from before the `ftyp` box existed.
  if (['moov', 'mdat', 'wide', 'pnot'].includes(box)) return 'video/quicktime'
  return null
}

const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']
const OTHER_BRANDS = ['M4A ', 'M4B ', 'M4P ', 'crx ', 'jp2 ', 'jpx ']

/** Photos and audio share MP4's container. Cameras invent video brands, so anything not known to be something else is MP4. */
function typeOfBrand(brand: string): SniffedType | null {
  if (brand === 'qt  ') return 'video/quicktime'
  if (HEIC_BRANDS.includes(brand)) return 'image/heic'
  if (brand === 'avif' || brand === 'avis') return 'image/avif'
  if (OTHER_BRANDS.includes(brand)) return null
  return 'video/mp4'
}
