# 技術構成

## 採用構成

- **Miniflux 2.3.6 + PostgreSQL 18**: Docker Composeで起動。RSS/Atom巡回、重複排除、記事保存、購読先発見、カテゴリ、OPMLを担当する。DB volumeを永続化し、read/unread記事の自動削除を無効化して長期探索に残す。
- **B-feed API**: 既存のPython/FastAPI依存を使い、Miniflux APIキーをサーバー側に隠す薄いローカルAPI。Miniflux停止・未設定時のエラーをUIへ返す。
- **画面**: 既存 `playground/` のVite + TypeScript + Three.js + GLSL + Tweakpaneを維持する。通常モードは `/api` をFastAPIへ転送し、ビルド時はFastAPIが静的ファイルを配信する。`--mode demo` はローカル生成の合成データだけを使う静的構成で、GitHub Pagesの`/b-feed/`配下へ出力する。
- **個人化**: Discord JSONをローカルで処理し、興味語・共有URLから候補を作る。フィード候補はMiniflux discoveryで検証し、ユーザーが一括承認する。通常の巡回・一覧にLLMを含めない。

## OSS調査と選定

| OSS | 判断 |
| --- | --- |
| Miniflux | 採用。REST APIでentry/feed/category/discoverを操作でき、OPML import/exportを持つ。PostgreSQLを必要とするが、Composeで一緒に管理できる。`GET /v1/entries/ids` は合計件数、検索・カテゴリ条件・offsetを返すため、蓄積済み全記事からのランダム選択に使える。 |
| FreshRSS | 不採用。成熟した代替候補だが、PHP実行環境と別API仕様を加えるより、現行Python APIから簡潔につなげられるMinifluxに絞る。 |
| RSS-Bridge | 初期導入しない。Minifluxのfeed discovery連携先として利用可能。直接RSSで取れない実サイトを確認した場合だけ、対象Bridgeを限定して追加する。 |
| RSSHub | 初期導入しない。サイトごとのルートURLを購読候補として登録できるが、独立サービスとサイト別ルート保守が増える。RSSがない具体的な対象が出た段階でRSS-Bridgeと比較する。 |

参照: [Miniflux API](https://miniflux.app/docs/api.html) · [Docker](https://miniflux.app/docs/docker.html) · [設定](https://miniflux.app/docs/configuration.html) · [FreshRSS API](https://freshrss.github.io/FreshRSS/en/developers/06_GoogleReader_API.html) · [RSS-Bridge](https://rss-bridge.github.io/rss-bridge/General/Project_goals.html) · [RSSHub](https://docs.rsshub.app/)

## データの流れ

```text
RSS / Atom / 必要時のBridge
        ↓ 定期取得・保管
Miniflux + PostgreSQL ── REST API ── FastAPI（localhost）── Three.js画面
                                          ↑
                              ローカルDiscord分析・購読候補
```

Miniflux記事を共通の `ContentItem` 形式へ写像する。将来の文化資料・過去作品は同じID/title/URL/date/media/channel/tag/content形式のprovider adapterとして追加できるようにするが、この段階ではMiniflux以外の取得器を実装しない。

通常一覧はMinifluxのページングAPIを使う。ランダム表示では条件に合う全件数を取り、均等なoffsetを選んでIDを1件取得後、詳細を引く。過去記事もMiniflux内に保持されている限り対象になる。

## 画像・メディア

優先順はRSS本文/添付画像、記事ページの `og:image`、生成プレースホルダー。サムネイルは必要時に遅延取得し、`data/thumbnail-cache/` にURLハッシュでキャッシュする。応答サイズ・MIME・時間・公開IPを検証し、プライベート/loopback IPや危険なリダイレクトを拒否する。キャッシュには合計上限と古い画像の掃除を設ける。軌道用画像は最大1024×1024のテクスチャアトラスへまとめ、同時取得数を6に制限し、一定数ごとにGPU更新する。画像取得失敗時は合成プレースホルダーを表示する。設定変更では画像とGPU資源を再生成せず、同じURLの画像読込をセッション内で共有する。音声・動画添付はクリック時だけプレーヤーを作り、外部動画は公式埋め込みが使える場合だけ埋め込む。

## 購読管理

B-feedはMiniflux APIを通して一覧、URL追加、購読停止・再開を行う。Minifluxのフィード情報は表示に必要な項目だけ返し、フィードごとの認証欄をブラウザへ渡さない。購読停止はフィードの`disabled`を更新し、Minifluxの削除APIは呼ばないため、取得済み記事と閲覧状態を保持する。

## 描画負荷

サムネイルは `InstancedMesh` でまとめ、影・重いポストプロセス・常時再生メディアを避ける。非表示タブでは描画ループを停止し、表示復帰後に再開する。rendererは低消費電力を優先し、描画解像度はデバイスピクセル比の85%までに制限する。横ドラッグはカメラではなく軌道グループを中心固定のY軸で回し、減速慣性を加える。500件表示時に一般的な内蔵GPUで60FPSを目標にする。Playwrightのheadless ChromiumはSwiftShader（ソフトウェア描画）になるため、その数値は診断用として記録し、GPU目標の合否判定には使わない。

## 公開デモ

公開ビルドではMiniflux/API連携、Discord分析、実購読情報を読み込まない。メディア分類・操作を試せる合成サンプルをフロントエンドに同梱し、サンプル画像もコード生成したSVGを使う。スクリーンショットはこの公開デモから作る。GitHub Pagesへの実公開は、公開ファイル・Git履歴・秘密値・依存/素材ライセンスのレビュー後に行う。

## ローカル運用・秘密値

ComposeはMinifluxを `127.0.0.1:8081` にだけ公開する。`.env` はComposeとAPIサーバーが読み、APIキーをブラウザへ返さない。PostgreSQLとMinifluxのデータはnamed volume、B-feed画像は `data/` に保存する。過去記事を探索するためMinifluxのread/unread自動archiveを無効にする。必要な容量管理は利用者がDB/画像キャッシュをバックアップ・削除する運用とする。

認証/API変更は単一ユーザーのlocalhost利用を前提とする。URL discoveryと画像取得では任意URLを受け付けるため、外部接続先を公開IPに限定する。CORSは開発用Vite proxyに任せる。
