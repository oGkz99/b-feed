# 開発状況

## 銀河ステージマップ再設計（2026-12-12）

- 旧画面は色付き八角リングの単一InstancedMesh。新画面は系ごとに変形した浮島、中心星、異なる多面体の周回惑星、軌道リングと共有航路を描く。系の位置・色・軌道数・星座・収集件数を使い、追加の画像取得は行わない。
- 3Dモデル・軌道・航路はInstancedMesh/共有LineSegmentsに集約。遠景では中心天体と一部の軌道、接近時は全周回体を表示する。カメラは既存座標を維持したまま系数に応じて初期範囲を合わせ、ズームで連続的に接近する。ホバー・現在地・未読状態は名称ラベルと天体の色・拡縮に反映。
- 1280×720のChromium/SwiftShaderで4・10・30系の全景、4系のホバー・クリック遷移、10系の接近・内部画面を撮影して目視確認。初期表示のミニチュアが小さかったため系の描画尺度を28%増やし、密集時の重なりを再確認した。改修前後と完成画像は [`docs/visual-validation`](visual-validation/) に保存。
- 5・20・50・100系の全景で各20 draw calls、記事0件、画像テクスチャ0枚。通常Playwright 10件、追加回帰21件、Pagesデモ1件、Python API 21件が成功。型チェック、通常/デモビルドも成功。バンドル714KB（gzip約180KB）の既存警告があるがビルドは成功。
- ローカル本番のB-feedコンテナのみ再ビルドし、DB/Minifluxと永続volumeは変更なし。Compose healthcheck、localhostとTailscale HTTPSのHTTP 200を確認。Pagesは [公開URL](https://ogkz99.github.io/b-feed/) で200を確認し、実ブラウザで8系の表示、目的地移動、API通信0件、JavaScriptエラー0件を検証。公開画面も [`docs/visual-validation`](visual-validation/) に保存。ソース公開は`09e66af`。SwiftShader合成環境の結果であり物理GPU性能は未測定。

## 銀河型RSSリーダー

- 注目作品カードと軌道に別々の描画領域を確保した。1280×720、390×720、390×520で再配置とズーム値の保持を確認。狭い画面では演出設定を折りたたんで起動する。
- 銀河全景から一覧・ミニマップ・ホイールで惑星系へ移動できる。履歴・観測地点を追加し、従来表示にも戻れる。惑星系の配置はFastAPIとSQLite、公開デモではブラウザーで保存する。
- Minifluxの購読に惑星系所属を追加し、星座、未分類、期間、関連作品、航路、漂流を用意した。配置の編集は購読・記事・既読を変更するAPIを呼ばない。
- SwiftShaderの合成5・20・50・100系では銀河表示に2 draw calls、記事0件、GPU画像テクスチャ0枚。通常表示の定常サンプルでは100件約30 FPS、500件約15 FPS。実GPUの使用率は未確認。
- 反映前にMinifluxのPostgreSQLアーカイブを作成し、`pg_restore --list`で読めることを確認した。コンテナイメージを戻す場合は `docker image tag b-feed-bfeed:before-galaxy-414aebb b-feed-bfeed:latest` のあとに `docker compose up -d --no-build --no-deps bfeed` を使う。
- 型チェック、通常・デモビルド、Playwright 30件、Python 21件が成功。合成の新着を入れたときに、現在の視点・開いた窓・選択を保持した。Docker更新後に実Minifluxの接続・件数API、個人用HTTPS、新しい本番ビルドでのブラウザ操作を確認した。購読の変更は合成データで検証した。
- 短い画面では軌道に100px以上の高さを確保。銀河全景の視野外マーカーを除外し、ホイールによる全景から惑星系への移動も回帰検証に追加した。SwiftShaderの別タブ計測は100件・500件とも非表示描画0回、計測側のフレーム間隔p95は空白基準と動作中で16.7〜16.8msだった。

## 操作性の修正（2026-12-11）

- ズームは以前のカメラ距離14〜38から6〜80へ拡張。ホイール速度に応じて目標距離を更新し、カメラ位置は指数補間で追従する。オブジェクト数・軌道配置を作り直さず、詳細窓上のホイールは記事スクロールに使う。
- 画面サイズ修正: 詳細ウィンドウは以前の上限840×680pxへ戻し、中央に常時出るフォーカスカードを330×281px（狭幅時247×222px）へ拡大。旧カードに対して約3倍の面積。詳細窓のドラッグは画面内に制限する。
- 選択状態のGLSL縁取りは実描画へ反映され、窓を複数開いた状態、ズーム、軌道の再構築後も維持される。対応する窓を閉じるとその選択だけ解除。
- 型チェック、本番ビルド、デモビルド、Playwright通常9件・回帰14件・デモ1件が成功。回帰検証ではズーム前後のWebGLキャンバスPNG、選択輪郭のPNGを比較し、窓サイズ・スクロール・画面内ドラッグも確認。実ブラウザーはANGLE/SwiftShaderで、物理GPUの負荷は測っていない。
- 本番Dockerイメージを再構築し、DB/Minifluxはそのまま稼働。再構築前にPostgreSQLバックアップを取得。B-feed HTTP 200、Miniflux接続、合成API応答を使うブラウザー操作を確認。
- 2026-12-11のGitHub Pages反映はActionsのテスト・deployが成功し、公開URL HTTP 200を確認。

## 中央表示と詳細窓のサイズ訂正（2026-12-12）

- 前回は詳細窓を拡大していたため、変更前の上限840×680pxに復元。拡大対象を常時中央に表示するフォーカスカードへ訂正した。
- フォーカスカードはデスクトップ330×281px、狭幅時247×222px。画面内に収まり、以前のカードに対して約3倍の面積となることをPlaywrightで確認。
- 型チェック、本番・デモビルド、Playwright通常9件・回帰14件・デモ1件が成功。既存の複数窓・ドラッグ・開閉アニメーションも維持。
- Dockerはbfeedのみ再ビルドし、DBとMinifluxを保ったまま再起動。合成API応答で画面を開き、通常表示で840×630px、1920×1080で840×680pxの詳細窓、狭幅時のフォーカスカード247×222px、ページエラー0件を実ブラウザーで確認。
- GitHub Actions run [48809099433](https://github.com/oGkz99/b-feed/actions/runs/48809099433) のbuild/deploy成功を確認。公開URLはHTTP 200、Chromiumでカード330×281px・詳細窓840×680px・合成64件・API通信0件・ページエラー0件を確認。

## 今回の実装再開（2026-12-10）

### 達成状況

| 要件 | 状況 |
| --- | --- |
| 1. ドラッグ回転と姿勢分離 | 完了。合成シードのドラッグ前後で記事姿勢とカメラ固定を確認。 |
| 2. ブラウザー全体の負荷 | 実装・合成計測を完了。30/15FPS上限、低負荷設定、非表示・非フォーカス停止、静止時停止、遅延画像取得とリソース再利用を確認。 |
| 3. 選択表示 | 完了。複数選択、個別終了、hoverとの独立を確認。 |
| 4. 詳細窓 | 完了。開閉83ms・5段階、狭い画面、メディアと記事表示を確認。 |
| 5. マルチウィンドウ | 完了。3窓、配置、前面化、移動、個別終了、音声停止を確認。 |
| 6. クリック判定 | 完了。投影外接矩形、重なり時の奥行き優先、ドラッグ誤クリック抑制、応答時間を検証。 |
| 7. 個人用RSS運用 | 完了。隔離したMinifluxで実RSSの購読から閲覧・既読・停止・再開まで検証。本番Composeとtailnet HTTPSを確認し、GitHub Pagesを再デプロイして公開URLでも検証した。Windows/WSLの完全再起動だけは未実施。 |

### 今回の実装・検証

- 実RSS統合中にMiniflux 2.3.6の`POST /v1/discover`が配列を返すことを発見。B-feedの購読画面が`{feeds: [...]}`を期待していたため、API境界で正規化し、実応答形を使う回帰テストを追加した。
- 購読先セレクターを追加し、記事一覧・検索・ランダム探索からMiniflux `feed_id` で絞れるようにした。無効化された購読先も取得済み記事の探索用に候補へ残す。APIと公開デモ双方の合成テストを追加した。
- 隔離したMiniflux/PostgreSQLにNASA公開RSSを登録。10件取得し、カテゴリ設定、タイトル検索、記事を開いたときの既読化、購読停止・再開後の記事保持、OPML出力をPlaywrightで通し確認した。隔離DBと試験用APIキーは削除済み。個人購読は追加・変更していない。
- 隔離DB/Minifluxの再起動前後でフィード1件、記事10件、既読2件が保持された。本番DBは読み取らず、Composeのサービス更新前に所有者のみ読めるバックアップを作成した。
- B-feedコンテナを再ビルドし、Docker Composeの3サービスがhealthy、ローカルページ/APIおよび個人用HTTPS URLがHTTP 200であることを確認。個人用URLはこのGit管理文書と公開デモに記録しない。
- `b-feed.service`はユーザーsystemdでenabled/active、`loginctl`のlingerはyes、Windowsログオン時のWSL起動ショートカットも存在する。ホスト/WSLの完全再起動後の実機確認は未実施。
- 本番ビルドではテストハーネスを公開しないよう制限。音声・動画の自動読み込みは資格情報付きURLと明示的なlocalhost/private literal IPを拒否する。サーバー側サムネイル取得もDNS解決後に非公開IP・リダイレクトを拒否する。
- `npm run typecheck`、通常ビルド、デモビルドに成功。通常Playwright 8件、次期改修回帰10件、Pagesデモ1件、Python 19件成功。Python側にStarlette/httpxの非致命的非推奨警告が1件ある。Viteの通常JS chunkは約670KB（gzip約166KB）で500KB警告が残る。

### 性能・未確認事項

- `playground/perf/accept.mjs`による同一合成条件3回計測は最新差分で合格。100件は30.2FPS、CPU増分354（改修前651比46%減）、初回操作可能1,154ms、クリックp95 6.5ms。500件は15.1FPS、CPU増分307（改修前855比64%減）、初回969ms、クリックp95 8.3ms。500件低負荷は9.9FPS。100/500件とも非表示時3回すべて描画0、別ウィンドウの軽量Canvas RAF p95中央値16.8ms。数値はSwiftShader環境の値。
- 計測はPlaywright Chromium/SwiftShaderが中心。Windows RTX 5070のrendererは識別できたが、前面描画を成立させられず、物理GPU使用率・電力・OS全体の資源消費や別アプリ競合は未検証。Windows/WSL完全再起動も未実施。自動起動設定はsystemd user serviceがenabled/active、WindowsスタートアップとDocker Desktopの設定を確認済み。
- Tailscale Serveはtailnet内HTTPSのみで、Funnelを使わない。tailnet共有時の端末限定ACLと完全再起動後のアクセスは人間が確認する項目としてREADMEに残した。
- 最新の内部計測APIは専用Vite `perf` モードだけで公開し、通常の本番ビルドには含めない。公開デモは合成データのみで、個人データや個人URLを含めない。
- GitHub Pagesは既存の合成デモだけを維持。コミット`148ee82`のActions run [48372082264](https://github.com/oGkz99/b-feed/actions/runs/48372082264) はbuild/test/deployすべて成功。公開URLで64件の合成サンプル、ランダム選択、詳細表示、一覧表示を確認し、API通信0件・ページエラー0件。

## 実装再開前の準備段階（2026-12-10、当時の記録）

7項目は次期実装要件として `GOALS.md` に記録し、今回の依頼では機能本体の改修・デプロイを行わない。既存の作業差分を保ち、計測用フレーム時間統計、本文HTMLをAPI応答に含めない保護、再利用できる合成データのテストと性能基準を整えた。後続実装はこの文書と `docs/ARCHITECTURE.md` を引き継ぐ。

### 当時の性能原因と実測

Playwright Chromium、ANGLE/SwiftShader、1280×720、固定シード合成データ。改修前の基準はコミット `1a8a941` の保存値。3回計測中央値を比較した。

| 件数 | 改修前 FPS / CPU増分 | 準備段階当時 FPS / CPU増分 | 当時のアプリフレーム間隔中央値 / p95 |
| --- | --- | --- | --- |
| 100 | 53.7 / 651%相当 | 30.2 / 386%相当（約41%減） | 33.3 / 66.7ms |
| 500 | 45.5 / 855%相当 | 15.3 / 311%相当（約64%減） | 66.7 / 66.8ms |

CPU増分はCDPが報告するChromium各プロセスのCPU時間差を計測秒で割った値で、複数コアの合算は100%を超える。`GPU`プロセスのCPU時間を含むが、物理GPU利用率・電力・VRAM量ではない。現行FPSの低下は描画上限（100件30FPS、500件15FPS）を意図的に設定した結果であり、描画を速くすること自体は目的にしない。

低負荷モード（500件・10FPS・描画スケール0.35）は3回の中央値で10FPS、アプリフレーム間隔中央値66.7ms/p95 100ms。別ウィンドウの軽量RAF p95は中央値16.8ms（最大33.3ms）で、保存した500件の改修前表示値33.4ms以下。初回操作可能までの時間は100件中央値1,249ms（最大1,458ms）、500件中央値935ms（最大1,005ms）で、全測定が1.5秒基準を満たした。100件・500件とも非表示中は3回すべてアプリフレーム0、追加画像要求0、別ウィンドウp95の増分中央値0〜0.1ms。通常500件の別ウィンドウp95は中央値16.8msだが、旧基準も同じ別ウィンドウ測定ではなく、SwiftShader固有の変動があるため絶対的な他タブ改善とは断定しない。

旧基準500件は約45.5FPSで継続描画し、合成環境のChromium全プロセスCPU増分が大きかった。6 draw calls、6 geometries、1 textureの状態は維持されており、描画呼び出し数が原因ではない。FPS上限は描画/シェーダー処理回数とそのCPU/GPUプロセス負荷を抑える根拠があり、0.35解像度はSwiftShaderでさらに負荷を下げる選択肢として計測した。ただしGPUタイマークエリによるシェーダー内訳は未取得のため、個別GLSL演算の寄与までは確定していない。

画像は合成500件で最大4要求並列、読み込み完了まで3回中央値6.77秒。画像取得中も操作可能で、失敗時はプレースホルダーへ切り替える。クリック応答p95は500件で3回中央値8.1ms。再生成4回後も6 geometries/1 texture、JS heap約4.66〜4.70MBで安定。低負荷モードの別ウィンドウRAFは中央値16.8ms。Windowsの別アプリ/実GPU競合はSwiftShaderでは評価できない。

Windows側の計測スクリプトからANGLEのNVIDIA GeForce RTX 5070 / Direct3D11 rendererは識別できたが、document.hasFocus=true/hidden=falseでもアプリFPSは0.5〜1、約2秒間のフレームサンプルは1件だった。前面描画を確認できないため、このFPS値は無効として捨てた。OS全体のCPU/GPU、物理VRAM、他アプリへの影響は未確認。`playground/perf/windows-gpu.cjs` で別プロファイルを使う測定手順をREADMEに記載した。計測専用Vivaldiと一時Playwright依存は終了・削除済み。

### 検証環境

- `npm run typecheck`、`npm run build`、`npm run build:demo`: 成功。Viteは通常約670KB（gzip約166KB）、デモ約671KB（gzip約167KB）のJS chunk警告を表示する。
- Playwright通常: 8件成功。100/500描画・フレーム間隔・FPS・購読・検索・一覧表示・ドラッグ・タブ停止/復帰を確認。
- Playwright次期改修回帰: 8件成功。姿勢分離、AABBクリック、3ウィンドウ、重なり順/移動/選択解除、音声停止、静止時と非フォーカス時の描画停止、XSS文字列をHTMLとして実行しないことを確認。
- Playwright公開デモ: 1件成功。APIへ接続せず合成データだけを表示。
- `.venv/bin/python -m pytest -q`: 18件成功。Starlette/httpxの非致命的な非推奨警告1件。
- 性能計測3回の受け入れスクリプト: 初回表示1.5秒、アプリフレームp95 150ms、画像同時取得4件、クリックp95 25msなどを確認し成功。実行例は `node perf/accept.mjs perf/baseline.json <run-a.json> <run-b.json> <run-c.json>`。測定JSONはローカルの `/tmp` に置き、Gitへ含めていない。
- RSS本文HTMLをAPI応答から除外する変更をソースに用意し、テキスト要約だけを返すテストを追加。サムネイルのprivate/loopback IP・不許可URL拒否のテストもある。Miniflux APIキーはサーバー側だけに保持し、フィード認証欄は応答から除外。この準備段階では本番イメージを再ビルド・適用していない。

### 個人運用の調査・確認

- Docker ComposeのB-feed、Miniflux、PostgreSQLはhealthy。ホストへのbindはB-feed `127.0.0.1:8765`、Miniflux `127.0.0.1:8081`、PostgreSQLはポート非公開。
- MinifluxとDBを再起動し、B-feedのMiniflux API接続と既存記事総数が再起動前後で維持されたことを集計値だけで確認。記事タイトル、本文、購読一覧を作業記録に含めていない。
- `scripts/backup-bfeed.sh` のDBアーカイブを作成し、権限600とPostgreSQLアーカイブ形式を確認。`pg_restore` の標準入力指定に不具合を見つけて修正し、隔離した合成PostgreSQLでdump→変更→restore→値復元を確認。本番DBへの復元は実施していない。
- `systemd --user` の `b-feed.service` はenabled/active。WindowsスタートアップショートカットとDocker Desktopのサインイン時起動を確認。Windows/WSLの完全再起動テストは未実施。
- Windows Tailscale Serveの `:8443` でHTTPS応答200を確認。tailnet限定で、Funnel/インターネット公開ではない。個人用URLはプライベート情報のためこのGit管理文書には保存せず、READMEの `tailscale serve status` で確認する。
- RSS本文HTMLはブラウザーへ送らず、画面は要約をテキストとして表示。URL取得は公開HTTP(S)、非redirect、MIME/サイズ/timeoutを検証する。Miniflux APIに個人セッション認証はなく、アクセス境界はWindows Tailscale Serveとtailnet ACL。共有tailnetは本人端末に絞る必要がある。
- 実際のMiniflux API接続は確認したが、個人購読へ変更を加える収集/既読/購読操作は行っていない。フィード追加・停止・再開等は合成テストデータで確認する。実RSSの新規登録・検索・既読操作を含むend-to-endは未確認。
- GitHub Pagesの公開範囲を変更するpush/deployは今回行わない。現行の公開デモと個人用本番環境は分離したまま。

## 前回Goalの完了履歴

8項目の実装・ローカル検証を完了し、公開許可後にGitHub Pagesへ公開。Actionsと公開URLの動作を確認済み。

### 達成状況

| 要件 | 実装・確認 |
| --- | --- |
| 描画負荷 | 非表示タブでrequestAnimationFrameを停止し、復帰時に再開。軌道・浮遊・回転は頂点シェーダーで処理し、低消費電力rendererとpixel ratio上限0.85を設定。描画ループは表示要素だけを更新する。 |
| 一軸回転 | 横ドラッグで記事と軌道を中心固定のY軸回転。カメラと相対配置は固定し、速度に応じた慣性を減衰。 |
| 設定パネル | トップバー直下に配置。390×520画面でパネル内スクロールから全設定へ到達することを確認。 |
| 購読管理 | Miniflux連携で一覧・URL追加・停止・再開。停止はdisabled更新で、フィード削除APIを使わない。API応答から認証欄を除外。 |
| クリック | 画面投影後のシルエットと奥行きから最前面を選択。ドラッグ後の誤クリック抑止、フレーム単位のhover判定、即時詳細表示を確認。 |
| メディア形状 | GLSLで映像フィルム、音楽レコード、記事新聞、写真の形状を描き分ける。 |
| 読込 | 32pxセルの24×24 atlas（576枠、最大表示500件）、最大6並列の遅延画像読込、失敗時のプレースホルダー、URL別Promiseキャッシュ。設定変更時の不要な画像再読込を抑制。 |
| Pages | 合成データだけの静的デモ、スクリーンショット、README、GitHub Actions workflowを公開。公開URLとブラウザ動作を確認。 |

### 前回の性能計測

1280×720、Playwright Chromium ANGLE/SwiftShader、合成データで計測。改修後は性能テストを3回実行し、起動時間と起動直後・1秒待機後の各1.2秒計測の中央値を記録した。

| 件数 | 改修前 起動ms / FPS / p95 ms | 改修後 起動ms | 改修後 初回 FPS / p95 ms | 改修後 1秒後 FPS / p95 ms | 1秒後のScript / Task / JS heap |
| --- | --- | --- | --- | --- | --- |
| 100 | 576 / 57 / 33.3 | 500 | 23 / 166.7 | 45 / 50 | 18ms / 50ms / 6.0MB |
| 500 | 889 / 23 / 200 | 720 | 31 / 116.7 | 18 / 100 | 7ms / 60ms / 9.6MB |

改修後は6 draw calls、6 geometries、1 texture。atlasキャンバスは1024×1024から768×768へ縮小し、32pxセル576枠を確保した。初回TaskDurationはatlas転送を含み、3回の中央値で100件688ms、500件1071ms。GPU使用率と実VRAM量は取得できなかった。

SwiftShaderはソフトウェア描画で、500件の定常値中央値は18FPS。60FPS目標をこの環境では達成していない。一般的な内蔵GPUでの性能は未確認。改修前の数値はGoal開始時の計測で、改修後は初回と定常を分ける計測に変更した。改修前ソースは保存されておらず、厳密な同条件再計測はできないため、数値差を確定的な改善率として扱わない。

頂点シェーダーの三角関数をCPU側の行列更新へ移す試験は、500件の定常値が20FPSのままでScript CPU時間が増えたため不採用。pixel ratio上限を0.55にする試験も3回行い、500件の定常値中央値は21FPSで通常値とほぼ同じだった。画像がぼやけるため不採用とし、既定の0.85を維持した。

### 前回の検証とデータ保全

- npm --prefix playground run typecheck: 成功。
- npm --prefix playground run build: 成功。JavaScript 656KB（gzip 162KB）。Viteの500KB chunk警告あり。
- Playwright通常テスト: 8件成功。100/500件の性能計測、検索・メディア・追加読込・購読操作・ドラッグ・タブ復帰・狭い画面を確認。実行環境にはChromiumの共有ライブラリがなかったため、必要な3パッケージを一時ディレクトリへ展開して実行。OSへのインストールはしていない。
- Playwright Pagesデモテスト: 1件成功。合成データを表示し、/apiへ接続しないことを確認。
- npm --prefix playground run build:demo: 成功。Pages用/b-feed/ base。
- GitHub Actions run [47955586374](https://github.com/oGkz99/b-feed/actions/runs/47955586374) のbuildとdeployが成功。初回deployは環境許可ブランチ不一致で失敗したため、default branch `master`だけを許可する設定に修正してdeploy jobを再実行。
- .venv/bin/python -m pytest -q: 18件成功。Starlette TestClient互換性の非致命的警告が1件。
- 購読APIを一時Miniflux 2.3.6 + PostgreSQLと合成RSSで統合確認。追加・停止・記事保持・再開を検証し、試験用DBを破棄。
- 実Minifluxの購読と記事総数は試験前後で不変。購読名・件数は記録に残さない。data/の中身は読んでいない。
- 実Minifluxから外部サイトへの接続はtimeout、ローカル試験RSSはMinifluxのSSRF保護に拒否された。実データや本番設定を変更せず、一時Minifluxで代替検証した。

### 前回の公開監査

- GitHubユーザーogkz99の公開リポジトリb-feedを作成し、Pagesのbuild_typeをworkflowに設定。公開URL https://ogkz99.github.io/b-feed/ はHTTP 200。Playwrightからも合成64件の表示、メディア表示、/api未接続、ページエラー0件を確認。
- 公開候補は59ファイル。 .env、data/、DB、node_modules、dist、テスト結果は含めない。デモは合成データとコード生成SVGのみ。
- Git履歴と公開候補のテキストファイルを点検。秘密値のパターン候補はすべて.env.exampleの置換用文字列、またはアプリ・合成テスト内のトークン変数で、実鍵は確認されなかった。data/は検査のためにも読み込んでいない。
- sources.tomlには公開サイトの既定情報源一覧がある。個人購読一覧や記事履歴ではない。
- npm依存のライセンス表記はMIT 22、Apache-2.0 5、BSD-3-Clause 2、ISC 1。Pythonの直接依存もMIT/BSD/Apache系。npm依存のライセンス表記欠落なし。第三者の画像・フォント・音声は使っていない。
- ルートにLICENSEはなく、プロジェクトコードの再利用許諾は指定していない。
- GitHub CLIは認証済み。ユーザーの公開許可後に公開候補をpushし、Pages SourceをGitHub Actionsに設定。公開後の直接確認を完了。

### 前回の試用

http://localhost:5173 で開発画面を試用可能。Vite、B-feed API (http://localhost:8765)、Miniflux (http://localhost:8081)は稼働中。Windows側ブラウザと実GPUでの最終確認は未実施。
