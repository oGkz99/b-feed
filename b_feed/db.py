import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, channel TEXT NOT NULL, posted TEXT NOT NULL,
    kind TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_urls (
    post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
    url TEXT NOT NULL, PRIMARY KEY (post_id, url)
);
CREATE INDEX IF NOT EXISTS saved_url_lookup ON saved_urls(url);
CREATE TABLE IF NOT EXISTS candidates (
    url TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL,
    source TEXT NOT NULL, kind TEXT NOT NULL, published TEXT,
    date_evidence TEXT, checked TEXT NOT NULL, valid INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS issue_items (
    issue_id INTEGER REFERENCES issues(id), position INTEGER NOT NULL,
    url TEXT REFERENCES candidates(url), reason TEXT NOT NULL,
    PRIMARY KEY (issue_id, position), UNIQUE (url)
);
CREATE TABLE IF NOT EXISTS feedback (
    url TEXT PRIMARY KEY REFERENCES candidates(url),
    value INTEGER NOT NULL CHECK (value IN (-1, 1))
);
CREATE TABLE IF NOT EXISTS source_runs (
    url TEXT PRIMARY KEY, attempted TEXT NOT NULL, succeeded TEXT,
    error TEXT, etag TEXT, modified TEXT, cursor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS source_items (
    source_url TEXT NOT NULL, item_url TEXT NOT NULL, cand_url TEXT REFERENCES candidates(url),
    PRIMARY KEY (source_url, item_url)
);
CREATE TABLE IF NOT EXISTS archive_indexes (
    source_url TEXT NOT NULL, page_url TEXT NOT NULL, pending INTEGER NOT NULL DEFAULT 1,
    checked TEXT, PRIMARY KEY (source_url, page_url)
);
CREATE TABLE IF NOT EXISTS embeddings (
    model TEXT NOT NULL, digest TEXT NOT NULL, vector TEXT NOT NULL,
    PRIMARY KEY (model, digest)
);
"""


def data_dir():
    return Path(os.environ.get("B_FEED_DATA", "data"))


@contextmanager
def connect(root=None):
    root = root if root is not None else data_dir()
    root.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(root / "b-feed.sqlite3", timeout=20)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()
