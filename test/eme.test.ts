import { describe, expect, it } from 'vitest'
import { probeEmeSupport } from '../src/eme.js'

describe('probeEmeSupport', () => {
  it('detects supported DRM key systems from requestMediaKeySystemAccess', async () => {
    const result = await probeEmeSupport({
      async requestMediaKeySystemAccess(keySystem) {
        if (keySystem === 'com.widevine.alpha') return {}
        throw new Error('unsupported')
      },
    })

    expect(result).toEqual({
      widevine: true,
      fairplay: false,
      playready: false,
      anySupported: true,
      secureContext: true,
    })
  })

  it('detects FairPlay legacy fallback and handles missing API gracefully', async () => {
    const fairplay = await probeEmeSupport({
      async requestMediaKeySystemAccess(keySystem) {
        if (keySystem === 'com.apple.fps') return {}
        throw new Error('unsupported')
      },
    })
    expect(fairplay.fairplay).toBe(true)
    expect(fairplay.anySupported).toBe(true)

    const unsupported = await probeEmeSupport({})
    expect(unsupported).toEqual({
      widevine: false,
      fairplay: false,
      playready: false,
      anySupported: false,
      secureContext: false,
    })
  })
})
