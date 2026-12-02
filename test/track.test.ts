import { describe, expect, it } from 'vitest'
import {
  extractAppleMusicSongId,
  extractSpotifyTrackId,
  getTrackCacheKey,
  hasTrackIdentifier,
  isSameTrack,
  normalizeIsrc,
  parseTrackInput,
} from '../src/track.js'

describe('normalizeIsrc', () => {
  it('normalizes valid ISRCs with hyphens, spaces, and lowercase', () => {
    expect(normalizeIsrc('jp-u90-21-00001')).toBe('JPU902100001')
    expect(normalizeIsrc(' US RC1 7607839 ')).toBe('USRC17607839')
  })

  it('returns null for invalid ISRCs', () => {
    expect(normalizeIsrc('INVALID')).toBeNull()
    expect(normalizeIsrc('12U902100001')).toBeNull()
    expect(normalizeIsrc('JPU90210000A')).toBeNull()
  })
})

describe('provider URL extractors', () => {
  it('extracts Spotify track IDs from URIs, standard URLs, and intl URLs', () => {
    expect(extractSpotifyTrackId('spotify:track:4uLU6hMCjMI75M1A2tKUQC')).toBe(
      '4uLU6hMCjMI75M1A2tKUQC',
    )
    expect(
      extractSpotifyTrackId('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc'),
    ).toBe('4uLU6hMCjMI75M1A2tKUQC')
    expect(
      extractSpotifyTrackId('https://open.spotify.com/intl-ja/track/4uLU6hMCjMI75M1A2tKUQC'),
    ).toBe('4uLU6hMCjMI75M1A2tKUQC')
    expect(extractSpotifyTrackId('https://open.spotify.com/album/4uLU6hMCjMI75M1A2tKUQC')).toBeNull()
  })

  it('extracts Apple Music song IDs from song and album-item URLs', () => {
    expect(
      extractAppleMusicSongId('https://music.apple.com/jp/song/example-song/1440857781'),
    ).toBe('1440857781')
    expect(
      extractAppleMusicSongId('https://music.apple.com/us/album/example-album/1440857770?i=1440857781'),
    ).toBe('1440857781')
    expect(extractAppleMusicSongId('https://music.apple.com/us/album/example/1440857770')).toBeNull()
  })
})

describe('parseTrackInput & comparison', () => {
  it('parses ISRC strings, provider URLs, and TrackRef objects', () => {
    expect(parseTrackInput('jp-u90-21-00001')).toEqual({ isrc: 'JPU902100001' })

    expect(parseTrackInput('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toEqual({
      sourceUrl: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
      providerIds: { spotify: '4uLU6hMCjMI75M1A2tKUQC' },
    })

    const parsed = parseTrackInput({
      isrc: 'us-rc1-76-07839',
      sourceUrl: 'https://music.apple.com/us/album/test/123?i=999888',
      title: '  Song  ',
      durationMs: 210_000.4,
    })
    expect(parsed).toEqual({
      isrc: 'USRC17607839',
      sourceUrl: 'https://music.apple.com/us/album/test/123?i=999888',
      providerIds: { 'apple-music': '999888' },
      title: 'Song',
      durationMs: 210_000,
    })
  })

  it('computes cache keys, identifier checks, and track equality', () => {
    const a = { isrc: 'jp-u90-21-00001', title: 'A' }
    const b = { isrc: 'JPU902100001', title: 'A (Remaster)' }
    const c = { providerIds: { spotify: '4uLU6hMCjMI75M1A2tKUQC' } }
    const d = { providerIds: { spotify: '4uLU6hMCjMI75M1A2tKUQC' } }

    expect(hasTrackIdentifier(a)).toBe(true)
    expect(hasTrackIdentifier({ title: 'Title Only' })).toBe(false)
    expect(getTrackCacheKey(a)).toBe('isrc:JPU902100001')
    expect(isSameTrack(a, b)).toBe(true)
    expect(isSameTrack(c, d)).toBe(true)
    expect(isSameTrack(a, c)).toBe(false)
  })
})
