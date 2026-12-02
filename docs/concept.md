# music-player-sdk コンセプト

状態: 初期実装＋実機検証用 PoC を追加済み（使い方は [README.md](../README.md) を参照）／ 2026-12-02 時点の調査に基づく

## 1. 何を作るか

ユーザーが **自分で契約している音楽サブスク**（Spotify・Apple Music など）にログインし、
WebXR のソーシャル空間で **同じ部屋の人と同じ曲を同時に聴ける** ようにするライブラリ。

- 音を配信するのではなく、**各自が自分の契約で再生し、曲と再生位置だけを同期する**
- 契約しているサービスが違っても同じ曲を聴けるよう、曲は **ISRC** で表す
- 認証とトークンは **ホスト（プラットフォーム本体）だけ** が持ち、ワールドやアイテムには小さな操作 API だけを渡す

最初の利用先は XRift。ただし中心部分は XRift に依存させず、他の WebXR / Web アプリでも使えるようにする。

## 2. なぜライブラリにするか

- Spotify・Apple Music・YouTube の再生を 1 つの API にまとめた、本番で使えるライブラリは見つからなかった
  （OnePlayer・SoundWave・MetaMusic などはデモ・個人アプリ止まりで、Apple Music 対応も無い）
- 各社の SDK は DRM と認証を自分の中で完結させる作りなので、共通化すべき部分は小さい。
  薄いアダプターを自前で持つほうが、依存を増やすより安全
- サービスをまたいだ曲の対応付け（ISRC ⇔ 各社の ID）は外部の API（Odesli / song.link など）を使える

## 3. 全体像

```mermaid
flowchart LR
  subgraph Guest["ゲストのコード（ワールド・アイテム／第三者）"]
    Item["アイテム"]
  end
  subgraph Host["ホスト（XRift 本体）"]
    Facade["MusicController<br/>（ゲストに渡す操作 API）"]
    Sync["SyncSession<br/>ISRC＋開始時刻＋再生位置"]
    Resolver["TrackResolver<br/>ISRC → 各社の ID"]
    Auth["認証・トークン保管"]
    subgraph Providers["MusicProvider"]
      S["SpotifyProvider<br/>Web Playback SDK"]
      A["AppleMusicProvider<br/>MusicKit JS v3"]
      N["NullProvider<br/>未契約（曲名だけ表示）"]
    end
  end
  Item -->|"play(isrc) / pause / 状態の購読"| Facade
  Facade --> Sync
  Sync <-->|"トランスポート（XRift では Socket.io）"| Peers["同じ部屋の他のユーザー"]
  Sync --> Resolver
  Sync --> Providers
  Auth --- S
  Auth --- A
```

### パッケージの分け方（案）

| パッケージ | 中身 | 依存 |
|---|---|---|
| `@webxr-jp/music-player-sdk` | 型、`MusicProvider` インターフェース、`SyncSession`（同期の計算）、`TrackResolver` のインターフェース | なし（純粋 TS） |
| `@webxr-jp/music-player-sdk-spotify` | Spotify Web Playback SDK のアダプター | Spotify SDK（実行時に読み込む） |
| `@webxr-jp/music-player-sdk-apple-music` | MusicKit JS v3 のアダプター | MusicKit JS（実行時に読み込む） |
| `@webxr-jp/music-player-sdk-odesli` | Odesli を使った `TrackResolver` | なし（fetch） |
| XRift 側（frontend リポジトリ） | トランスポート（Socket.io）、共有時計、ゲスト向け API、ログイン UI | 上記 |

トランスポートと時計は差し替えられるようにし、ライブラリ自身はネットワークにも時計の実装にも依存しない。

## 4. 主なインターフェース（案）

```ts
/** 曲を表す。サービスをまたぐ共通の鍵は ISRC */
type TrackRef = { isrc: string; title?: string; artist?: string; durationMs?: number }

type MusicProvider = {
  readonly id: string                          // 'spotify' | 'apple-music' | …
  authorize(): Promise<void>                   // VR に入る前に呼ぶ（ポップアップ／リダイレクト）
  isAvailable(): Promise<ProviderAvailability> // 契約の有無、EME が使えるか、全曲か試聴か
  resolve(track: TrackRef): Promise<string | null> // そのサービスでの曲 ID
  play(providerTrackId: string, positionMs: number): Promise<void>
  pause(): Promise<void>
  seek(positionMs: number): Promise<void>
  getPositionMs(): Promise<number>
  setVolume(volume: number): Promise<void>     // 0〜1。立体音響は不可（7. 参照）
  dispose(): Promise<void>
}

/** 部屋で共有する状態。これだけを送る */
type SharedPlaybackState = {
  track: TrackRef | null
  playing: boolean
  /** 共有時計での「位置 0 にあたる時刻」。再生位置 = now() - startedAt */
  startedAt: number
  /** 一時停止中の位置 */
  pausedAtMs: number
  revision: number                             // 後勝ちの判定用
}

type Clock = { now(): number }                 // XRift ではインスタンス共有時計
type Transport = {
  send(state: SharedPlaybackState): void
  subscribe(listener: (state: SharedPlaybackState) => void): () => void
}
```

ゲスト（アイテム）に渡すのは `play(track) / pause() / resume() / seek() / 状態の購読` だけ。
トークン・プロバイダーの種類・各社の曲 ID は渡さない。

## 5. 同期の考え方

```mermaid
sequenceDiagram
  participant A as ユーザーA（Spotify）
  participant T as Transport
  participant B as ユーザーB（Apple Music）
  A->>T: state { isrc, playing, startedAt = clock.now() }
  T->>B: state
  B->>B: resolve(isrc) → Apple Music の曲ID
  B->>B: play(id, clock.now() - startedAt)
  loop 数秒ごと
    B->>B: getPositionMs() と期待位置の差を見る
    B->>B: しきい値を超えたら seek
  end
```

- 共有するのは「何を」「いつ位置 0 だったか」だけ。各自が期待位置を計算して合わせる
- 再生位置の取得や移動は SDK 側で非同期に遅れるので、**数百 ms のずれは許す**前提にし、しきい値を超えたときだけ `seek` する（しきい値は実測して決める）
- 対応付けできない曲（そのサービスに無い・地域で使えない）は `NullProvider` に落とし、曲名と再生位置だけを表示する

## 6. 対象とするサービス

| サービス | 方式 | 扱い | 注意 |
|---|---|---|---|
| Spotify | Web Playback SDK（Premium） | 最初に対応 | 2026年2月から Development Mode は「オーナーが Premium」「Client ID 1つ」「最大 5 ユーザー」。一般公開には Extended Quota の審査が要る。Development Mode で `player.connect()` が終わらないという報告あり（未確認） |
| Apple Music | MusicKit JS v3 | 最初に対応 | Apple Developer Program と開発者トークン（JWT。サーバーで署名する）が要る。Chromium 系で 30 秒試聴になる古い報告あり。Quest Browser で全曲再生できるか未確認 |
| YouTube / YouTube Music | IFrame Player | **対象外** | 規約で 200×200px 以上の見えるプレーヤーが必要、音声だけの分離は禁止。WebGL に描けないので VR 内で守れない |
| Amazon Music | — | 対象外 | 一般向けの Web 再生 API が無い |

## 7. 制約（設計で受け入れること）

- **立体音響にできない**: DRM（EME）付きの音声は `MediaElementSource` に通すと無音になる。音はアイテムの位置からではなく「頭の中」で鳴る。できるのは全体の音量だけ
- **VR に入る前にログインが要る**: 没入セッション中は DOM が見えないので、OAuth・MusicKit の認可は 2D の画面で済ませる
- **全員が何かのサービスを契約している必要がある**: 契約していない人には曲名の表示だけを出す
- **ホスト側の CSP を開ける必要がある**: XRift の現行 CSP は `script-src 'self' https://assets.xrift.net` で `frame-src` が無い。各社 SDK のスクリプトと、SDK が内部で作る iframe を許可する
- **ゲストのコードを信用しない**: XRift のアイテムは同じオリジンにサンドボックス無しで読み込まれる。トークンはゲストから届かない場所に置く

## 8. やらないこと

- 音声の配信・録音・取り出し（公衆送信になり、どの規約にも反する）
- 曲の検索 UI やプレイリスト管理の作り込み（まずは ISRC か各社の URL を渡して流すだけ）
- YouTube 系への対応

## 9. 規約・ライセンス上の未解決事項

- 「複数ユーザーで同期して聴く」使い方を Spotify・Apple が商用で認めるかは、それぞれの審査・問い合わせ次第。
  Apple の開発者フォーラムにもマルチプレイヤーでの商用利用について問い合わせているスレッドがある
- Odesli の API キーの扱いは情報が食い違っている（キー無しで 1 分 10 回まで／キー無しは打ち切り）。使う前に公式に確かめる
- 公開範囲（Spotify の 5 ユーザー制限）を超える前に、どちらのサービスで先に許可を取りに行くか決める

## 10. 最初に確かめること（PoC）

1. Quest Browser（と Wolvic）で、Spotify Web Playback SDK と MusicKit JS v3 が **全曲を** 鳴らせるか（EME / Widevine の可否）
2. 2 台・別サービスで、共有時計を使ってどこまでずれずに流せるか（ずれの分布を測る）
3. 没入セッションに入ったまま再生・一時停止を操作して、音が途切れないか
4. XRift の CSP を開けたときに、既存の機能（ワールドの読み込み等）に影響が無いか

## 参考

- Spotify: [Update on Developer Access and Platform Security](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security) / [February 2026 Migration Guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide) / [Web Playback SDK](https://developer.spotify.com/documentation/web-playback-sdk)
- Apple: [MusicKit](https://developer.apple.com/musickit) / [Chromium で 30 秒試聴になる報告](https://developer.apple.com/forums/thread/683958) / [マルチプレイヤーでの商用利用の問い合わせ](https://developer.apple.com/forums/thread/842566)
- YouTube: [Required Minimum Functionality](https://developers.google.com/youtube/terms/required-minimum-functionality) / [Developer Policies guide](https://developers.google.com/youtube/terms/developer-policies-guide)
- 曲の対応付け: [odesli.js](https://www.npmjs.com/package/odesli.js) / [Soundcharts ISRC API](https://soundcharts.com/en/isrc-api)
- 既存のまとめ系プロジェクト: [OnePlayer](https://www.github.com/braindeadpool/oneplayer) / [MetaMusic](https://kenanturner.github.io/MetaMusic)
