# @webxr-jp/music-player-sdk

WebXR のソーシャル空間で、ユーザーそれぞれが **自分の音楽サブスク**（Spotify・Apple Music など）で、同じ部屋の人と **同じ曲を同時に** 聴けるようにする汎用ライブラリ。

- 音は配信しない。各自が自分の契約で再生し、曲（ISRC）と再生位置（共有時計アンカー）だけを同期する
- サービスごとの SDK の違いは `MusicProvider` で吸収する
- 認証・トークンはホスト側だけが持ち、ワールドやアイテムには能力を絞った凍結済み `MusicController` だけを渡す
- ランタイム依存ゼロ（`dependencies` なし）

最初の利用先は [XRift](https://xrift.net)。設計背景は [docs/concept.md](docs/concept.md) を参照。

## エクスポート一覧

| Subpath | 内容 |
|---|---|
| `@webxr-jp/music-player-sdk` | `SyncSession`, `createMusicController`, `NullProvider`, `CachingTrackResolver`, `CompositeTrackResolver`, `probeEmeSupport`, `createDynamicClock`, `createStateStoreTransport`, `createBroadcastChannelTransport`, 各種型 |
| `@webxr-jp/music-player-sdk/spotify` | `SpotifyProvider`, `loadSpotifySdk`, PKCE ヘルパー (`generatePkcePair`, `buildSpotifyAuthorizeUrl`, `exchangeSpotifyAuthCode`, `refreshSpotifyAccessToken`) |
| `@webxr-jp/music-player-sdk/apple-music` | `AppleMusicProvider`, `loadMusicKitSdk` |
| `@webxr-jp/music-player-sdk/odesli` | `OdesliTrackResolver`（API キー・バックエンドプロキシ指定対応） |

## 使い方（ホスト側クイックスタート）

```ts
import {
  SyncSession,
  createMusicController,
  createBroadcastChannelTransport,
} from '@webxr-jp/music-player-sdk'
import { SpotifyProvider } from '@webxr-jp/music-player-sdk/spotify'
import { OdesliTrackResolver } from '@webxr-jp/music-player-sdk/odesli'

const provider = new SpotifyProvider({
  getAccessToken: () => hostAuthStore.getValidSpotifyToken(),
})

const session = new SyncSession({
  provider,
  transport: createBroadcastChannelTransport('room-1'),
  resolver: new OdesliTrackResolver({ baseUrl: '/api/odesli', userCountry: 'JP' }),
})

// ワールド / アイテム（ゲスト）には MusicController だけを渡す
const controller = createMusicController(session)
await controller.play({ isrc: 'JPU902100001', title: 'Example Track' })
```

### XRift 本体との接続例

`Clock` と `Transport` は XRift の `ServerClockContext`・`InstanceStateContext` にそのまま接続できる構造になっている。

```ts
import {
  SyncSession,
  createDynamicClock,
  createStateStoreTransport,
} from '@webxr-jp/music-player-sdk'

// ServerClockContextValue は再同期時にオブジェクト参照が差し替わるため ref 経由で包む
const clock = createDynamicClock(() => serverClockRef.current)

const transport = createStateStoreTransport({
  get: () => instanceStatesRef.current.get('xrift-music-player'),
  set: (state) => sendInstanceState('xrift-music-player', state),
  subscribe: (onChange) => subscribeInstanceState('xrift-music-player', onChange),
})

const session = new SyncSession({ provider, clock, transport })
```

### XRift（ホスト側）CSP の調整メモ

Spotify Web Playback SDK と MusicKit JS v3 をブラウザで読み込む場合、ホスト側の `Content-Security-Policy` に以下を追加する必要がある。

- `script-src`: `https://sdk.scdn.co` / `https://js-cdn.music.apple.com`
- `frame-src`: `https://sdk.scdn.co` / `https://*.music.apple.com`（SDK が内部生成する iframe 用）

## 実機検証用 PoC (`poc/`)

[docs/concept.md の「最初に確かめること」](docs/concept.md#10-最初に確かめることpoc)（Quest Browser / Wolvic での EME 可否、2 台間の同期ずれ計測、没入 VR セッション中の再生維持）を確認するための HTTPS PoC アプリを同梱している。

```bash
npm install
npm run poc:dev
```

`https://<LAN-IP>:5179/` に実機（Quest Browser / デスクトップ）からアクセスし、同じ Room ID に参加して確認できる（自己署名証明書を使うため初回はブラウザの警告を許可する）。

## 開発・テスト

```bash
npm run typecheck   # 型チェック (src / test / poc)
npm run build       # dist/ へ ESM + .d.ts を出力
npm test            # Vitest ユニット / 統合テスト
npm run poc:build   # PoC の本番ビルド確認
```

## ライセンス

MIT
