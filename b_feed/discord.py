import json
import re
from datetime import datetime, timezone

from b_feed.urls import normalized_url

URL = re.compile(r'https?://[^\s<>\[\]"\x27]+', re.I)


def matching_messages(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("messages"), list):
        raise ValueError("DiscordChatExporter の messages 配列がありません")
    channel = payload.get("channel") or {}
    label = str(channel.get("name") or "未分類") if isinstance(channel, dict) else "未分類"
    for message in payload["messages"]:
        if not isinstance(message, dict) or not message.get("id"):
            continue
        stamp = message.get("timestamp")
        try:
            posted = datetime.fromisoformat(stamp)
            if posted.tzinfo is None:
                posted = posted.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            continue
        body = message.get("content")
        body = body if isinstance(body, str) else ""
        snippets = []
        raw_links = [link.rstrip(").,!?、。") for link in URL.findall(body)]
        embeds = message.get("embeds")
        for embed in embeds if isinstance(embeds, list) else []:
            if not isinstance(embed, dict):
                continue
            snippets.extend(
                embed[key] for key in ("title", "description") if isinstance(embed.get(key), str)
            )
            if isinstance(embed.get("url"), str):
                raw_links.append(embed["url"])
        links = {clean for link in raw_links if (clean := normalized_url(link))}
        comment = URL.sub("", body).strip(" <>[]().\n\t")
        kind = "comment" if links and comment else "link" if links else "note"
        context = "\n".join([comment, *snippets]).strip()[:4000]
        yield str(message["id"]), label[:200], posted.astimezone(timezone.utc).isoformat(), kind, context, links


def import_file(conn, path):
    with path.open(encoding="utf-8-sig") as stream:
        payload = json.load(stream)
    count = 0
    with conn:
        for post_id, channel, posted, kind, body, links in matching_messages(payload):
            conn.execute(
                "INSERT INTO posts VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET "
                "channel=excluded.channel, posted=excluded.posted, kind=excluded.kind, body=excluded.body",
                (post_id, channel, posted, kind, body),
            )
            conn.execute("DELETE FROM saved_urls WHERE post_id=?", (post_id,))
            conn.executemany("INSERT INTO saved_urls VALUES (?, ?)", ((post_id, url) for url in links))
            count += 1
    return count
