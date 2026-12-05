import fcntl
import sys
from datetime import datetime

import httpx

from b_feed.collect import collect, load_sources
from b_feed.db import connect
from b_feed.embeddings import prepare_embeddings


def collection_running(root):
    try:
        with (root / "collect.lock").open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except FileNotFoundError:
        return False
    except BlockingIOError:
        return True
    return False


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
