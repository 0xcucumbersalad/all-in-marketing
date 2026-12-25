export interface VideoDetails {
  width: number | null
  height: number | null
  durationMs: number | null
}

const unknown: VideoDetails = { width: null, height: null, durationMs: null }

/** Size and length as the browser reports them. Null where it cannot tell, such as for a codec it does not have. */
export function readVideo(file: Blob, signal?: AbortSignal): Promise<VideoDetails> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  return new Promise<VideoDetails>((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    video.onloadedmetadata = () => {
      const { videoWidth: width, videoHeight: height, duration } = video
      resolve({
        width: width || null,
        height: height || null,
        durationMs: Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.round(duration * 1000)) : null,
      })
    }
    video.onerror = () => resolve(unknown)
    setTimeout(() => resolve(unknown), 15_000)
    video.preload = 'metadata'
    video.muted = true
    video.src = url
  }).finally(() => {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  })
}
