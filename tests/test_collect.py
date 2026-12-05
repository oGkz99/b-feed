import sys

import httpx

from b_feed import collect as collector
from b_feed.__main__ import main
from b_feed.collect import Page, Source, collect_source
from b_feed.db import connect

ARCHIVE = "https://example.test/archive"
FIRST = "https://example.test/items/first"
SECOND = "https://example.test/items/second"
TERMINAL = "https://example.test/items/not-found"


class Pages:
    def __init__(self, pages):
        self.pages = pages
        self.requests = []

    def get(self, url, hosts, validators=None):
        self.requests.append((url, validators))
        body, status = self.pages[url]
        return Page(url, body.encode(), status, httpx.Headers({"Content-Type": "text/html"}))


def works_page(title, date_meta):
    return f"""<!doctype html><html lang="en"><head><title>{title}</title>
    {date_meta}</head><body><main><h1>{title}</h1><p>
    This is a long description of a fictional item in a local test.
    The work includes experimental animation, handwritten drawings and a musical score.
    </p></main></body></html>"""


def test_collection_persists_provenance_and_continues(tmp_path):
    responses = Pages({
        ARCHIVE: (f'<a href="{TERMINAL}">0</a><a href="{FIRST}">1</a><a href="{SECOND}">2</a>', 200),
        TERMINAL: ("", 404),
        FIRST: (works_page("Found footage", '<meta property="article:published_time" content="1999-10-05T00:00:00Z">'), 200),
        SECOND: (works_page("Silent animation", '<meta property="article:modified_time" content="2025-01-01">'), 200),
    })
    source = Source("Archive", ARCHIVE, frozenset({"example.test"}), "archive", "Animation", "/items/", 1)
    with connect(tmp_path) as conn:
        assert collect_source(conn, source, responses) == (True, 0)
        assert collect_source(conn, source, responses) == (True, 1)
        assert collect_source(conn, source, responses) == (True, 1)
        assert collect_source(conn, source, responses) == (True, 0)
        assert [url for url, _ in responses.requests].count(TERMINAL) == 1
        rows = {row["url"]: row for row in conn.execute("SELECT * FROM candidates")}
        assert list(rows) == [FIRST, SECOND]
        assert rows[FIRST]["published"] == "1999-10-05"
        assert rows[FIRST]["date_evidence"] == "公開ページの article:published_time"
        assert rows[SECOND]["published"] is None
        assert rows[SECOND]["date_evidence"] is None


def test_collection_does_not_request_external_links(tmp_path):
    responses = Pages({
        ARCHIVE: ('<a href="https://other.test/items/ignored">外部</a>', 200),
    })
    source = Source("Archive", ARCHIVE, frozenset({"example.test"}), "archive", "Animation", "/items/", 2)
    with connect(tmp_path) as conn:
        assert collect_source(conn, source, responses) == (True, 0)
        assert responses.requests == [(ARCHIVE, {})]


def test_collection_advances_to_archive_index_pages(tmp_path):
    next_index = f"{ARCHIVE}/2"
    responses = Pages({
        ARCHIVE: (f'<a href="{next_index}">次へ</a><a href="{FIRST}">1</a>', 200),
        next_index: (f'<a href="{ARCHIVE}">前へ</a><a href="{SECOND}">2</a>', 200),
        FIRST: (works_page("Found footage", ""), 200),
        SECOND: (works_page("Silent animation", ""), 200),
    })
    source = Source("Archive", ARCHIVE, frozenset({"example.test"}), "archive", "Animation", "/items/", 1, "/archive")
    with connect(tmp_path) as conn:
        assert collect_source(conn, source, responses) == (True, 1)
        assert collect_source(conn, source, responses) == (True, 1)
        assert [url for url, _ in responses.requests] == [ARCHIVE, FIRST, next_index, SECOND]
        assert collect_source(conn, source, responses) == (True, 0)


def test_collect_cli_reports_source_and_handles_interrupt(tmp_path, monkeypatch, capsys):
    config = tmp_path / "sources.toml"
    config.write_text(f'[[source]]\nname = "テスト用資料庫"\nurl = "{ARCHIVE}"\n', encoding="utf-8")

    def interrupt(*args):
        raise KeyboardInterrupt

    monkeypatch.setattr(collector, "collect_source", interrupt)
    monkeypatch.setattr(sys, "argv", [
        "b_feed", "--data-dir", str(tmp_path), "collect", "--sources", str(config),
    ])

    assert main() == 130
    captured = capsys.readouterr()
    assert "[1/1] テスト用資料庫 を収集中" in captured.out
    assert "収集を中断しました" in captured.err
