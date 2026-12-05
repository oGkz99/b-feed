import json

import httpx

from b_feed import embeddings
from b_feed.db import connect
from b_feed.ranking import select_candidates


def test_optional_embeddings_match_cross_language_and_cache(tmp_path, monkeypatch):
    sent = []
    client_type = httpx.Client

    def respond(request):
        assert request.url == httpx.URL("http://127.0.0.1:11434/api/embed")
        payload = json.loads(request.content)
        assert payload["model"] == "bge-m3"
        sent.extend(payload["input"])
        return httpx.Response(200, json={"embeddings": [
            [0.0, 1.0, 0.0] if "Vegetable" in text else [1.0, 0.0, 0.0]
            for text in payload["input"]
        ]})

    def client(**settings):
        assert settings["trust_env"] is False
        return client_type(**settings, transport=httpx.MockTransport(respond))

    monkeypatch.setattr(embeddings.httpx, "Client", client)
    with connect(tmp_path) as conn:
        conn.execute(
            "INSERT INTO posts VALUES (?, ?, ?, ?, ?)",
            ("1", "切り絵と短編", "2001-01-01T00:00:00+00:00", "note", "紙の人形を用いた無声映画の資料"),
        )
        conn.executemany(
            "INSERT INTO candidates VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 1)",
            [
                ("https://example.test/paper", "Silent Puppetry", "Paper cutouts used in shadow animation.", "A", "film", "2001-01-01"),
                ("https://example.test/garden", "Vegetable Gardening", "Caring for tomato and potato plants.", "B", "gardening", "2001-01-01"),
            ],
        )
        assert select_candidates(conn) == []
        assert embeddings.prepare_embeddings(conn) == 3
        assert [url for url, _ in select_candidates(conn)] == ["https://example.test/paper"]
        assert embeddings.prepare_embeddings(conn) == 0
        assert len(sent) == 3
