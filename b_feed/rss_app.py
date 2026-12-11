import json
import heapq
import os
import re
import secrets
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from html import unescape
from itertools import islice
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from b_feed.discord import matching_messages
from b_feed.galaxy import register_galaxy_routes
from b_feed.miniflux_api import MinifluxClient
from b_feed.thumbnails import ThumbnailCache
from b_feed.urls import normalized_url

ROOT = Path(__file__).resolve().parent.parent
PLAYGROUND_DIST = ROOT / "playground" / "dist"
MAX_JSON_BYTES = 20 * 1024 * 1024
MAX_OPML_BYTES = 4 * 1024 * 1024
MAX_BATCH = 100

CHANNEL_RULES = {
    "映像": ("video", "film", "animation", "cinema", "映像", "映画", "アニメ", "動画"),
    "音楽": ("music", "audio", "sound", "音楽", "音響", "サウンド"),
    "美術": ("art", "design", "visual", "美術", "アート", "デザイン", "写真"),
    "漫画": ("comic", "manga", "comics", "漫画", "マンガ"),
    "文学": ("book", "literature", "novel", "文学", "小説", "詩", "出版"),
    "技術": ("tech", "code", "software", "programming", "技術", "開発", "コンピュータ"),
    "アーカイブ": ("archive", "museum", "history", "archive.org", "アーカイブ", "歴史", "資料"),
}
STOP_WORDS = {"the", "and", "for", "with", "this", "that", "from", "http", "https", "www", "これ", "それ", "こと", "もの", "ため", "です", "ます", "した", "いる", "ある", "さん"}


def _plain_text(content):
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]*>", " ", content or ""))).strip()


def _media_kind(entry):
    enclosures = entry.get("enclosures") or []
    for enclosure in enclosures:
        mime = (enclosure.get("mime_type") or "").lower()
        if mime.startswith("video/"):
            return "VIDEO"
        if mime.startswith("audio/"):
            return "AUDIO"
        if mime.startswith("image/"):
            return "IMAGE"
    if re.search(r"youtube\.com/(?:watch|shorts)|youtu\.be/|vimeo\.com/", entry.get("url", ""), re.I):
        return "VIDEO"
    if re.search(r"<video\b", entry.get("content", ""), re.I):
        return "VIDEO"
    if re.search(r"<audio\b", entry.get("content", ""), re.I):
        return "AUDIO"
    if re.search(r"<img\b", entry.get("content", ""), re.I):
        return "IMAGE"
    return "ARTICLE"


def _map_entry(entry):
    feed = entry.get("feed") or {}
    category = feed.get("category") or {}
    return {
        "id": str(entry.get("id", "")),
        "title": entry.get("title") or "（無題）",
        "url": entry.get("url") or "",
        # RSS本文はそのままブラウザーへ渡さない。画面は安全なテキスト要約と
        # 明示的な外部リンクだけを使い、フィード由来HTMLの実行面を減らす。
        "summary": _plain_text(entry.get("content", ""))[:500],
        "publishedAt": entry.get("published_at") or entry.get("created_at") or "",
        "status": entry.get("status") or "unread",
        "starred": bool(entry.get("starred")),
        "tags": entry.get("tags") or [],
        "feedId": feed.get("id") or entry.get("feed_id"),
        "feedTitle": feed.get("title") or "",
        "feedUrl": feed.get("feed_url") or "",
        "channelId": category.get("id"),
        "channelTitle": category.get("title") or "すべて",
        "kind": _media_kind(entry),
        "enclosures": entry.get("enclosures") or [],
        "thumbnail": f"/api/entries/{entry.get('id')}/thumbnail" if entry.get("id") else None,
    }


def _public_feed(feed):
    category = feed.get("category") or {}
    return {
        "id": int(feed.get("id", 0)),
        "title": feed.get("title") or feed.get("feed_url") or "（無題）",
        "feedUrl": feed.get("feed_url") or "",
        "siteUrl": feed.get("site_url") or "",
        "disabled": bool(feed.get("disabled")),
        "category": {"id": int(category["id"]), "title": category.get("title", "")} if category.get("id") else None,
        "parsingErrorCount": max(0, int(feed.get("parsing_error_count", 0) or 0)),
        "lastChecked": feed.get("checked_at") or "",
    }


def _classify(value):
    candidate = value.casefold()
    scored = [(sum(1 for word in words if word.casefold() in candidate), label) for label, words in CHANNEL_RULES.items()]
    score, label = max(scored, default=(0, "発掘"))
    return label if score else "発掘"


def _analyze_discord(payload):
    term_counts = Counter()
    link_counts = Counter()
    channel_counts = Counter()
    messages = 0
    for _, channel, _, _, text, links in matching_messages(payload):
        messages += 1
        channel_counts[channel] += 1
        for term in re.findall(r"#[\w-]{2,}|[A-Za-z][A-Za-z0-9-]{2,}|[一-龯ぁ-ゔァ-ヴー]{2,}", text.casefold()):
            if term not in STOP_WORDS:
                term_counts[term] += 1
        for link in links:
            link_counts[link] += 1
    terms = [term for term, count in term_counts.most_common(30) if count > 1]
    candidates = []
    host_hits = Counter()
    for url, count in link_counts.items():
        host_hits[(urlsplit(url).hostname or "").removeprefix("www.")] += count
    for url, count in link_counts.most_common(500):
        host = (urlsplit(url).hostname or "").removeprefix("www.")
        candidates.append({"url": url, "host": host, "hits": count, "hostHits": host_hits[host], "channel": _classify(url + " " + " ".join(terms[:12]))})
    return {
        "messageCount": messages,
        "interestTerms": terms,
        "sourceChannels": [{"name": name, "count": count} for name, count in channel_counts.most_common(20)],
        "candidates": candidates,
    }


def _group_entries(client, feed_ids, params, offset, limit):
    page_size = min(max(limit, 20), 100)

    def page(feed_id, start):
        return client.request("GET", "entries", params={
            **params, "feed_id": feed_id, "offset": start, "limit": page_size,
        })

    def stream(feed_id, first):
        result = first
        start = 0
        while rows := result.get("entries", []):
            yield from rows
            start += len(rows)
            if start >= result.get("total", start):
                break
            result = page(feed_id, start)

    with ThreadPoolExecutor(max_workers=6) as pool:
        first_pages = list(pool.map(lambda feed_id: page(feed_id, 0), feed_ids))
    total = sum(result.get("total", 0) for result in first_pages)
    ordered = heapq.merge(
        *(stream(feed_id, first) for feed_id, first in zip(feed_ids, first_pages)),
        key=lambda entry: entry["published_at"], reverse=True,
    )
    items = [_map_entry(entry) for entry in islice(ordered, offset, offset + limit)]
    return {"items": items, "total": total, "offset": offset, "limit": limit, "hasMore": offset + len(items) < total}


def create_rss_app(miniflux=None, data_root=None, static_dir=PLAYGROUND_DIST):
    base_url = os.environ.get("MINIFLUX_URL", "http://127.0.0.1:8081")
    api_token = os.environ.get("MINIFLUX_API_TOKEN", "")
    client = miniflux or MinifluxClient(base_url, api_token)
    data_root = Path(data_root or os.environ.get("BFEED_DATA_DIR", "data"))
    image_cache = ThumbnailCache(data_root / "thumbnail-cache")
    app = FastAPI(title="B-feed local API", docs_url=None, redoc_url=None, openapi_url=None)
    allowed_hosts = [host.strip() for host in os.environ.get("BFEED_ALLOWED_HOSTS", "127.0.0.1,localhost,testserver").split(",") if host.strip()]
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts)
    get_galaxy = register_galaxy_routes(app, data_root / "galaxy.sqlite3")

    @app.get("/api/status")
    def status():
        me = client.request("GET", "me")
        return {"connected": True, "username": me.get("username", "")}

    @app.get("/api/channels")
    def channels():
        categories = client.request("GET", "categories", params={"counts": "true"}) or []
        # Miniflux includes its synthetic "All" category; B-feed renders its own
        # localized all-items button, so keep only user-managed categories here.
        return {"channels": [{"id": item["id"], "title": item["title"], "count": item.get("total_unread", 0)} for item in categories if item.get("title", "").casefold() != "all"]}

    @app.get("/api/feeds")
    def feeds():
        return [_public_feed(feed) for feed in (client.request("GET", "feeds") or [])]

    @app.get("/api/galaxy/counters")
    def galaxy_counters():
        counters = client.request("GET", "feeds/counters") or {}
        return {key: counters.get(key, {}) for key in ("reads", "unreads")}

    @app.post("/api/feeds")
    def add_feed(payload: dict):
        url = normalized_url(str(payload.get("url", "")))
        if not url:
            raise HTTPException(400, "HTTP/HTTPSのフィードURLを入力してください")
        existing = client.request("GET", "feeds") or []
        if any(normalized_url(feed.get("feed_url", "")) == url for feed in existing):
            raise HTTPException(409, "このフィードはすでに購読しています")
        body = {"feed_url": url}
        category_id = payload.get("category_id")
        if category_id is not None:
            try:
                body["category_id"] = int(category_id)
            except (TypeError, ValueError):
                raise HTTPException(400, "チャンネルIDが不正です") from None
        created = client.request("POST", "feeds", json=body)
        refreshed = client.request("GET", "feeds") or []
        matching = next((feed for feed in refreshed if normalized_url(feed.get("feed_url", "")) == url), None)
        if matching:
            return _public_feed(matching)
        if created and created.get("id"):
            return _public_feed(created)
        raise HTTPException(502, "Minifluxに登録されましたが、購読情報を再取得できません")

    @app.put("/api/feeds/{feed_id}/disabled")
    def set_feed_disabled(feed_id: int, payload: dict):
        if feed_id < 1 or not isinstance(payload.get("disabled"), bool):
            raise HTTPException(400, "フィードIDまたは購読状態が不正です")
        feeds = client.request("GET", "feeds") or []
        if not any(int(feed.get("id", 0)) == feed_id for feed in feeds):
            raise HTTPException(404, "フィードが見つかりません")
        updated = client.request("PUT", f"feeds/{feed_id}", json={"disabled": payload["disabled"]})
        if not updated:
            updated = next(feed for feed in feeds if int(feed.get("id", 0)) == feed_id) | {"disabled": payload["disabled"]}
        return _public_feed(updated)

    @app.put("/api/feeds/{feed_id}/category")
    def set_feed_category(feed_id: int, payload: dict):
        if feed_id < 1 or set(payload) != {"category_id"}:
            raise HTTPException(400, "購読IDまたはチャンネルIDが不正です")
        try:
            category_id = int(payload["category_id"])
        except (TypeError, ValueError):
            raise HTTPException(400, "チャンネルIDが不正です") from None
        if category_id < 1:
            raise HTTPException(400, "チャンネルIDが不正です")
        categories = client.request("GET", "categories") or []
        if not any(int(category.get("id", 0)) == category_id for category in categories):
            raise HTTPException(400, "チャンネルが見つかりません")
        updated = client.request("PUT", f"feeds/{feed_id}", json={"category_id": category_id})
        if not updated:
            feeds = client.request("GET", "feeds") or []
            current = next((feed for feed in feeds if int(feed.get("id", 0)) == feed_id), None)
            if not current:
                raise HTTPException(404, "フィードが見つかりません")
            updated = current | {"category": next(category for category in categories if int(category["id"]) == category_id)}
        return _public_feed(updated)

    @app.get("/api/entries")
    def entries(category_id: int | None = None, feed_id: int | None = None, search: str = "", offset: int = 0, limit: int = 80, status: str = "all", system_id: str | None = None, published_after: int | None = None, published_before: int | None = None):
        if offset < 0 or len(search) > 200 or (feed_id is not None and feed_id < 1):
            raise HTTPException(400, "検索条件またはページ位置を確認してください")
        if status not in {"all", "unread", "read", "starred"}:
            raise HTTPException(400, "表示状態が不正です")
        limit = max(1, min(limit, 200))
        params = {"status": ["read", "unread"] if status in {"all", "starred"} else status,
                  "order": "published_at", "direction": "desc", "offset": offset, "limit": limit}
        if status == "starred":
            params["starred"] = "true"
        if category_id is not None:
            params["category_id"] = category_id
        if feed_id is not None:
            params["feed_id"] = feed_id
        if search.strip():
            params["search"] = search.strip()
        if published_after is not None:
            params["published_after"] = published_after
        if published_before is not None:
            params["published_before"] = published_before
        if system_id:
            layout = get_galaxy()
            systems = layout.systems
            if system_id == "unclassified":
                assigned = {member for system in systems for member in system.feedIds}
                member_ids = [feed["id"] for feed in client.request("GET", "feeds") or []
                              if feed["id"] not in assigned and (layout.revision or not feed.get("category"))]
            else:
                system = next((system for system in systems if system.id == system_id), None)
                if system is None:
                    raise HTTPException(404, "惑星系が見つかりません")
                member_ids = list(dict.fromkeys(system.feedIds))
            if feed_id is not None:
                member_ids = [member for member in member_ids if member == feed_id]
            if len(member_ids) != 1:
                return _group_entries(client, member_ids, params, offset, limit)
            params["feed_id"] = member_ids[0]
        result = client.request("GET", "entries", params=params)
        found = result.get("entries", [])
        return {"items": [_map_entry(entry) for entry in found], "total": result.get("total", len(found)), "offset": offset, "limit": limit, "hasMore": offset + len(found) < result.get("total", len(found))}

    @app.get("/api/random")
    def random_entry(category_id: int | None = None, feed_id: int | None = None, search: str = "", status: str = "all"):
        if len(search) > 200:
            raise HTTPException(400, "検索語が長すぎます")
        if feed_id is not None and feed_id < 1:
            raise HTTPException(400, "購読先の指定が不正です")
        if status not in {"all", "unread", "read", "starred"}:
            raise HTTPException(400, "表示状態が不正です")
        entry = client.random_entry(category_id, search.strip() or None, status=status, feed_id=feed_id)
        if not entry:
            raise HTTPException(404, "このチャンネルに記事がありません")
        return _map_entry(entry)

    @app.put("/api/entries/{entry_id}/read")
    def mark_read(entry_id: int):
        if entry_id < 1:
            raise HTTPException(400, "記事IDが不正です")
        client.request("PUT", "entries", json={"entry_ids": [entry_id], "status": "read"})
        return {"ok": True}

    @app.patch("/api/entries/{entry_id}")
    def update_entry(entry_id: int, payload: dict):
        if entry_id < 1 or not payload or set(payload) - {"status", "starred"}:
            raise HTTPException(400, "記事IDまたは更新内容が不正です")
        if "status" in payload and payload["status"] not in {"read", "unread"}:
            raise HTTPException(400, "既読状態が不正です")
        if "starred" in payload and not isinstance(payload["starred"], bool):
            raise HTTPException(400, "お気に入り状態が不正です")
        client.request("PUT", "entries", json={"entry_ids": [entry_id], **payload})
        return {"ok": True}

    @app.post("/api/refresh")
    def refresh_feeds():
        client.request("PUT", "feeds/refresh")
        return {"ok": True}

    @app.post("/api/feeds/{feed_id}/refresh")
    def refresh_feed(feed_id: int):
        if feed_id < 1:
            raise HTTPException(400, "購読IDが不正です")
        client.request("PUT", f"feeds/{feed_id}/refresh")
        return {"ok": True}

    @app.get("/api/entries/{entry_id}/thumbnail")
    def thumbnail(entry_id: int):
        if entry_id < 1:
            raise HTTPException(400, "記事IDが不正です")
        entry = client.request("GET", f"entries/{entry_id}")
        body, mime = image_cache.get(entry)
        return Response(body, media_type=mime, headers={"Cache-Control": "public, max-age=86400"})

    @app.post("/api/categories")
    def create_category(payload: dict):
        title = str(payload.get("title", "")).strip()
        if not title or len(title) > 100:
            raise HTTPException(400, "チャンネル名は1〜100文字で入力してください")
        return client.request("POST", "categories", json={"title": title})

    @app.post("/api/discover")
    def discover(payload: dict):
        url = normalized_url(str(payload.get("url", "")))
        if not url:
            raise HTTPException(400, "HTTP/HTTPSのURLを入力してください")
        # Miniflux 2.3.x returns an array here. Keep the B-feed API shape
        # explicit so the browser does not depend on Miniflux's raw response.
        return {"feeds": client.request("POST", "discover", json={"url": url}) or []}

    @app.post("/api/discover/batch")
    def discover_batch(payload: dict):
        urls = payload.get("urls")
        if not isinstance(urls, list) or len(urls) > MAX_BATCH:
            raise HTTPException(400, f"URLは1回に{MAX_BATCH}件まで検証できます")
        unique = list(dict.fromkeys(normalized_url(str(value)) for value in urls if normalized_url(str(value))))
        def check(url):
            try:
                found = client.request("POST", "discover", json={"url": url}) or []
                return {"sourceUrl": url, "feeds": found, "error": None}
            except HTTPException as error:
                return {"sourceUrl": url, "feeds": [], "error": error.detail}

        with ThreadPoolExecutor(max_workers=min(6, max(1, len(unique)))) as executor:
            results = list(executor.map(check, unique))
        return {"results": results}

    @app.post("/api/feeds/bulk")
    def add_feeds(payload: dict):
        selected = payload.get("feeds")
        if not isinstance(selected, list) or not selected or len(selected) > MAX_BATCH:
            raise HTTPException(400, f"登録対象は1〜{MAX_BATCH}件で指定してください")
        existing = {normalized_url(feed.get("feed_url", "")) for feed in (client.request("GET", "feeds") or [])}
        results = []
        for item in selected:
            url = normalized_url(str(item.get("url", ""))) if isinstance(item, dict) else None
            if not url:
                results.append({"url": "", "status": "invalid"})
            elif url in existing:
                results.append({"url": url, "status": "existing"})
            else:
                body = {"feed_url": url}
                if item.get("category_id") is not None:
                    body["category_id"] = int(item["category_id"])
                try:
                    created = client.request("POST", "feeds", json=body)
                    existing.add(url)
                    results.append({"url": url, "status": "added", "feed": _public_feed(created) if created and created.get("id") else None})
                except HTTPException as error:
                    results.append({"url": url, "status": "error", "error": error.detail})
        return {"results": results, "added": sum(result["status"] == "added" for result in results)}

    @app.get("/api/opml")
    def export_opml():
        document = client.request("GET", "export")
        return Response(document, media_type="application/xml", headers={"Content-Disposition": "attachment; filename=b-feed-subscriptions.opml"})

    @app.post("/api/opml")
    async def import_opml(request: Request):
        document = await request.body()
        if not document or len(document) > MAX_OPML_BYTES:
            raise HTTPException(400, "OPMLが空か、サイズ上限を超えています")
        return client.request("POST", "import", content=document, headers={"Content-Type": "text/xml"})

    @app.post("/api/discord/analyze")
    async def analyze_discord(request: Request):
        raw = await request.body()
        if not raw or len(raw) > MAX_JSON_BYTES:
            raise HTTPException(400, "JSONが空か、20MBの上限を超えています")
        try:
            payload = json.loads(raw)
            return _analyze_discord(payload)
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as error:
            raise HTTPException(400, "DiscordChatExporter形式のJSONを確認してください") from error

    if static_dir:
        static_dir = Path(static_dir)
        assets = static_dir / "assets"
        if assets.is_dir():
            app.mount("/assets", StaticFiles(directory=assets), name="assets")

        @app.get("/")
        def index():
            page = static_dir / "index.html"
            if not page.is_file():
                return Response("Playgroundをビルドしてください: cd playground && npm run build", media_type="text/plain", status_code=503)
            return FileResponse(page)

    return app
