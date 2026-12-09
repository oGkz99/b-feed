import argparse
import os
import sys
from pathlib import Path

import httpx

from b_feed.db import connect, data_dir
from b_feed.discord import import_file
from b_feed.embeddings import prepare_embeddings
from b_feed.jobs import run_collection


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


def main():
    parser = argparse.ArgumentParser(description="B-feed")
    parser.add_argument("--data-dir", type=Path, default=data_dir())
    subcommands = parser.add_subparsers(dest="command", required=True)
    serve = subcommands.add_parser("serve", help="ローカルでホームを開く")
    serve.add_argument("--port", type=int, default=8765)
    serve.add_argument("--sources", type=Path, default=Path("sources.toml"))
    rss = subcommands.add_parser("rss", help="Miniflux連携の3D RSS探索画面を起動する")
    rss.add_argument("--port", type=int)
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

        uvicorn.run(create_app(args.data_dir, args.sources), host="127.0.0.1", port=args.port, access_log=False)
        return 0
    if args.command == "rss":
        # Composeと共有する単純なKEY=VALUE形式の.envを読む。既存の環境変数を優先する。
        env_path = Path(".env")
        if env_path.is_file():
            for line in env_path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, value = line.split("=", 1)
                    os.environ.setdefault(key.strip(), value.strip().strip("\"'"))
        import uvicorn
        from b_feed.rss_app import create_rss_app

        uvicorn.run(
            create_rss_app(data_root=Path(os.environ.get("BFEED_DATA_DIR", args.data_dir))),
            host=os.environ.get("BFEED_HOST", "127.0.0.1"),
            port=args.port or int(os.environ.get("BFEED_PORT", "8765")), access_log=False,
        )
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
