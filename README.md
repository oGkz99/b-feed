# B-feed

Miniflux と PostgreSQL で RSS/Atom を収集・保管し、Three.js の太陽系型画面で探索する個人用 RSS リーダーです。記事を選別する前に、動くサムネイルから映像・音楽・画像・記事へ触れる体験を中心にしています。

3D探索では横ドラッグで軌道を回転し、マウスホイールで拡大・縮小します。「さらに読み込む」ボタンで記事を追加できます。

「銀河全体」ではドラッグで移動し、ホイールでカーソル付近に接近します。惑星系の一覧やミニマップからも移動できます。「惑星系を管理」では購読先を選んで配置を作り、星座名を付けてまとめられます。既存の購読はMinifluxの購読管理から変更できます。観測地点は使用中のブラウザーに保存されます。

銀河の配置はB-feedのDockerボリュームに保存されます。バックアップスクリプトは、配置がある場合にMinifluxのダンプと同じ日時の `galaxy-*.sqlite3` を出力します。従来の表示へは銀河画面の「従来の惑星系」で戻れます。

## 公開デモ

[GitHub Pages デモ](https://ogkz99.github.io/b-feed/) は合成サンプルだけを使います。個人用のフィード、API、データベースには接続しません。

![B-feed 公開デモ](docs/images/b-feed-demo.png)

## 個人用の本番環境

本番環境は Docker Compose で動作し、B-feed API と Miniflux は `127.0.0.1` にだけバインドします。PostgreSQL はホストへポート公開しません。Tailscale Serve を通した HTTPS は tailnet 内からのみ利用します。Tailscale Funnel や一般公開は使いません。

普段使う URL は Windows PowerShell で `tailscale serve status` を実行して確認します。この環境では `https://<Tailscale のホスト名>:8443/` です。個人用 URL はこの公開 README や GitHub Pages に記載しません。既存の Tailscale Serve 設定がある場合は、別の HTTPS ポートを使い、既存ルートを置き換えないでください。

### Windows / WSL2 の起動設定

1. Docker Desktop の「Windows サインイン時に Docker Desktop を起動」と、利用する WSL ディストリビューションの統合を有効にします。
2. WSL で `./scripts/install-autostart.sh` を一度実行します。ユーザー systemd に B-feed の起動・停止を登録し、ログアウト後も起動を保つ linger を有効にします。
3. WSL のプロジェクトルートから `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w ./scripts/install-windows-autostart.ps1)"` を一度実行します。Windows のスタートアップから既定の WSL ディストリビューションを起動します。
4. Windows 側の Tailscale が起動していることを確認し、必要なら PowerShell で次を実行します。

   ```powershell
   tailscale serve --bg --https 8443 http://127.0.0.1:8765
   tailscale serve status
   ```

このセットアップはホストの起動時にサービスを開始します。Windows/WSL の再起動そのものを行う試験は未実施です。初回セットアップ後に Windows から固定 HTTPS URL を開けることと、以下のローカル確認を行ってください。

### 起動・停止・更新

```bash
./scripts/start-services.sh
curl -fsS http://127.0.0.1:8765/api/status
```

停止はデータを削除しません。

```bash
./scripts/stop-services.sh
```

更新はイメージ取得、B-feed の再ビルド、Compose サービスの再作成を行います。named volume は削除しません。

```bash
./scripts/update-services.sh
```

Compose の状態、ログ、Miniflux の管理画面は次で確認できます。

```bash
docker compose ps
docker compose logs --tail=100 bfeed miniflux db
```

Miniflux は初期設定で 60 分ごとに購読先を巡回します。B-feed の一覧から個別フィードの再取得や全件更新も実行できます。

### バックアップと復元

Miniflux の購読先、記事、既読状態、カテゴリは PostgreSQL にあります。バックアップはリポジトリ内の `backups/` に作られ、ファイル権限は所有者だけの読み書きになります。このディレクトリは Git 対象外です。

```bash
./scripts/backup-bfeed.sh
```

指定したバックアップへ復元する前に、スクリプトは現在の DB も新しいバックアップへ保存します。復元中は B-feed と Miniflux を停止します。

```bash
./scripts/restore-bfeed.sh backups/miniflux-YYYYMMDDTHHMMSSZ.dump
```

復旧用バックアップは WSL/PC の故障でも失われない安全な別媒体へ保管してください。復元手順は隔離した合成 DB で試験します。本番 DB に対する復元は実データを置き換えるため、入力したバックアップの日時・名前を確認してから実行します。

`MINIFLUX_API_TOKEN`、パスワードを含む `.env` は安全に別途保管してください。演出設定・表示モード・検索条件はブラウザの localStorage にあります。演出設定は設定パネルから JSON に書き出せます。JSON を別途保存すると、ブラウザープロファイルを失った場合も再利用できます。閲覧状態とお気に入りは Miniflux に保存されます。

## 開発と検証

```bash
cd playground
npm ci
npm run typecheck
npm test
npm run build
npm run test:demo
npm run build:demo
```

Python API のテストはリポジトリ直下で `.venv/bin/python -m pytest -q` を実行します。開発 UI は `cd playground && npm run dev`、本番相当の統合環境は `./scripts/start-services.sh` で起動します。

### 性能計測

固定シードの合成 100/500 件を使い、初回描画までの時間、アプリと別ウィンドウのフレーム時間、Chromium プロセスごとの CPU 時間、起動後のヒープ、描画回数、GPU リソース数、クリック応答を記録します。受け入れスクリプトは3回以上の中央値を使い、初回操作可能まで1.5秒以下などを確認します。Playwright headless は SwiftShader によるソフトウェア描画であり、この結果は実 GPU 利用率や Windows 全体の消費電力ではありません。

```bash
cd playground
npm run perf:tabs -- /tmp/bfeed-perf.json
node perf/accept.mjs perf/baseline.json /tmp/run-a.json /tmp/run-b.json /tmp/run-c.json
```

Windows の実 GPU を見る任意の CDP 計測スクリプトは `playground/perf/windows-gpu.cjs` にあります。通常のプロファイルを避けた別の Vivaldi を、リモートデバッグポート付きで起動します。

```powershell
vivaldi.exe --user-data-dir="$env:TEMP\bfeed-gpu-test" --remote-debugging-port=9224 http://127.0.0.1:5173
```

この計測用プロファイルのブラウザーを画面上で前面にしてから、Windows Node.js で `@playwright/test` を利用できる環境からスクリプトを実行します。必要なら `BFEED_CDP_URL`、`BFEED_URL`、`BFEED_PLAYWRIGHT_PACKAGE` でCDP URL、アプリURL、Playwrightモジュールを指定します。renderer名とfocus/visibilityも出力されます。ウィンドウが他のウィンドウに隠れているなど、実際に前面表示されていない計測値は実GPUの前面性能として扱いません。

## 詳細

- [開発目標](GOALS.md)
- [技術構成・運用境界](docs/ARCHITECTURE.md)
- [達成状況・計測結果・未確認事項](docs/PROGRESS.md)
