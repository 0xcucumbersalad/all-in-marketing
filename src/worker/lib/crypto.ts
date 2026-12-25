import { Buffer } from 'node:buffer'

const VERSION = 'v1'

async function importKey(secret: string): Promise<CryptoKey> {
  const raw = Buffer.from(secret, 'base64')
  if (raw.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64 encoded.')
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

/**
 * Encrypts platform credentials for storage. `context` (the row's own id, or
 * its platform and external id) is authenticated, so ciphertext copied onto
 * another row does not decrypt.
 */
export async function encryptJson(value: unknown, secret: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    await importKey(secret),
    new TextEncoder().encode(JSON.stringify(value)),
  )
  return [VERSION, Buffer.from(iv).toString('base64'), Buffer.from(cipher).toString('base64')].join('.')
}

export async function decryptJson<T>(stored: string, secret: string, context: string): Promise<T> {
  const [version, iv, cipher] = stored.split('.')
  if (version !== VERSION || !iv || !cipher) throw new Error('Unrecognised ciphertext.')
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(iv, 'base64'), additionalData: new TextEncoder().encode(context) },
    await importKey(secret),
    Buffer.from(cipher, 'base64'),
  )
  return JSON.parse(new TextDecoder().decode(plain)) as T
}

/** Compares secrets without leaking where they differ. */
export async function secretsMatch(a: string, b: string): Promise<boolean> {
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
  const [left, right] = await Promise.all([digest(a), digest(b)])
  let difference = 0
  for (let i = 0; i < left.length; i++) difference |= left[i]! ^ right[i]!
  return difference === 0
}
