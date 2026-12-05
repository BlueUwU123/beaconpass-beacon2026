/**
 * Opens the rear camera inside `host` and resolves with the first QR payload that `accept`
 * allows. Other codes call `onReject` (once per payload every 4 s, the toast's lifetime) and scanning continues,
 * so pointing at the wrong QR doesn't shut the camera.
 */
export function scanQr(
  host: HTMLElement,
  opts: { accept?: (data: string) => boolean; onReject?: (data: string) => void } = {},
): { result: Promise<string>; stop: () => void } {
  const rejected = new Map<string, number>()
  const video = document.createElement('video')
  video.setAttribute('playsinline', 'true')
  video.muted = true
  video.className = 'scan-video'
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  host.replaceChildren(video)

  let stream: MediaStream | null = null
  let raf = 0
  let done = false
  const stop = () => {
    done = true
    cancelAnimationFrame(raf)
    stream?.getTracks().forEach((t) => t.stop())
  }

  const result = new Promise<string>((resolve, reject) => {
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      } catch {
        throw new Error('無法開啟相機：請允許這個網頁使用相機後重新整理；仍不行的話，可改貼簽到連結')
      }
      // stop() may have been called while waiting for camera permission.
      if (done) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      const { default: jsQR } = await import('jsqr')
      if (done) return
      video.srcObject = stream
      await video.play()
      const tick = () => {
        if (done) return
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth
          canvas.height = video.videoHeight
          ctx.drawImage(video, 0, 0)
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
          if (code?.data) {
            if (!opts.accept || opts.accept(code.data)) {
              stop()
              resolve(code.data)
              return
            }
            const now = Date.now()
            if ((rejected.get(code.data) ?? 0) < now - 4000) {
              rejected.set(code.data, now)
              opts.onReject?.(code.data)
            }
          }
        }
        raf = requestAnimationFrame(tick)
      }
      tick()
    })().catch((error) => {
      stop()
      reject(error)
    })
  })
  return { result, stop }
}

/**
 * Keeps the camera open and calls `onCode` for every distinct QR payload it sees
 * (the same payload is ignored for 3 s, since a code stays in view for many frames).
 * Used by the door device in strict mode, which scans attendees' answer codes hands-free.
 */
export function scanQrLoop(
  host: HTMLElement,
  onCode: (data: string) => void,
  onError: (e: Error) => void,
  opts: { facing?: 'user' | 'environment' } = {},
): { stop: () => void; health: () => { state: 'starting' | 'live' | 'frozen' | 'ended'; idleMs: number } } {
  let lastFrameAt = Date.now()
  let lastTime = -1
  let ended = false
  let started = false
  const video = document.createElement('video')
  video.setAttribute('playsinline', 'true')
  video.muted = true
  video.className = 'scan-video'
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  host.replaceChildren(video)

  let stream: MediaStream | null = null
  let timer = 0
  let done = false
  const recent = new Map<string, number>()
  const stop = () => {
    done = true
    clearTimeout(timer)
    stream?.getTracks().forEach((t) => t.stop())
  }

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: opts.facing ?? 'user', width: { ideal: 1280 } } })
    } catch {
      throw new Error('無法開啟鏡頭，請允許相機權限後重新整理')
    }
    if (done) return stream.getTracks().forEach((t) => t.stop())
    // The OS can take the camera away (another app/tab grabs it, the laptop sleeps): say so.
    stream.getVideoTracks().forEach((t) =>
      t.addEventListener('ended', () => {
        ended = true
        if (!done) onError(new Error('鏡頭中斷了（可能被其他程式或分頁佔用），請按「重新開啟鏡頭」'))
      }),
    )
    const { default: jsQR } = await import('jsqr')
    video.srcObject = stream
    await video.play()
    started = true
    lastFrameAt = Date.now()
    // requestVideoFrameCallback fires only when the camera delivers a new frame, so a stalled
    // camera shows up as "no frames" (currentTime keeps running on a live-but-stuck stream).
    const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }
    const hasRvfc = typeof v.requestVideoFrameCallback === 'function'
    if (hasRvfc) {
      const onFrame = () => {
        lastFrameAt = Date.now()
        if (!done) v.requestVideoFrameCallback!(onFrame)
      }
      v.requestVideoFrameCallback!(onFrame)
    }
    const tick = () => {
      if (done) return
      if (!hasRvfc && video.currentTime !== lastTime) {
        lastTime = video.currentTime
        lastFrameAt = Date.now()
      }
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        const scale = Math.min(1, 960 / video.videoWidth)
        canvas.width = Math.round(video.videoWidth * scale)
        canvas.height = Math.round(video.videoHeight * scale)
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
        const now = Date.now()
        if (code?.data && (recent.get(code.data) ?? 0) < now - 3000) {
          recent.set(code.data, now)
          onCode(code.data)
        }
      }
      timer = window.setTimeout(tick, 120) // ~8 scans/s keeps the laptop cool
    }
    tick()
  })().catch((e) => {
    stop()
    ended = true
    onError(e instanceof Error ? e : new Error(String(e)))
  })
  const health = () => {
    const idleMs = Date.now() - lastFrameAt
    const state = ended ? 'ended' : !started ? 'starting' : idleMs > 3000 ? 'frozen' : 'live'
    return { state, idleMs } as const
  }
  return { stop, health }
}
