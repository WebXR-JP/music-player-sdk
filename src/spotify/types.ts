export interface SpotifyWebPlaybackError {
  message: string
}

export interface SpotifyWebPlaybackReadyEvent {
  device_id: string
}

export interface SpotifyWebPlaybackState {
  paused: boolean
  position: number
  duration: number
  timestamp?: number
  track_window?: {
    current_track?: {
      id?: string | null
      uri?: string
      name?: string
    }
  }
}

export type SpotifyPlayerEventMap = {
  ready: SpotifyWebPlaybackReadyEvent
  not_ready: SpotifyWebPlaybackReadyEvent
  player_state_changed: SpotifyWebPlaybackState | null
  initialization_error: SpotifyWebPlaybackError
  authentication_error: SpotifyWebPlaybackError
  account_error: SpotifyWebPlaybackError
  playback_error: SpotifyWebPlaybackError
  autoplay_failed: unknown
}

export interface SpotifyPlayerInstance {
  connect(): Promise<boolean>
  disconnect(): void
  addListener<K extends keyof SpotifyPlayerEventMap>(
    event: K,
    listener: (payload: SpotifyPlayerEventMap[K]) => void,
  ): boolean
  removeListener<K extends keyof SpotifyPlayerEventMap>(
    event: K,
    listener?: (payload: SpotifyPlayerEventMap[K]) => void,
  ): boolean
  getCurrentState(): Promise<SpotifyWebPlaybackState | null>
  setName?(name: string): Promise<void>
  getVolume?(): Promise<number>
  setVolume(volume: number): Promise<void>
  pause(): Promise<void>
  resume(): Promise<void>
  togglePlay?(): Promise<void>
  seek(positionMs: number): Promise<void>
  activateElement?(): Promise<void>
}

export interface SpotifyPlayerConstructorOptions {
  name: string
  getOAuthToken: (cb: (token: string) => void) => void
  volume?: number
  enableMediaSession?: boolean
}

export interface SpotifySdkNamespace {
  Player: new (options: SpotifyPlayerConstructorOptions) => SpotifyPlayerInstance
}

export interface SpotifyTokenResponse {
  access_token: string
  token_type: string
  scope: string
  expires_in: number
  refresh_token?: string
}
