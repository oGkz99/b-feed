# B-feed

MinifluxにRSS/Atomの収集と保管を任せ、Three.jsの太陽系型画面で文化コンテンツを眺める個人用RSS探索サイトです。記事を読む前に選別せず、動くサムネイルから映像・音楽・画像・記事へ直感的に入れる体験を目指しています。描画はThree.js、TypeScript、Vite、GLSLを使い、PixiJSは採用していません。

## 公開デモ

[B-feed GitHub Pagesデモ](https://ogkz99.github.io/b-feed/)（公開前。ユーザー確認後に公開します）

デモは合成サンプルだけを使い、Minifluxや個人データを必要としません。

![B-feed公開デモの画面](docs/images/b-feed-demo.png)

## ローカル起動

1. `.env.example`を`.env`にコピーし、ローカル用パスワードとMiniflux APIキーを設定します。
2. MinifluxとPostgreSQLを起動します。

   ```bash
   docker compose up -d
   ```

3. Minifluxの`http://localhost:8081`でAPIキーを作成し、`.env`に保存します。
4. B-feed APIを起動します。

   ```bash
   ./scripts/run-bfeed.sh
   ```

5. 別ターミナルでフロントエンドを起動します。

   ```bash
   cd playground
   npm ci
   npm run dev
   ```

ブラウザで `http://localhost:5173` を開きます。WSL2ではこのURLをWindows側ブラウザから開けます。

本番ビルドをローカル確認する場合は、`cd playground && npm run build`の後、APIの`http://localhost:8765`を開きます。

## 公開デモのビルド

`cd playground && npm ci && npm run build:demo`でGitHub Pages用の静的デモを`playground/dist`に生成します。デモはローカル生成の合成データとインライン画像を使い、API接続を行いません。GitHub Actionsは型チェック、Playwright検証、ビルド後にPagesへ配置します。

## 検証

```bash
cd playground
npm run typecheck
npm test
npm run build
npm run test:demo
npm run build:demo
```

Python側はプロジェクトの仮想環境から`.venv/bin/python -m pytest -q`で確認します。

購読停止はMinifluxのフィードを無効化して巡回を止めます。フィードや取得済み記事を削除しません。デモには合成コンテンツのみを含みます。

詳細: [開発目標](GOALS.md) · [技術構成](docs/ARCHITECTURE.md) · [開発状況](docs/PROGRESS.md)
