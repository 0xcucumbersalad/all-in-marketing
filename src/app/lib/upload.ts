import type { Media } from '@shared/contract'

export interface UploadOptions {
  /** 0 to 1. */
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** Prepares a file (images become JPEG), uploads it in parts, and resolves once it is ready to use. */
export async function uploadFile(_file: File, _options: UploadOptions = {}): Promise<Media> {
  throw new Error('Not built yet.')
}
