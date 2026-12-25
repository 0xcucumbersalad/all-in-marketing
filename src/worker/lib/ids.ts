const ALPHABET = '0123456789abcdefghijkmnpqrstuvwxyz'

/** Random id. 24 characters is about 122 bits, enough that a media URL cannot be guessed. */
export function newId(length = 24): string {
  let out = ''
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      // Drop the uneven tail of the byte range so every character is equally likely.
      if (byte < 238 && out.length < length) out += ALPHABET[byte % 34]
    }
  }
  return out
}
