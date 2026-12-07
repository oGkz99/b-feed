# 設計判断

| 判断 | 理由 |
| --- | --- |
| Miniflux + PostgreSQLをComposeで使う | feed巡回・重複排除・OPML・購読先検出を既存OSSへ寄せる。 |
| Three.jsを維持する | 既存の軌道表現とGUIプリセットを再利用し、PixiJS/R3Fの追加を避ける。 |
| FastAPIを薄いローカル境界にする | Python依存を再利用し、Miniflux APIキーをブラウザへ出さずに既存画面と連携できる。 |
| ランダム取得にMinifluxのentry IDs APIを使う | ローカルに第二の全記事DBを作らず、read/unreadを含む保存済み記事から引ける。 |
| read/unreadの自動archiveを無効にする | 長期保存記事をランダム探索の母集団に残す。DB容量の増加は利用者が把握する。 |
| RSS-Bridge/RSSHubは必要時のみ | 初期構成の依存・保守箇所を増やさず、RSS無しサイトが現れてから具体例で評価する。 |
| 日常のLLM利用をしない | API費用と待ち時間を避ける。Discord分析と分類はローカルの語句/URL処理から始める。 |
| 実装は一つのCodex Goal内で段階化 | 合格条件を保ちながら、都度のGoal文作成と重複調査を減らす。 |
