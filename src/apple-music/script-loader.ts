import type { MusicKitNamespace } from './types.js'

export const MUSICKIT_SDK_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'

interface MusicKitGlobalWindow {
  MusicKit?: MusicKitNamespace
}

let pendingMusicKitPromise: Promise<MusicKitNamespace> | null = null

/**
 * Loads the Apple MusicKit JS v3 script idempotently and resolves with `window.MusicKit`.
 */
export function loadMusicKitSdk(timeoutMs = 15000): Promise<MusicKitNamespace> {
  const g = globalThis as unknown as MusicKitGlobalWindow

  if (g.MusicKit) {
    return Promise.resolve(g.MusicKit)
  }

  if (pendingMusicKitPromise) {
    return pendingMusicKitPromise
  }

  if (typeof document === 'undefined') {
    return Promise.reject(new Error('MusicKit JS requires a browser DOM environment'))
  }

  pendingMusicKitPromise = new Promise<MusicKitNamespace>((resolve, reject) => {
    let settled = false

    const cleanup = () => {
      clearTimeout(timer)
      document.removeEventListener('musickitloaded', onLoaded)
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      pendingMusicKitPromise = null
      reject(new Error(`Timed out waiting for MusicKit JS after ${timeoutMs}ms`))
    }, timeoutMs)

    const onLoaded = () => {
      if (settled) return
      settled = true
      cleanup()
      if (g.MusicKit) {
        resolve(g.MusicKit)
      } else {
        pendingMusicKitPromise = null
        reject(new Error('musickitloaded fired but window.MusicKit is undefined'))
      }
    }

    document.addEventListener('musickitloaded', onLoaded)

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${MUSICKIT_SDK_URL}"]`)
    if (!existing) {
      const script = document.createElement('script')
      script.src = MUSICKIT_SDK_URL
      script.async = true
      script.onerror = () => {
        if (settled) return
        settled = true
        cleanup()
        pendingMusicKitPromise = null
        reject(new Error(`Failed to load MusicKit JS from ${MUSICKIT_SDK_URL}`))
      }
      document.head.appendChild(script)
    }
  })

  return pendingMusicKitPromise
}
