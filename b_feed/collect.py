import ipaddress
import re
import socket
import time
import tomllib
from dataclasses import dataclass
from datetime import date, datetime, timezone
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import feedparser
import httpx
from lxml import etree, html
from trafilatura import extract

from b_feed.urls import normalized_url

USER_AGENT = "B-feed/0.1"
MAX_BYTES = 2_000_000
DATE_META = (
    "article:published_time", "datePublished", "DC.date.issued", "citation_publication_date",
)
ERROR_TITLE = re.compile(r"^(404|403|not found|page not found|access denied|just a moment|ページが見つかりません)", re.I)


@dataclass(frozen=True)
class Source:
    name: str
    url: str
    hosts: frozenset
    mode: str
    kind: str
    path_prefix: str
    limit: int
    archive_index_prefix: str = ""


@dataclass(frozen=True)
class Page:
    url: str
    body: bytes
    status: int
    headers: httpx.Headers


def source_config(path):
    with path.open("rb") as stream:
        return tomllib.load(stream)


def excluded_hosts(path):
    return frozenset(host.lower().removeprefix("www.") for host in source_config(path).get("excluded_hosts", []))


def load_sources(path):
    configs = source_config(path).get("source", [])
    sources = []
    for config in configs:
        url = normalized_url(config["url"])
        mode = config.get("mode", "feed")
        limit = config.get("limit", 12)
        prefix = config.get("path_prefix", "")
        archive_index_prefix = config.get("archive_index_prefix", "")
        if not url or mode not in {"feed", "archive"} or not 1 <= limit <= 50:
            raise ValueError("情報源の URL・mode・limit を確認してください")
        if mode == "archive" and not prefix.startswith("/"):
            raise ValueError("アーカイブには path_prefix が必要です")
        if archive_index_prefix and (mode != "archive" or not archive_index_prefix.startswith("/")):
            raise ValueError("archive_index_prefix はアーカイブのパスを指定してください")
        hosts = frozenset({urlsplit(url).hostname, *config.get("hosts", [])})
        sources.append(Source(
            config["name"], url, hosts, mode, config.get("kind", "資料"), prefix, limit, archive_index_prefix,
        ))
    return sources


class Fetcher:
    def __init__(self, client):
        self.client = client
        self.robots = {}
        self.last_request = {}

    def get(self, url, hosts, validators=None, obey_robots=True):
        headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
        headers.update(validators or {})
        for _ in range(6):
            parts = urlsplit(url)
            if (
                not normalized_url(url) or parts.hostname not in hosts
                or parts.port not in (None, 443 if parts.scheme == "https" else 80)
            ):
                raise ValueError("情報源の許可範囲外の URL")
            if obey_robots:
                self.check_robots(url, hosts)
            addresses = socket.getaddrinfo(
                parts.hostname, parts.port or (443 if parts.scheme == "https" else 80),
                type=socket.SOCK_STREAM,
            )
            ips = list(dict.fromkeys(result[4][0] for result in addresses))
            addresses = [ipaddress.ip_address(ip) for ip in ips]
            if not addresses or any(not ip.is_global or ip.is_multicast for ip in addresses):
                raise ValueError("公開ネットワーク外への接続を停止しました")
            host = parts.hostname
            delay = 0.4
            if obey_robots:
                robots = self.robots[(parts.scheme, host)]
                delay = max(delay, robots.crawl_delay(USER_AGENT) or 0)
            if delay > 10:
                raise ValueError("情報源のクロール間隔が自動収集の上限を超えています")
            remaining = delay - (time.monotonic() - self.last_request.get(host, 0))
            if remaining > 0:
                time.sleep(remaining)
            for ip in ips:
                try:
                    with self.client.stream(
                        "GET", httpx.URL(url).copy_with(host=ip),
                        headers={**headers, "Host": parts.netloc},
                        extensions={"sni_hostname": host},
                    ) as response:
                        self.last_request[host] = time.monotonic()
                        if response.is_redirect:
                            url = urljoin(url, response.headers["location"])
                            headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
                            break
                        body = bytearray()
                        if response.status_code == 200:
                            for chunk in response.iter_bytes(64 * 1024):
                                body.extend(chunk)
                                if len(body) > MAX_BYTES:
                                    raise ValueError("応答がサイズ上限を超えています")
                        return Page(url, bytes(body), response.status_code, response.headers)
                except httpx.ConnectError:
                    if ip == ips[-1]:
                        raise
        raise ValueError("転送回数が上限を超えています")

    def check_robots(self, url, hosts):
        parts = urlsplit(url)
        key = parts.scheme, parts.hostname
        if key not in self.robots:
            page = self.get(urljoin(url, "/robots.txt"), hosts, obey_robots=False)
            parser = RobotFileParser()
            if page.status == 200:
                parser.parse(page.body.decode("utf-8", errors="replace").splitlines())
            elif 400 <= page.status < 500 and page.status != 429:
                parser.disallow_all = page.status in (401, 403)
                parser.allow_all = not parser.disallow_all
            else:
                raise ValueError(f"robots.txt を確認できませんでした (HTTP {page.status})")
            self.robots[key] = parser
        if not self.robots[key].can_fetch(USER_AGENT, url):
            raise ValueError("robots.txt により収集対象外です")


def clean_text(value):
    return " ".join(value.split())


def parsed_day(value):
    try:
        return date.fromisoformat(value[:10]).isoformat()
    except (ValueError, TypeError):
        return None


def page_publication(tree):
    for attribute in ("property", "itemprop", "name"):
        for key in DATE_META:
            nodes = tree.xpath(f"//meta[@{attribute}=$key]/@content", key=key)
            for value in nodes:
                if day := parsed_day(value):
                    return day, f"公開ページの {key}"
    for value in tree.xpath("//time[@itemprop='datePublished']/@datetime"):
        if day := parsed_day(value):
            return day, "公開ページの datePublished"
    return None, None


def plain_text(value):
    try:
        return clean_text(html.fromstring(value).text_content())
    except (etree.LxmlError, TypeError, ValueError):
        return ""


def document(page, source, entry=None):
    if page.status != 200:
        return None
    media_type = page.headers.get("Content-Type", "").lower()
    if media_type and not ("html" in media_type or media_type.startswith("application/xhtml")):
        return None
    try:
        tree = html.fromstring(page.body)
    except (etree.LxmlError, ValueError):
        return None
    titles = tree.xpath("//meta[@property='og:title']/@content | //title/text()")
    title = clean_text(titles[0])[:250] if titles else ""
    if not title or ERROR_TITLE.match(title) or urlsplit(page.url).path in ("", "/"):
        return None

    heading = tree.xpath("string((//main//h1 | //article//h1 | //h1)[1])")
    description = clean_text(heading)
    if not description:
        description = clean_text(tree.xpath("string(//meta[@property='og:title']/@content)"))
    if entry is not None and entry.get("title"):
        title = plain_text(entry["title"])[:250] or title
    elif description:
        title = description[:250]

    summary = extract(page.body, url=page.url, include_comments=False, include_tables=False, fast=True) or ""
    if len(clean_text(summary)) < 50:
        metadata = tree.xpath("//meta[@name='description' or @property='og:description']/@content")
        summary = metadata[0] if metadata else ""
    if len(clean_text(summary)) < 50 and entry is not None:
        summary = plain_text(entry.get("summary", ""))
    summary = clean_text(summary)
    if len(summary) < 35:
        return None
    if len(summary) > 380:
        summary = summary[:377].rstrip() + "…"

    url = normalized_url(page.url)
    canonical = tree.xpath("//link[@rel='canonical']/@href")
    if canonical:
        alternative = normalized_url(urljoin(page.url, canonical[0]))
        if alternative and urlsplit(alternative).hostname in source.hosts and urlsplit(alternative).path != "/":
            url = alternative

    published, evidence = page_publication(tree)
    if not published and entry is not None and entry.get("published_parsed"):
        try:
            published = date(*entry["published_parsed"][:3]).isoformat()
            evidence = "公式フィードの published/pubDate"
        except (TypeError, ValueError):
            pass
    return url, title, summary, source.name, source.kind, published, evidence, datetime.now(timezone.utc).isoformat()


def discover(page, source):
    if source.mode == "feed":
        parsed = feedparser.parse(page.body)
        if parsed.bozo and not parsed.entries:
            raise ValueError("フィードを解析できませんでした")
        links = ((entry.get("link", ""), entry) for entry in parsed.entries)
    else:
        tree = html.fromstring(page.body)
        links = ((href, None) for href in tree.xpath("//a[@href]/@href"))
    found = {}
    for href, entry in links:
        if not href:
            continue
        url = normalized_url(urljoin(page.url, href))
        if url and urlsplit(url).hostname in source.hosts and url != source.url:
            if urlsplit(url).path.startswith(source.path_prefix):
                found.setdefault(url, entry)
    return list(found.items())


def next_archive_index(conn, source):
    with conn:
        conn.execute("INSERT OR IGNORE INTO archive_indexes (source_url, page_url) VALUES (?, ?)", (source.url, source.url))
    return conn.execute(
        """
        SELECT page_url FROM archive_indexes WHERE source_url=?
        ORDER BY pending DESC, checked IS NOT NULL, checked, rowid LIMIT 1
        """, (source.url,),
    ).fetchone()["page_url"]


def remember_archive_indexes(conn, source, index):
    tree = html.fromstring(index.body)
    discovered = {}
    for href in tree.xpath("//a[@href]/@href"):
        url = normalized_url(urljoin(index.url, href))
        if url and urlsplit(url).hostname in source.hosts:
            parts = urlsplit(url)
            path = parts.path + ("?" + parts.query if parts.query else "")
            if path.startswith(source.archive_index_prefix) and not parts.path.startswith(source.path_prefix):
                discovered.setdefault(url, None)
    with conn:
        conn.executemany(
            "INSERT OR IGNORE INTO archive_indexes (source_url, page_url) VALUES (?, ?)",
            ((source.url, url) for url in discovered),
        )


def finish_archive_index(conn, source, index_url, pending):
    with conn:
        conn.execute(
            "UPDATE archive_indexes SET pending=?, checked=? WHERE source_url=? AND page_url=?",
            (int(pending), datetime.now(timezone.utc).isoformat(), source.url, index_url),
        )


def collect_source(conn, source, fetcher, started=None):
    state = conn.execute("SELECT * FROM source_runs WHERE url=?", (source.url,)).fetchone()
    current = started or datetime.now(timezone.utc).isoformat()
    validators = {}
    if state and source.mode == "feed":
        for column, header in (("etag", "If-None-Match"), ("modified", "If-Modified-Since")):
            if state[column]:
                validators[header] = state[column]
    index_url = next_archive_index(conn, source) if source.archive_index_prefix else source.url
    try:
        index = fetcher.get(index_url, source.hosts, validators)
        cursor = state["cursor"] if state else 0
        if index.status == 304:
            if state is None:
                raise ValueError("初回取得への応答にフィード本文がありません")
            return save_run(conn, source, current, None, state["etag"], state["modified"], cursor), 0
        if index.status != 200:
            raise ValueError(f"取得元が HTTP {index.status} を返しました")
        if source.archive_index_prefix:
            remember_archive_indexes(conn, source, index)
        entries = discover(index, source)
        if entries:
            offset = cursor % len(entries)
            entries = entries[offset:] + entries[:offset]
        count = 0
        attempted = 0
        inspected = 0
        has_more = False
        errors = 0
        for url, entry in entries:
            if conn.execute(
                "SELECT 1 FROM source_items WHERE source_url=? AND item_url=? "
                "UNION ALL SELECT 1 FROM candidates WHERE url=?",
                (source.url, url, url),
            ).fetchone():
                inspected += 1
                continue
            if attempted >= source.limit:
                has_more = True
                break
            attempted += 1
            inspected += 1
            try:
                page = fetcher.get(url, source.hosts)
                if page.status == 429 or page.status >= 500:
                    errors += 1
                    if page.status == 429:
                        has_more = True
                        break
                    continue
                record = document(page, source, entry)
            except (httpx.HTTPError, OSError, ValueError):
                errors += 1
                continue
            with conn:
                if record:
                    result = conn.execute("INSERT OR IGNORE INTO candidates VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)", record)
                    count += result.rowcount
                conn.execute(
                    "INSERT OR IGNORE INTO source_items VALUES (?, ?, ?)",
                    (source.url, url, record[0] if record else None),
                )
        etag = index.headers.get("etag") if not has_more and not errors else None
        modified = index.headers.get("last-modified") if not has_more and not errors else None
        cursor += inspected
        if source.archive_index_prefix:
            finish_archive_index(conn, source, index_url, pending=has_more and not errors)
        error = "作品ページの取得に失敗" if errors else None
        return save_run(conn, source, current, error, etag, modified, cursor), count
    except (httpx.HTTPError, OSError, ValueError, etree.LxmlError, KeyError):
        if source.archive_index_prefix:
            finish_archive_index(conn, source, index_url, pending=False)
        previous_cursor = state["cursor"] if state else 0
        return save_run(conn, source, current, "取得または解析に失敗", None, None, previous_cursor), 0


def save_run(conn, source, attempted, error, etag, modified, cursor):
    completed = None if error else datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute(
            """
            INSERT INTO source_runs VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(url) DO UPDATE SET attempted=excluded.attempted,
                succeeded=COALESCE(excluded.succeeded, source_runs.succeeded),
                error=excluded.error, etag=excluded.etag, modified=excluded.modified,
                cursor=excluded.cursor
            """,
            (source.url, attempted, completed, error, etag, modified, cursor),
        )
    return not error


def collect(conn, sources):
    with httpx.Client(
        timeout=httpx.Timeout(12.0, connect=5.0), trust_env=False,
        limits=httpx.Limits(max_keepalive_connections=0),
    ) as client:
        fetcher = Fetcher(client)
        started = datetime.now(timezone.utc).isoformat()
        outcomes = []
        for position, source in enumerate(sources, 1):
            print(f"[{position}/{len(sources)}] {source.name} を収集中", flush=True)
            outcomes.append(collect_source(conn, source, fetcher, started))
        return outcomes
