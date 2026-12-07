import httpx
import pytest
from fastapi import HTTPException
import asyncio
import httpx as async_httpx

from b_feed.miniflux_api import MinifluxClient
from b_feed.rss_app import _analyze_discord, _map_entry, create_rss_app
from b_feed.thumbnails import ThumbnailCache, is_public_http_url


def make_entry(entry_id=7, kind="ARTICLE"):
    mime = {"VIDEO": "video/mp4", "AUDIO": "audio/mpeg", "IMAGE": "image/png"}.get(kind)
    enclosures = [{"url": "https://cdn.example.org/sample", "mime_type": mime}] if mime else []
    return {
        "id": entry_id, "title": "作品", "url": "https://example.org/work", "content": "<p>説明</p>",
        "published_at": "2026-12-01T00:00:00Z", "status": "unread", "starred": False, "tags": ["art"],
        "feed_id": 2, "feed": {"id": 2, "title": "Feed", "feed_url": "https://example.org/feed.xml", "category": {"id": 3, "title": "美術"}},
        "enclosures": enclosures,
    }


def test_miniflux_random_selects_across_read_and_unread_entries():
    requests = []

    def respond(request):
        requests.append(request)
        if request.url.path.endswith("/entries/ids"):
            assert request.url.params.get_list("status") == ["read", "unread"]
            if request.url.params.get("offset") == "0":
                return httpx.Response(200, json={"total": 20, "entry_ids": [99]})
            assert request.url.params.get("offset") == "19"
            return httpx.Response(200, json={"total": 20, "entry_ids": [12]})
        return httpx.Response(200, json=make_entry(12))

    client = MinifluxClient("http://miniflux.test", "secret", transport=httpx.MockTransport(respond))
    entry = client.random_entry(category_id=3, choose=lambda total: total - 1)
    assert entry["id"] == 12
    assert len(requests) == 3
    assert requests[0].url.params.get("category_id") == "3"


def test_miniflux_missing_credentials_and_connection_errors_are_localized():
    with pytest.raises(HTTPException) as missing:
        MinifluxClient("http://miniflux.test", "").request("GET", "me")
    assert missing.value.status_code == 503

    def offline(request):
        raise httpx.ConnectError("offline", request=request)

    client = MinifluxClient("http://miniflux.test", "secret", transport=httpx.MockTransport(offline))
    with pytest.raises(HTTPException) as stopped:
        client.request("GET", "me")
    assert stopped.value.status_code == 503


def test_random_search_returns_empty_for_channel_without_entries():
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json={"total": 0, "entry_ids": []}))
    client = MinifluxClient("http://miniflux.test", "secret", transport=transport)
    assert client.random_entry(category_id=42) is None


def test_entry_mapping_detects_media_and_keeps_channel_data():
    assert _map_entry(make_entry(kind="VIDEO"))["kind"] == "VIDEO"
    assert _map_entry(make_entry(kind="AUDIO"))["kind"] == "AUDIO"
    assert _map_entry(make_entry(kind="IMAGE"))["kind"] == "IMAGE"
    article = _map_entry(make_entry())
    assert article["kind"] == "ARTICLE"
    assert article["channelTitle"] == "美術"
    assert article["thumbnail"] == "/api/entries/7/thumbnail"


def test_discord_analysis_is_local_and_returns_ranked_source_candidates():
    payload = {"channel": {"name": "art-links"}, "messages": [{
        "id": "1", "timestamp": "2026-12-01T00:00:00Z", "content": "animation archive https://example.org/work",
    }, {
        "id": "2", "timestamp": "2026-12-02T00:00:00Z", "content": "another animation https://example.org/archive",
    }]}
    result = _analyze_discord(payload)
    assert result["messageCount"] == 2
    assert result["candidates"][0]["host"] == "example.org"
    assert result["candidates"][0]["hostHits"] == 2
    assert result["sourceChannels"][0]["name"] == "art-links"


def test_thumbnail_cache_reuses_local_bytes_and_rejects_private_hosts(tmp_path):
    cache = ThumbnailCache(tmp_path)
    calls = []
    cache._fetch = lambda url: (calls.append(url) or (b"synthetic-image", "image/png"))
    entry = make_entry()
    entry["content"] = '<img src="https://example.org/thumb.png">'
    assert cache.get(entry) == (b"synthetic-image", "image/png")
    assert cache.get(entry) == (b"synthetic-image", "image/png")
    assert len(calls) == 1
    assert not is_public_http_url("http://127.0.0.1/private.png")
    assert not is_public_http_url("file:///etc/passwd")


def test_subscription_api_sanitizes_feed_credentials_and_stops_without_deleting_entries():
    class FakeMiniflux:
        def __init__(self):
            self.calls = []
            self.feeds = [{
                "id": 17, "title": "テスト購読", "feed_url": "https://example.org/feed.xml", "site_url": "https://example.org/",
                "disabled": False, "category": {"id": 2, "title": "美術"}, "username": "private-user", "password": "private-password",
                "unread_entry_count": 8,
            }]

        def request(self, method, path, **kwargs):
            self.calls.append((method, path, kwargs))
            if method == "GET" and path == "feeds":
                return self.feeds
            if method == "POST" and path == "feeds":
                created = {"id": 18, "title": "追加フィード", "feed_url": kwargs["json"]["feed_url"], "site_url": "https://new.example.org/", "disabled": False, "category": None}
                self.feeds.append(created)
                return created
            if method == "PUT" and path.startswith("feeds/"):
                feed_id = int(path.split("/")[1])
                feed = next(feed for feed in self.feeds if feed["id"] == feed_id)
                feed["disabled"] = kwargs["json"]["disabled"]
                return feed
            raise AssertionError(f"Unexpected Miniflux request: {method} {path}")

    async def exercise():
        client = FakeMiniflux()
        transport = async_httpx.ASGITransport(app=create_rss_app(miniflux=client))
        async with async_httpx.AsyncClient(transport=transport, base_url="http://testserver") as browser:
            feeds = (await browser.get("/api/feeds")).json()
            assert feeds[0] == {"id": 17, "title": "テスト購読", "feedUrl": "https://example.org/feed.xml", "siteUrl": "https://example.org/", "disabled": False, "category": {"id": 2, "title": "美術"}}
            assert "password" not in str(feeds) and "username" not in str(feeds)
            added = await browser.post("/api/feeds", json={"url": "https://new.example.org/rss", "category_id": None})
            assert added.status_code == 200 and added.json()["id"] == 18
            stopped = await browser.put("/api/feeds/17/disabled", json={"disabled": True})
            assert stopped.status_code == 200 and stopped.json()["disabled"] is True
            assert client.feeds[0]["unread_entry_count"] == 8
            assert all(method != "DELETE" for method, _, _ in client.calls)
            assert (await browser.post("/api/feeds", json={"url": "not-a-url"})).status_code == 400

    asyncio.run(exercise())
