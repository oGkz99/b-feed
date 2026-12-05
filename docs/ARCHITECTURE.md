# 技術構成

初期版の構成。推薦品質と実機での性能に応じて見直す。

## ローカルアプリ

- Python 3.12、FastAPI、Jinja2、SQLite を採用した。PC 向けの一覧とフォームをサーバー側で描画し、単一のアプリとして管理する。DB は `data/` 以下に置く。履歴検索を追加する段階では FTS5 を候補とし、3 文字未満の部分一致にも対応できる方法を検討する。 [FastAPI のテンプレート](https://fastapi.tiangolo.com/advanced/templates/) · [SQLite FTS5](https://sqlite.org/fts5.html#the_trigram_tokenizer)

## バックグラウンド運用

- Windows タスク スケジューラを採用した。WSL をセットアップした Windows ユーザーのログオン時と定期実行をきっかけに、`wsl.exe` が指定したディストリビューションで公開収集用の CLI を一度実行する。タスクは WSL から `b_feed schedule --register` で登録でき、Web サーバーの起動から独立している。 [Windows からの WSL コマンド実行](https://learn.microsoft.com/en-us/windows/dev-environment/wsl-interop) · [タスクの XML 登録](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/schtasks-create)
- Windows を起動してログオンした後やスリープ復帰後に、未処理の範囲を一度の収集で補う。初期案では PC を収集のためにスリープから復帰させない。ログオフ中の実行は要否と実現条件を確認してから決める。 [タスク スケジューラの遅延実行](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-startwhenavailable)
- 前回完了時刻、情報源ごとの取得状態、失敗を SQLite に保存する。起動時の補完と定期ジョブが重なっても多重実行せず、中断した処理は再試行できる形にする。収集や推論が失敗した場合も、前回選定した候補はホームで見られるようにする。 [タスク スケジューラの多重起動ポリシー](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-multipleinstances)
- 収集で得た候補、ホームに表示中の一覧とその順序、紹介済みの履歴を SQLite で保持する。「更新」では表示中の一覧の切り替えと紹介履歴への記録を同じトランザクションで行う。同じ一覧からの二重送信では１回だけ切り替える。
- 手元の候補が少ないときは Web から公開収集を起動する。所定の件数が足りず更新を保留した場合は、ブラウザがローカルの収集状況を確認し、完了後に１度だけ選定を再試行する。公開収集は CLI と同じ排他ロックを利用する。

## Discord の取り込みと関心分析

- 公式の JSON 出力コードを参考に、チャンネル、投稿 ID、日時、本文、埋め込みなどを想定した合成データを作る。同じ投稿 ID を再取り込みしても重複させず、編集済みの投稿を反映できるようにする。取り込みはネット接続なしで行う。 [DiscordChatExporter の JSON 出力コード](https://github.com/Tyrrrz/DiscordChatExporter/blob/prime/DiscordChatExporter.Core/Exporting/JsonMessageWriter.cs)
- リンクの保存、コメント付きの紹介、リンクのないメモを区別する。投稿本文と埋め込みのタイトル・説明を同じ文脈として扱い、チャンネル別に最近180日とそれ以前の関心を集計する。投稿 ID はローカルで保持する。
- 多言語の意味類似度には BGE-M3 を候補にする。生成モデルを使う場合は、収集済みの根拠から話題や推薦理由を日本語にまとめる用途で比較する。まず合成の日本語・英語の候補で関連順、時間、メモの有無による差を検証する。Ollama を使う場合はクラウド機能を無効にし、ローカル接続だけを使う。GPU が使える状態で CPU と GPU の処理時間・メモリ使用量を計測してからモデルを決める。 [BGE-M3](https://ollama.com/library/bge-m3) · [Ollama のクラウド設定](https://github.com/ollama/ollama/blob/main/docs/cloud.mdx) · [Ollama の GPU 対応](https://github.com/ollama/ollama/blob/main/docs/gpu.mdx)

## 公開情報の収集と照合

- 公開情報源は `sources.toml` で管理する。RSS/Atom を feedparser で処理し、公開ページの抜粋は Trafilatura とページの記載から取得する。過去の作品・資料はサイトのアーカイブ一覧や公開目録から収集する。日本語と英語の情報源を同梱し、抜粋は原文で表示する。 [feedparser の条件付き取得](https://feedparser.readthedocs.io/en/latest/http-etag/) · [Trafilatura](https://trafilatura.readthedocs.io/en/latest/corefunctions.html) · [IndieWeb の情報源案内](https://indieweb.org/discovery)
- 収集処理には事前に定めた公開情報源と公開サイトから得た URL のみを渡す。Discord 内の URL や履歴から作った検索語は外部へ渡さず、公開候補との照合にローカルで使用する。Web 検索の導入時もこの境界を守る。SearXNG を使う場合は上流検索エンジンへの問い合わせを伴う。 [SearXNG の検索動作](https://docs.searxng.org/user/search-syntax.html)
- 候補に取得元、到達した URL、確認時刻、公開日とその根拠を持たせる。公開日が取得できなければ不明とし、HTTP で到達できただけのページを作品の存在確認に使わない。候補と保存・推薦履歴は URL の正規化や情報源の作品 ID で照合し、意味類似度だけで同一作品と断定しない。
- 設定で許可した一覧ページを SQLite に記録し、後続の収集で続きを取得する。公開候補を選ぶ際はサイト単位の上限を設け、除外したホストとそのサブドメインの候補を表示・選定から外す。
