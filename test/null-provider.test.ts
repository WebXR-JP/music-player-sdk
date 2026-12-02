import { describe, expect, it } from 'vitest'
import { NullProvider } from '../src/null-provider.js'

describe('NullProvider', () => {
  it('advances virtual playback position when playing and freezes when paused', async () => {
    let now = 10_000
    const provider = new NullProvider({ now: () => now })

    const avail = await provider.isAvailable()
    expect(avail.available).toBe(true)
    expect(avail.playbackMode).toBe('none')

    const trackId = await provider.resolve({ isrc: 'JPU902100001' })
    expect(trackId).toBe('isrc:JPU902100001')

    await provider.play(trackId!, 5_000)
    expect(await provider.getPositionMs()).toBe(5_000)

    now = 13_500
    expect(await provider.getPositionMs()).toBe(8_500)

    await provider.pause()
    now = 20_000
    expect(await provider.getPositionMs()).toBe(8_500)

    await provider.resume()
    now = 22_000
    expect(await provider.getPositionMs()).toBe(10_500)

    await provider.seek(1_000)
    expect(await provider.getPositionMs()).toBe(1_000)

    await provider.setVolume(0.4)
    expect(provider.getVolume()).toBe(0.4)

    await provider.dispose()
    expect(await provider.getPositionMs()).toBe(0)
  })
})
