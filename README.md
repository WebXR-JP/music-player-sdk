# @webxr-jp/music-player-sdk

WebXR のソーシャル空間で、ユーザーそれぞれが **自分の音楽サブスク**（Spotify・Apple Music など）で、
同じ部屋の人と **同じ曲を同時に** 聴けるようにするライブラリ（構想段階）。

- 音は配信しない。各自が自分の契約で再生し、曲（ISRC）と再生位置だけを同期する
- サービスごとの SDK の違いは `MusicProvider` で吸収する
- 認証はホストだけが持ち、ワールドやアイテムには小さな操作 API だけを渡す

最初の利用先は [XRift](https://xrift.net)。

設計は [docs/concept.md](docs/concept.md) を参照。

## 状態

コードはまだ無い。まず [docs/concept.md の「最初に確かめること」](docs/concept.md#10-最初に確かめることpoc) の PoC から始める。

## ライセンス

MIT
