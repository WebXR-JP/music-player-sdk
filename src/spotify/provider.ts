import { probeEmeSupport, type EmeKeySystemSupport } from '../eme.js'
import { bindFetch } from '../internal/fetch.js'
import { extractSpotifyTrackId, normalizeIsrc } from '../track.js'
import type { MusicProvider, ProviderAvailability, TrackRef } from '../types.js'
import { loadSpotifySdk } from './script-loader.js'
import type {
  SpotifyPlayerInstance,
  SpotifySdkNamespace,
  SpotifyWebPlaybackError,
} from './types.js'

const SPOTIFY_API_BASE = 'https://api.spotify.com/v1'

export interface SpotifyProviderOptions {
  /** Returns a valid Spotify OAuth access token (host manages refresh/storage). */
  getAccessToken: () => Promise<string>
  /** Optional host callback invoked when `authorize()` is called. */
  onAuthorize?: () => Promise<void>
  /** Player name registered in Spotify Connect device list. Default: `'XRift Music Player'`. */
  playerName?: string
  /** Timeout (ms) for `player.connect()` + `ready` event. Guards against dev-mode hangs. Default: 15000. */
  connectTimeoutMs?: number
  /** Retry delays (ms) when `PUT /me/player/play` returns 404 right after device ready. Default: `[500, 1000, 1500]`. */
  playRetryDelaysMs?: number[]
  /** Whether `isAvailable()` verifies Spotify Premium via `GET /v1/me`. Default: `true`. */
  checkPremiumAccount?: boolean
  /** Optional custom SDK loader (useful for testing). */
  loadSdk?: () => Promise<SpotifySdkNamespace>
  /** Optional custom EME probe (useful for testing). */
  probeEme?: () => Promise<EmeKeySystemSupport>
  /** Optional custom fetch implementation (useful for testing). */
  fetch?: typeof fetch
}

interface SpotifyMeResponse {
  product?: string
}

interface SpotifySearchResponse {
  tracks?: {
    items?: Array<{
      id?: string
    }>
  }
}

const DEFAULT_PLAY_RETRY_DELAYS_MS = [500, 1000, 1500]

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * MusicProvider adapter for the Spotify Web Playback SDK and Spotify Web API.
 */
export class SpotifyProvider implements MusicProvider {
  readonly id = 'spotify' as const

  private readonly getAccessToken: () => Promise<string>
  private readonly onAuthorize: (() => Promise<void>) | undefined
  private readonly playerName: string
  private readonly connectTimeoutMs: number
  private readonly playRetryDelaysMs: readonly number[]
  private readonly checkPremiumAccount: boolean
  private readonly loadSdk: () => Promise<SpotifySdkNamespace>
  private readonly probeEme: () => Promise<EmeKeySystemSupport>
  private readonly fetchFn: typeof fetch

  private player: SpotifyPlayerInstance | null = null
  private deviceId: string | null = null
  private volume = 0.8
  private connectPromise: Promise<string> | null = null
  private readonly errorListeners = new Set<(error: Error) => void>()

  constructor(options: SpotifyProviderOptions) {
    this.getAccessToken = options.getAccessToken
    this.onAuthorize = options.onAuthorize
    this.playerName = options.playerName ?? 'XRift Music Player'
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15000
    this.playRetryDelaysMs = options.playRetryDelaysMs ?? DEFAULT_PLAY_RETRY_DELAYS_MS
    this.checkPremiumAccount = options.checkPremiumAccount ?? true
    this.loadSdk = options.loadSdk ?? (() => loadSpotifySdk())
    this.probeEme = options.probeEme ?? (() => probeEmeSupport())
    this.fetchFn = bindFetch(options.fetch)
  }

  private emitError(message: string): void {
    const err = new Error(message)
    for (const listener of this.errorListeners) {
      listener(err)
    }
  }

  onError(listener: (error: Error) => void): () => void {
    this.errorListeners.add(listener)
    return () => {
      this.errorListeners.delete(listener)
    }
  }

  /** Connects the Web Playback SDK device and returns its `device_id`. */
  connect(): Promise<string> {
    return this.ensureConnected()
  }

  async authorize(): Promise<void> {
    if (this.onAuthorize) {
      await this.onAuthorize()
    }
    await this.ensureConnected()
  }

  async activate(): Promise<void> {
    if (this.player) {
      await this.player.activateElement?.()
      return
    }
    const player = await this.ensurePlayerCreated()
    await player.activateElement?.()
    void this.ensureConnected().catch(() => {})
  }

  async isAvailable(): Promise<ProviderAvailability> {
    const eme = await this.probeEme().catch(() => ({
      widevine: false,
      fairplay: false,
      playready: false,
      anySupported: false,
      secureContext: false,
    }))
    const emeSupported = eme.widevine

    let token: string
    try {
      token = await this.getAccessToken()
    } catch (error) {
      return {
        available: false,
        authorized: false,
        emeSupported,
        playbackMode: 'none',
        reason: error instanceof Error ? error.message : 'Spotify access token unavailable',
      }
    }

    if (!token || token.trim().length === 0) {
      return {
        available: false,
        authorized: false,
        emeSupported,
        playbackMode: 'none',
        reason: 'Spotify access token is empty',
      }
    }

    if (this.checkPremiumAccount) {
      try {
        const res = await this.fetchFn(`${SPOTIFY_API_BASE}/me`, {
          headers: { Authorization: `Bearer ${token}` },
        })
        if (res.status === 401) {
          return {
            available: false,
            authorized: false,
            emeSupported,
            playbackMode: 'none',
            reason: 'Spotify token unauthorized (401)',
          }
        }
        if (res.status === 403) {
          return {
            available: false,
            authorized: true,
            emeSupported,
            playbackMode: 'none',
            reason: 'Spotify account forbidden or not in Development Mode allowlist (403)',
          }
        }
        if (res.ok) {
          const me = (await res.json()) as SpotifyMeResponse
          if (me.product && me.product !== 'premium') {
            return {
              available: false,
              authorized: true,
              emeSupported,
              playbackMode: 'none',
              reason: `Spotify Premium required (account product: ${me.product})`,
            }
          }
        }
      } catch {
        // Network error during profile probe should not falsely mark EME-capable sessions unavailable.
      }
    }

    if (!emeSupported) {
      return {
        available: false,
        authorized: true,
        emeSupported: false,
        playbackMode: 'none',
        reason: 'Widevine EME is not supported in this browser',
      }
    }

    return {
      available: true,
      authorized: true,
      emeSupported: true,
      playbackMode: 'full',
    }
  }

  async resolve(track: TrackRef): Promise<string | null> {
    if (track.providerIds?.spotify) {
      return track.providerIds.spotify
    }

    if (track.sourceUrl) {
      const fromUrl = extractSpotifyTrackId(track.sourceUrl)
      if (fromUrl) return fromUrl
    }

    const isrc = track.isrc ? normalizeIsrc(track.isrc) : null
    if (!isrc) return null

    const token = await this.getAccessToken()
    const query = encodeURIComponent(`isrc:${isrc}`)
    const response = await this.fetchFn(
      `${SPOTIFY_API_BASE}/search?q=${query}&type=track&limit=1`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    )

    if (!response.ok) {
      throw new Error(`Spotify ISRC search failed (${response.status} ${response.statusText})`)
    }

    const data = (await response.json()) as SpotifySearchResponse
    const trackId = data.tracks?.items?.[0]?.id
    return typeof trackId === 'string' && trackId.length > 0 ? trackId : null
  }

  async play(providerTrackId: string, positionMs: number): Promise<void> {
    const deviceId = await this.ensureConnected()
    const token = await this.getAccessToken()
    const startMs = Math.max(0, Math.round(Number.isFinite(positionMs) ? positionMs : 0))
    const playUrl = `${SPOTIFY_API_BASE}/me/player/play?device_id=${encodeURIComponent(deviceId)}`
    const body = JSON.stringify({
      uris: [`spotify:track:${providerTrackId}`],
      position_ms: startMs,
    })

    for (let attempt = 0; attempt <= this.playRetryDelaysMs.length; attempt++) {
      const response = await this.fetchFn(playUrl, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body,
      })

      if (response.ok) return

      const delayMs = this.playRetryDelaysMs[attempt]
      if (response.status === 404 && delayMs !== undefined) {
        if (attempt === 0) {
          await this.fetchFn(`${SPOTIFY_API_BASE}/me/player`, {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              device_ids: [deviceId],
              play: false,
            }),
          }).catch(() => {})
        }
        await sleepMs(delayMs)
        continue
      }

      const detail = await response.text().catch(() => '')
      throw new Error(
        `Spotify play failed (${response.status}): ${detail || response.statusText}`,
      )
    }
  }

  async pause(): Promise<void> {
    if (!this.player) return
    const state = await this.player.getCurrentState().catch(() => null)
    if (!state || state.paused) return
    await this.player.pause()
  }

  async resume(): Promise<void> {
    const player = await this.ensurePlayerCreated()
    await player.resume()
  }

  async seek(positionMs: number): Promise<void> {
    const player = await this.ensurePlayerCreated()
    const clamped = Math.max(0, Math.round(Number.isFinite(positionMs) ? positionMs : 0))
    await player.seek(clamped)
  }

  async getPositionMs(): Promise<number> {
    if (!this.player) return 0
    const state = await this.player.getCurrentState()
    if (!state) return 0
    return Math.max(0, state.position)
  }

  async setVolume(volume: number): Promise<void> {
    if (!Number.isFinite(volume)) return
    this.volume = Math.min(1, Math.max(0, volume))
    if (this.player) {
      await this.player.setVolume(this.volume)
    }
  }

  async dispose(): Promise<void> {
    this.connectPromise = null
    this.deviceId = null
    if (this.player) {
      this.player.disconnect()
      this.player = null
    }
    this.errorListeners.clear()
  }

  private async ensurePlayerCreated(): Promise<SpotifyPlayerInstance> {
    if (this.player) return this.player

    const sdk = await this.loadSdk()
    const player = new sdk.Player({
      name: this.playerName,
      volume: this.volume,
      getOAuthToken: (cb) => {
        this.getAccessToken()
          .then((token) => cb(token))
          .catch((error) => {
            this.emitError(error instanceof Error ? error.message : 'Failed to acquire Spotify token')
          })
      },
    })

    player.addListener('not_ready', () => {
      this.deviceId = null
    })
    player.addListener('playback_error', (err) => {
      this.emitError(`Spotify playback error: ${err.message}`)
    })
    player.addListener('initialization_error', (err) => {
      this.emitError(`Spotify initialization error: ${err.message}`)
    })
    player.addListener('authentication_error', (err) => {
      this.emitError(`Spotify authentication error: ${err.message}`)
    })
    player.addListener('account_error', (err) => {
      this.emitError(`Spotify account error: ${err.message}`)
    })
    player.addListener('autoplay_failed', () => {
      this.emitError('Spotify autoplay failed: user gesture (activateElement) required')
    })

    this.player = player
    return player
  }

  private async ensureConnected(): Promise<string> {
    if (this.deviceId && this.player) {
      return this.deviceId
    }
    if (this.connectPromise) {
      return this.connectPromise
    }

    this.connectPromise = this.connectInternal().finally(() => {
      this.connectPromise = null
    })
    return this.connectPromise
  }

  private async connectInternal(): Promise<string> {
    const player = await this.ensurePlayerCreated()

    return new Promise<string>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | null = null

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        player.removeListener('ready', onReady)
        player.removeListener('initialization_error', onInitError)
        player.removeListener('authentication_error', onAuthError)
        player.removeListener('account_error', onAccountError)
      }

      const fail = (message: string) => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error(message))
      }

      const onReady = ({ device_id }: { device_id: string }) => {
        if (settled) return
        settled = true
        cleanup()
        this.deviceId = device_id
        resolve(device_id)
      }

      const onInitError = (err: SpotifyWebPlaybackError) =>
        fail(`Spotify initialization error: ${err.message}`)
      const onAuthError = (err: SpotifyWebPlaybackError) =>
        fail(`Spotify authentication error: ${err.message}`)
      const onAccountError = (err: SpotifyWebPlaybackError) =>
        fail(`Spotify account error: ${err.message}`)

      player.addListener('ready', onReady)
      player.addListener('initialization_error', onInitError)
      player.addListener('authentication_error', onAuthError)
      player.addListener('account_error', onAccountError)

      timer = setTimeout(() => {
        fail(`Spotify player.connect() timed out after ${this.connectTimeoutMs}ms`)
      }, this.connectTimeoutMs)

      player
        .connect()
        .then((connected) => {
          if (!connected) {
            fail('Spotify player.connect() returned false')
          }
        })
        .catch((error) => {
          fail(error instanceof Error ? error.message : String(error))
        })
    })
  }
}
