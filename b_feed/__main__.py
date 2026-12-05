import argparse
import fcntl
import sys
from datetime import datetime
from pathlib import Path

import httpx

from b_feed.collect import collect, load_sources
from b_feed.db import connect, data_dir
from b_feed.discord import import_file
from b_feed.embeddings import prepare_embeddings


def import_discord(root, directory):
    directory = directory or root / "import" / "discord"
    if not directory.is_dir():
        print("Discord JSON の取り込み先を確認してください。", file=sys.stderr)
        return 1
    files = sorted(path for path in directory.rglob("*.json") if path.is_file())
    total = failures = 0
    with connect(root) as conn:
        for path in files:
            try:
                total += import_file(conn, path)
            except (OSError, ValueError):
                failures += 1
    print(f"対象 {len(files)}ファイル、処理した投稿 {total}件、解析エラー {failures}ファイル")
    return int(bool(failures))


def run_collection(root, path, embeddings, min_interval):
    try:
        sources = load_sources(path)
    except (OSError, ValueError, KeyError, TypeError):
        print("情報源の設定ファイルを確認してください。", file=sys.stderr)
        return 1
    if not sources:
        print("情報源が登録されていません。", file=sys.stderr)
        return 1

    root.mkdir(parents=True, exist_ok=True)
    with (root / "collect.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("収集は実行中です。")
            return 0

        with connect(root) as conn:
            pending = []
            now = datetime.now().timestamp()
            # A scheduled process may start slightly early or late.
            interval_seconds = max(0, min_interval * 60 - 60)
            for source in sources:
                state = conn.execute("SELECT attempted, error FROM source_runs WHERE url=?", (source.url,)).fetchone()
                if not state or state["error"] or now - datetime.fromisoformat(
                    state["attempted"]
                ).timestamp() >= interval_seconds:
                    pending.append(source)
            if not pending:
                print("収集間隔内のためスキップします。")
                return 0
            outcomes = collect(conn, pending)
            failures = sum(not success for success, _ in outcomes)
            if embeddings:
                try:
                    prepare_embeddings(conn)
                except (httpx.HTTPError, ValueError, KeyError, TypeError):
                    print("ローカル埋め込みを更新できませんでした。保存済みの情報で推薦を続けます。", file=sys.stderr)
    print(f"収集した候補 {sum(count for _, count in outcomes)}件、取得エラー {failures}件")
    return int(bool(failures))


def main():
    parser = argparse.ArgumentParser(description="B-feed")
    parser.add_argument("--data-dir", type=Path, default=data_dir())
    subcommands = parser.add_subparsers(dest="command", required=True)
    serve = subcommands.add_parser("serve", help="ローカルでホームを開く")
    serve.add_argument("--port", type=int, default=8765)
    discord = subcommands.add_parser("import-discord", help="DiscordChatExporter の JSON を取り込む")
    discord.add_argument("--from-dir", type=Path)
    collection = subcommands.add_parser("collect", help="公開情報源を１回収集する")
    collection.add_argument("--sources", type=Path, default=Path("sources.toml"))
    collection.add_argument("--embeddings", action="store_true")
    collection.add_argument("--min-interval", type=int, default=0, metavar="MINUTES")
    subcommands.add_parser("embed", help="ローカルの Ollama で埋め込みを更新する")
    scheduler = subcommands.add_parser("schedule", help="Windows 自動収集の設定を生成する")
    scheduler.add_argument("--distribution")
    scheduler.add_argument("--interval-hours", type=int, default=3)
    scheduler.add_argument("--embeddings", action="store_true")
    scheduler.add_argument("--xml-out", type=Path)
    scheduler.add_argument("--register", action="store_true")
    args = parser.parse_args()

    if args.command == "serve":
        import uvicorn
        from b_feed.web import create_app

        uvicorn.run(create_app(args.data_dir), host="127.0.0.1", port=args.port, access_log=False)
        return 0
    if args.command == "import-discord":
        return import_discord(args.data_dir, args.from_dir)
    if args.command == "collect":
        try:
            return run_collection(args.data_dir, args.sources, args.embeddings, args.min_interval)
        except KeyboardInterrupt:
            print("収集を中断しました。保存済みの候補は次回も利用できます。", file=sys.stderr)
            return 130
    if args.command == "schedule":
        from b_feed.schedule import schedule

        try:
            return schedule(
                args.data_dir, args.distribution, args.interval_hours,
                args.embeddings, args.register, args.xml_out,
            )
        except (OSError, RuntimeError) as error:
            print(f"Windows 自動収集の設定に失敗しました。{error}", file=sys.stderr)
            return 1
    with connect(args.data_dir) as conn:
        try:
            count = prepare_embeddings(conn)
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            print("ローカルの Ollama と bge-m3 の設定を確認してください。", file=sys.stderr)
            return 1
    print(f"埋め込みを {count}件追加しました。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
