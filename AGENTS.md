# B-feed 開発ルール

- ユーザーへの応答、進捗、エラー、README と設計資料は日本語。コード識別子は一般的な英語名にする。
- `data/` はGit対象外。開発エージェントは実データ・分析結果を直接読まない。テストは合成データを使う。
- Discord JSON、関心プロファイル、認証情報を外部送信しない。費用発生・破壊的操作の前には確認する。
- 日常収集はMinifluxに任せ、API連携と表示に必要な独自コードだけを保つ。通常処理でLLMを呼ばない。
- 目標と段階別の合格条件は [GOALS.md](GOALS.md)、構成の決定は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) を参照。
- 実装後は関連する型チェック、ビルド、テストと、可能な範囲で実ブラウザ確認を行う。再開地点・実測値・未解決点は `docs/PROGRESS.md` に簡潔に残す。
- `playground/` はThree.js、TypeScript、Vite、GLSLを使う。PixiJSは採用しない。
