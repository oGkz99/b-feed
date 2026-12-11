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

負荷制御・アクセス境界の参照: [Page Visibility API (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) · [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)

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

優先順はRSS本文/添付画像、記事ページの `og:image`、生成プレースホルダー。サムネイルは必要時に遅延取得し、`data/thumbnail-cache/` に記事IDでキャッシュする。応答サイズ・MIME・時間・公開IPを検証し、プライベート/loopback IPとリダイレクトを拒否する。キャッシュは合計200MB、期限30日。RSS本文HTMLはサーバー内でメディア判定・要約生成にだけ使い、ブラウザーへは返さない。画面は要約を `textContent` で表示し、外部リンクはURLを検証する。軌道用画像は最大1024×1024のテクスチャアトラスへまとめ、アトラス取得を3並列に制限する。クリック時の詳細画像取得を合わせ、合成計測では同時要求は最大4だった。失敗時はプレースホルダーを表示する。設定変更では画像とGPU資源を再生成せず、同じURLの画像読込をセッション内で共有する。音声・動画添付はクリック時だけプレーヤーを作り、外部動画は公式埋め込みが使える場合だけ埋め込む。

## 購読管理

B-feedはMiniflux APIを通して一覧、URL追加、購読停止・再開を行う。Minifluxのフィード情報は表示に必要な項目だけ返し、フィードごとの認証欄をブラウザへ渡さない。購読停止はフィードの`disabled`を更新し、Minifluxの削除APIは呼ばないため、取得済み記事と閲覧状態を保持する。

Miniflux 2.3.xのフィード検出APIは候補配列を返すため、B-feed APIで`{feeds: [...]}`へ揃えて画面へ渡す。通常のフィード巡回や検索でLLMは使わない。

## 描画負荷

サムネイルは `InstancedMesh` でまとめ、影・重いポストプロセス・常時再生メディアを避ける。横ドラッグはカメラやカード自身の姿勢ではなく、円盤・軌道の親グループを中心固定のY軸で回し、慣性を減衰させる。描画上限の通常初期値は30FPS、表示数が200件を超える場合は15FPS。読み込み中は15FPS、非フォーカス時は最大15FPS、低負荷ボタンは10FPS・描画解像度35%。描画解像度は0.35〜1.0の範囲でGUI調整できる。非表示タブでは描画と画像取得を止めて再開時に再要求する。フォーカスを失うと描画ループを止め、復帰時に1本だけ再開する。速度と浮遊をゼロにした場合は1回描画後に停止し、操作・設定変更で再描画する。hover判定は約120msごとに行う。GPUリソース数とプロセスヒープを固定シードの再生成試験で監視する。

### 性能測定と受け入れ基準

`playground/perf/tabs.mjs` は隔離プロファイルと合成画像・記事を使い、1280×720の100件・500件について、初回操作可能までの時間、未起動時・表示・非表示・読み込み・15/60FPS・500件低負荷・hover・クリックを測る。専用の Vite `perf` モードでのみ内部計測APIを有効にし、通常本番ビルドには含めない。別ウィンドウの小さなCanvas RAF p95、アプリ描画フレーム時間p50/p95、ChromiumプロセスCPU時間、JavaScriptヒープ、描画回数、GPU geometry/texture数を記録する。三回以上の中央値で `perf/accept.mjs` を実行する。合否条件は初回操作可能まで各1.5秒以下、アプリフレームp95 150ms以下、画像同時取得4件以下、CPU時間増分を旧基準の75%以下、クリック応答p95 25ms以下、別ウィンドウの低負荷RAF p95を基準+16.8ms以内、非表示時はアプリフレーム0・別ウィンドウ遅延+16.8ms以内、500件の表示上限15.5FPS・低負荷上限10.5FPS、GPUリソース数の再生成安定とする。

Playwright ChromiumはSwiftShaderのソフトウェア描画である。CPU時間の `GPU` はGPUプロセスに使われたCPU時間（百分率換算）であり、物理GPUの使用率・電力ではない。別ウィンドウRAFも実際のWindows上の別アプリや物理GPU競合を代表しない。Windows計測スクリプトはrenderer名とfocus/visibilityを記録し、前面フォーカスでないデータは実GPU前面値として扱わない。Windows上のNVIDIA rendererは識別できたが、前面計測は確認できておらず、物理GPU/OS負荷の改善は未検証。

## 公開デモ

公開ビルドではMiniflux/API連携、Discord分析、実購読情報を読み込まない。メディア分類・操作を試せる合成サンプルをフロントエンドに同梱し、サンプル画像もコード生成したSVGを使う。スクリーンショットはこの公開デモから作る。GitHub Pagesへの実公開は、公開ファイル・Git履歴・秘密値・依存/素材ライセンスのレビュー後に行う。

## 個人用の運用環境

Docker ComposeのポートはB-feed `127.0.0.1:8765`、Miniflux `127.0.0.1:8081` のみ。PostgreSQLはホストへ公開しない。Windows上のTailscale Serve `:8443` からB-feedへ接続し、tailnetのアクセス制御内に留める。Funnelや一般公開は使わず、共有tailnetではACLを本機ユーザーの端末だけに制限する。`.env` はComposeだけが読み、Miniflux APIキーをブラウザーへ返さない。FastAPIのTrustedHost制限はlocalhostと `*.ts.net`。TLS終端はWindows Tailscale Serve。

MinifluxとB-feedはnamed volumeで永続化し、B-feed thumbnail cacheは別volumeに保存する。Minifluxの既読・未読自動archiveは無効で、巡回間隔は60分。APIはブラウザーのセッション認証を持たず、tailnetを信頼境界とする。tailnet内の他の利用者も接続できる設定なら、Serve/ACLを絞る前に本番利用しない。CORSは開発用Vite proxyに任せる。

購読と記事状態のバックアップは `scripts/backup-bfeed.sh`、復元は現在DBの退避後に `scripts/restore-bfeed.sh` を使う。復元スクリプトを隔離した合成DBのdump/restore往復で検証する。`.env` とブラウザー localStorage の演出設定は別途安全に保管する。Miniflux OPML exportも購読先の移行用に利用できる。`systemd --user` がComposeを起動し、WindowsスタートアップショートカットがWSLを起こす。Docker Desktopのログイン時起動も必要。Windowsの完全再起動を通した継続稼働は別途実機確認が必要。

MinifluxがRSS本文を外部サイトから取得し、B-feedのthumbnail fetcherも記事・画像の公開HTTP(S) URLを取得する。thumbnail fetcherはloopback/private/non-global IP、リダイレクト、非画像MIME、3MB超を拒否し、環境変数proxyを使わない。Miniflux側のprivate IP取得制限も有効な既定値のまま保つ。記事本文HTMLをブラウザーに返さず、埋め込みはYouTubeのprivacy-enhanced domainまたは明示した音声・動画URLに限定する。ただし外部コンテンツを開く判断は利用者に委ねられる。

音声・動画をブラウザーで直接再生するときもHTTP(S)とし、資格情報付きURL、localhost、private literal IP、local/internal hostnameを拒否する。テスト用の`window.__BFEED__`ハーネスは開発時と合成デモでだけ有効にする。本番RSSを扱う画面には内部データを返すデバッグAPIを公開しない。

## 銀河の配置と描画

惑星系の位置、軌道数、星座、購読先への参照はB-feed側のSQLiteに保存する。FastAPIの配置更新はリビジョンで競合を検知する。RSS本体、既読、お気に入りはMinifluxのPostgreSQLで管理する。銀河表示は同じWebGLレンダラーで単純なマーカーと航路を描き、接近先の作品詳細だけ既存のInstancedMeshとアトラスに載せる。公開デモの配置と観測地点はブラウザ内に保存する。
