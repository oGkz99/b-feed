# 開発状況

## 現在のGoal

8項目の実装・ローカル検証を完了し、公開許可後にGitHub Pagesへ公開。Actionsと公開URLの動作を確認済み。

## 達成状況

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

## 性能計測

1280×720、Playwright Chromium ANGLE/SwiftShader、合成データで計測。改修後は性能テストを3回実行し、起動時間と起動直後・1秒待機後の各1.2秒計測の中央値を記録した。

| 件数 | 改修前 起動ms / FPS / p95 ms | 改修後 起動ms | 改修後 初回 FPS / p95 ms | 改修後 1秒後 FPS / p95 ms | 1秒後のScript / Task / JS heap |
| --- | --- | --- | --- | --- | --- |
| 100 | 576 / 57 / 33.3 | 500 | 23 / 166.7 | 45 / 50 | 18ms / 50ms / 6.0MB |
| 500 | 889 / 23 / 200 | 720 | 31 / 116.7 | 18 / 100 | 7ms / 60ms / 9.6MB |

改修後は6 draw calls、6 geometries、1 texture。atlasキャンバスは1024×1024から768×768へ縮小し、32pxセル576枠を確保した。初回TaskDurationはatlas転送を含み、3回の中央値で100件688ms、500件1071ms。GPU使用率と実VRAM量は取得できなかった。

SwiftShaderはソフトウェア描画で、500件の定常値中央値は18FPS。60FPS目標をこの環境では達成していない。一般的な内蔵GPUでの性能は未確認。改修前の数値はGoal開始時の計測で、改修後は初回と定常を分ける計測に変更した。改修前ソースは保存されておらず、厳密な同条件再計測はできないため、数値差を確定的な改善率として扱わない。

頂点シェーダーの三角関数をCPU側の行列更新へ移す試験は、500件の定常値が20FPSのままでScript CPU時間が増えたため不採用。pixel ratio上限を0.55にする試験も3回行い、500件の定常値中央値は21FPSで通常値とほぼ同じだった。画像がぼやけるため不採用とし、既定の0.85を維持した。

## 検証とデータ保全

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

## 公開監査

- GitHubユーザーogkz99の公開リポジトリb-feedを作成し、Pagesのbuild_typeをworkflowに設定。公開URL https://ogkz99.github.io/b-feed/ はHTTP 200。Playwrightからも合成64件の表示、メディア表示、/api未接続、ページエラー0件を確認。
- 公開候補は59ファイル。 .env、data/、DB、node_modules、dist、テスト結果は含めない。デモは合成データとコード生成SVGのみ。
- Git履歴と公開候補のテキストファイルを点検。秘密値のパターン候補はすべて.env.exampleの置換用文字列、またはアプリ・合成テスト内のトークン変数で、実鍵は確認されなかった。data/は検査のためにも読み込んでいない。
- sources.tomlには公開サイトの既定情報源一覧がある。個人購読一覧や記事履歴ではない。
- npm依存のライセンス表記はMIT 22、Apache-2.0 5、BSD-3-Clause 2、ISC 1。Pythonの直接依存もMIT/BSD/Apache系。npm依存のライセンス表記欠落なし。第三者の画像・フォント・音声は使っていない。
- ルートにLICENSEはなく、プロジェクトコードの再利用許諾は指定していない。
- GitHub CLIは認証済み。ユーザーの公開許可後に公開候補をpushし、Pages SourceをGitHub Actionsに設定。公開後の直接確認を完了。

## 試用

http://localhost:5173 で開発画面を試用可能。Vite、B-feed API (http://localhost:8765)、Miniflux (http://localhost:8081)は稼働中。Windows側ブラウザと実GPUでの最終確認は未実施。
