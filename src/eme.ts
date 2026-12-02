/**
 * Summary of Encrypted Media Extensions (EME) DRM key-system support in the current browser.
 */
export interface EmeKeySystemSupport {
  widevine: boolean
  fairplay: boolean
  playready: boolean
  anySupported: boolean
  secureContext: boolean
}

/**
 * Minimal navigator-like shape accepted by {@link probeEmeSupport} for testability.
 */
export interface NavigatorLike {
  requestMediaKeySystemAccess?: (
    keySystem: string,
    supportedConfigurations: MediaKeySystemConfiguration[],
  ) => Promise<unknown>
}

const AUDIO_CAPABILITIES: MediaKeySystemMediaCapability[] = [
  { contentType: 'audio/mp4;codecs="mp4a.40.2"' },
]

const CENC_AUDIO_CONFIG: MediaKeySystemConfiguration[] = [
  {
    initDataTypes: ['cenc'],
    audioCapabilities: AUDIO_CAPABILITIES,
  },
]

const FAIRPLAY_AUDIO_CONFIG: MediaKeySystemConfiguration[] = [
  {
    audioCapabilities: AUDIO_CAPABILITIES,
  },
]

async function canAccessKeySystem(
  nav: NavigatorLike,
  keySystem: string,
  configurations: MediaKeySystemConfiguration[],
): Promise<boolean> {
  if (typeof nav.requestMediaKeySystemAccess !== 'function') return false
  try {
    await nav.requestMediaKeySystemAccess(keySystem, configurations)
    return true
  } catch {
    return false
  }
}

/**
 * Probes whether the browser supports Widevine, FairPlay, or PlayReady for AAC audio playback.
 * Never throws in SSR / non-browser / insecure contexts.
 */
export async function probeEmeSupport(nav?: NavigatorLike): Promise<EmeKeySystemSupport> {
  const targetNav: NavigatorLike | undefined =
    nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorLike) : undefined)

  const secureContext =
    nav !== undefined
      ? typeof targetNav?.requestMediaKeySystemAccess === 'function'
      : typeof globalThis.isSecureContext === 'boolean'
        ? globalThis.isSecureContext
        : false

  if (!targetNav || typeof targetNav.requestMediaKeySystemAccess !== 'function') {
    return {
      widevine: false,
      fairplay: false,
      playready: false,
      anySupported: false,
      secureContext,
    }
  }

  const [widevine, fairplayV1, fairplayLegacy, playready] = await Promise.all([
    canAccessKeySystem(targetNav, 'com.widevine.alpha', CENC_AUDIO_CONFIG),
    canAccessKeySystem(targetNav, 'com.apple.fps.1_0', FAIRPLAY_AUDIO_CONFIG),
    canAccessKeySystem(targetNav, 'com.apple.fps', FAIRPLAY_AUDIO_CONFIG),
    canAccessKeySystem(targetNav, 'com.microsoft.playready', CENC_AUDIO_CONFIG),
  ])

  const fairplay = fairplayV1 || fairplayLegacy

  return {
    widevine,
    fairplay,
    playready,
    anySupported: widevine || fairplay || playready,
    secureContext,
  }
}
