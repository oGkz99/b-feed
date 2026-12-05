# B-feed

個人の Discord 収集履歴を手がかりに、まだ知らない作品・記事・資料・技術を発掘するローカル Web アプリです。ホームに約12件を固定表示し、「更新」で次の一覧に切り替えます。`Star` と `Down` は次の推薦の順位に反映します。

候補が足りないときは「更新」で追加収集を始め、完了後に次の一覧を選びます。新しい一覧は複数のサイトから選び、同じサイトからは最大４件です。

## 初回の起動

WSL2 / Ubuntu 24.04 のプロジェクト直下で実行します。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
mkdir -p data/import/discord
```

DiscordChatExporter の JSON を `data/import/discord/` に置き、次を実行します。エクスポートを追加したときも同じ取り込みコマンドを使えます。

```bash
.venv/bin/python -m b_feed import-discord
.venv/bin/python -m b_feed collect
.venv/bin/python -m b_feed serve
```

Windows のブラウザで [http://localhost:8765](http://localhost:8765) を開きます。初回の収集や情報源の内容によっては候補が12件に満たないことがあります。公開ページから抽出した概要は原文で表示します。公開日には公開ページまたは公式フィードで確認した日付を使います。

`collect` は取得中の情報源を順に表示します。途中で `Ctrl+C` を押した場合も、それまでに保存した候補は次回利用できます。

保存先は `data/b-feed.sqlite3` です。`data/` は Git の対象外です。取り込みと関心の分析はローカルで行い、公開情報の取得には `sources.toml` と収集先の公開ページが示す URL を使います。情報源の追加と、収集済みの候補から表示を外すホストの設定は [sources.toml](sources.toml) で行えます。

## バックグラウンド収集

WSL をセットアップした Windows アカウントで、プロジェクト直下からタスクを登録します。設定内容だけをファイルとして確認したい場合は、`--register` の代わりに `--xml-out /tmp/b-feed-task.xml` を指定します。

```bash
.venv/bin/python -m b_feed schedule --register
```

Windows のログオン時と３時間ごとに収集します。登録時に `--interval-hours` を指定すると間隔を変えられます。既定のタスク名は `B-feed Collector` です。この名前で登録済みなら、そのタスクを利用できます。実行結果は Windows タスク スケジューラ、収集の成功時刻とエラー件数はホームで確認できます。ログオフ中は次のログオンまで収集を待ちます。

## 任意のローカル埋め込み

関心の順位付けは標準構成で動作します。多言語の埋め込みを試す場合は、WSL の Ollama を `OLLAMA_NO_CLOUD=1 OLLAMA_HOST=127.0.0.1:11434 ollama serve` で起動し、別の端末で公開モデル `bge-m3` を用意します。 [Ollama のローカル設定](https://github.com/ollama/ollama/blob/main/docs/cloud.mdx)

```bash
ollama pull bge-m3
.venv/bin/python -m b_feed embed
```

以後の取得時にも埋め込みを更新するには `collect --embeddings` を使います。Windows タスクで有効にする場合も、ジョブの実行中に同じ WSL 内の Ollama が利用できるようにしたうえで、登録時に `--embeddings` を指定します。

## 開発資料

- [要求定義](docs/REQUIREMENTS.md)
- [機能仕様と検証項目](docs/SPECIFICATION.md)
- [技術構成](docs/ARCHITECTURE.md)
- [開発計画](docs/ROADMAP.md)
- [設計判断](docs/DECISIONS.md)
- [開発状況と再開手順](docs/PROGRESS.md)

テストは開発用の合成データで実行します。

```bash
.venv/bin/python -m pip install pytest
.venv/bin/python -m pytest -q
```

ローカル Ollama の準備後は、`.venv/bin/python -m tests.benchmark` で合成データを使った多言語推薦の比較を再実行できます。
