import hashlib
import ipaddress
import json
import socket
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi import HTTPException
from lxml import etree, html

from b_feed.collect import Fetcher, MAX_BYTES
from b_feed.urls import normalized_url

MAX_IMAGE_BYTES = min(MAX_BYTES, 3_000_000)
MAX_CACHE_BYTES = 200 * 1024 * 1024
CACHE_TTL = 30 * 24 * 60 * 60
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}


def is_public_http_url(value):
    normalized = normalized_url(value or "")
    if not normalized:
        return False
    parts = urlsplit(normalized)
    if parts.port not in (None, 80 if parts.scheme == "http" else 443):
        return False
    try:
        addresses = socket.getaddrinfo(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM)
        return bool(addresses) and all(ipaddress.ip_address(row[4][0]).is_global for row in addresses)
    except (OSError, ValueError):
        return False


class ThumbnailCache:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.http = httpx.Client(timeout=6, follow_redirects=False, trust_env=False)
        self.fetcher = Fetcher(self.http)

    def _paths(self, entry_id):
        name = hashlib.sha256(str(entry_id).encode()).hexdigest()
        return self.root / f"{name}.bin", self.root / f"{name}.json"

    def _read_cache(self, entry_id):
        image_path, meta_path = self._paths(entry_id)
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            if time.time() - float(meta["saved_at"]) > CACHE_TTL:
                return None
            body = image_path.read_bytes()
            if body and len(body) <= MAX_IMAGE_BYTES:
                image_path.touch()
                return body, meta["mime"]
        except (OSError, ValueError, KeyError, TypeError):
            pass
        return None

    def _fetch(self, url):
        normalized = normalized_url(url or "")
        if not normalized or not is_public_http_url(normalized):
            return None
        host = urlsplit(normalized).hostname
        try:
            page = self.fetcher.get(normalized, frozenset({host}), obey_robots=False)
        except (OSError, ValueError, httpx.HTTPError):
            return None
        mime = page.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if page.status == 200 and mime in IMAGE_TYPES and 0 < len(page.body) <= MAX_IMAGE_BYTES:
            return page.body, mime
        return None

    def _candidates(self, entry):
        seen = set()
        for enclosure in entry.get("enclosures", []):
            if (enclosure.get("mime_type") or "").lower().startswith("image/"):
                url = normalized_url(urljoin(entry.get("url", ""), enclosure.get("url", "")))
                if url and url not in seen:
                    seen.add(url)
                    yield url
        try:
            tree = html.fromstring(entry.get("content") or "")
            for source in tree.xpath("//img/@src"):
                url = normalized_url(urljoin(entry.get("url", ""), source))
                if url and url not in seen:
                    seen.add(url)
                    yield url
        except (ValueError, TypeError):
            pass
        article_url = normalized_url(entry.get("url", ""))
        if not article_url or not is_public_http_url(article_url):
            return
        host = urlsplit(article_url).hostname
        try:
            page = self.fetcher.get(article_url, frozenset({host}), obey_robots=True)
            if page.status != 200 or len(page.body) > MAX_BYTES:
                return
            tree = html.fromstring(page.body)
            for image in tree.xpath("//meta[@property='og:image']/@content | //meta[@name='twitter:image']/@content")[:2]:
                url = normalized_url(urljoin(page.url, image))
                if url and url not in seen:
                    seen.add(url)
                    yield url
        except (OSError, ValueError, httpx.HTTPError, etree.ParserError):
            return

    def get(self, entry):
        entry_id = int(entry["id"])
        cached = self._read_cache(entry_id)
        if cached:
            return cached
        result = next((image for url in self._candidates(entry) if (image := self._fetch(url))), None)
        if not result:
            raise HTTPException(404, "サムネイルを取得できませんでした")
        body, mime = result
        image_path, meta_path = self._paths(entry_id)
        image_path.write_bytes(body)
        meta_path.write_text(json.dumps({"mime": mime, "saved_at": time.time()}), encoding="utf-8")
        self._trim()
        return result

    def _trim(self):
        files = sorted(self.root.glob("*.bin"), key=lambda path: path.stat().st_mtime)
        total = sum(path.stat().st_size for path in files)
        while total > MAX_CACHE_BYTES and files:
            image = files.pop(0)
            try:
                size = image.stat().st_size
                image.unlink(missing_ok=True)
                image.with_suffix(".json").unlink(missing_ok=True)
                total -= size
            except OSError:
                pass
