export interface MusicKitAppConfig {
  name: string
  build: string
}

export interface MusicKitConfigureOptions {
  developerToken: string
  app: MusicKitAppConfig
}

export interface MusicKitQueueOptions {
  song?: string
  songs?: string[]
  startTime?: number
  startPlaying?: boolean
}

export interface MusicKitErrorEvent {
  errorCode?: string
  errorDescription?: string
  message?: string
}

export interface MusicKitInstance {
  isAuthorized: boolean
  musicUserToken?: string
  storefrontId?: string
  volume: number
  readonly currentPlaybackTime: number
  readonly currentPlaybackDuration?: number
  authorize(): Promise<string>
  unauthorize?(): Promise<void>
  setQueue(options: MusicKitQueueOptions): Promise<unknown>
  play(): Promise<void>
  pause(): Promise<void>
  stop?(): Promise<void>
  seekToTime(timeSeconds: number): Promise<void>
  addEventListener?(event: string, listener: (event: unknown) => void): void
  removeEventListener?(event: string, listener: (event: unknown) => void): void
}

export interface MusicKitNamespace {
  configure(options: MusicKitConfigureOptions): Promise<MusicKitInstance>
  getInstance(): MusicKitInstance
}
