import type { SpotifySdkNamespace } from './types.js'

export const SPOTIFY_SDK_URL = 'https://sdk.scdn.co/spotify-player.js'

interface SpotifyGlobalWindow {
  Spotify?: SpotifySdkNamespace
  onSpotifyWebPlaybackSDKReady?: () => void
}

let pendingSdkPromise: Promise<SpotifySdkNamespace> | null = null

/**
 * Loads the Spotify Web Playback SDK script idempotently and resolves with `window.Spotify`.
 */
export function loadSpotifySdk(timeoutMs = 15000): Promise<SpotifySdkNamespace> {
  const g = globalThis as unknown as SpotifyGlobalWindow

  if (g.Spotify) {
    return Promise.resolve(g.Spotify)
  }

  if (pendingSdkPromise) {
    return pendingSdkPromise
  }

  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Spotify Web Playback SDK requires a browser DOM environment'))
  }

  pendingSdkPromise = new Promise<SpotifySdkNamespace>((resolve, reject) => {
    let settled = false
    const previousReady = g.onSpotifyWebPlaybackSDKReady

    const cleanup = () => {
      clearTimeout(timer)
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      pendingSdkPromise = null
      reject(new Error(`Timed out waiting for Spotify Web Playback SDK after ${timeoutMs}ms`))
    }, timeoutMs)

    g.onSpotifyWebPlaybackSDKReady = () => {
      previousReady?.()
      if (settled) return
      settled = true
      cleanup()
      if (g.Spotify) {
        resolve(g.Spotify)
      } else {
        pendingSdkPromise = null
        reject(new Error('Spotify SDK ready callback fired but window.Spotify is undefined'))
      }
    }

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SPOTIFY_SDK_URL}"]`)
    if (!existing) {
      const script = document.createElement('script')
      script.src = SPOTIFY_SDK_URL
      script.async = true
      script.onerror = () => {
        if (settled) return
        settled = true
        cleanup()
        pendingSdkPromise = null
        reject(new Error(`Failed to load Spotify Web Playback SDK from ${SPOTIFY_SDK_URL}`))
      }
      document.head.appendChild(script)
    }
  })

  return pendingSdkPromise
}
