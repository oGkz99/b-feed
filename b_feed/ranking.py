import hashlib
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from b_feed.urls import comparison_key

PAGE_SIZE = 12
PER_SITE = 4
MODEL = "bge-m3"
WORDS = re.compile(r"[a-z][a-z0-9-]{2,}|[一-鿿ぁ-ゖァ-ヺー]+")
JAPANESE = re.compile(r"[一-鿿ぁ-ゖァ-ヺー]")
STOP = {"the", "and", "for", "this", "with", "from", "that", "about", "what", "https", "http", "する", "ます", "した", "です", "ある", "こと", "もの"}


def terms(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    result = set()
    for word in WORDS.findall(text):
        if JAPANESE.search(word):
            result.update(word[index:index + 2] for index in range(len(word) - 1))
        else:
            result.add(word)
    return result - STOP


def candidate_text(row):
    return f'{row["title"]}\n{row["kind"]}\n{row["summary"][:1500]}'


def shared_phrase(text, shared):
    text = unicodedata.normalize("NFKC", text)
    for match in WORDS.finditer(text.casefold()):
        word = match.group()
        if word in shared:
            return text[match.start():match.end()]
        if JAPANESE.search(word):
            run = ""
            for index in range(len(word) - 1):
                pair = word[index:index + 2]
                if pair in shared:
                    run = run + pair[1] if run else pair
                    if len(run) >= 4:
                        return run
                elif len(run) >= 3:
                    return run
                else:
                    run = ""
            if len(run) >= 3:
                return run
    return None


def profile_samples(conn, now):
    recent_after = (now - timedelta(days=180)).isoformat()
    posts = conn.execute(
        """
        WITH by_channel AS (
            SELECT *, posted >= ? AS recent,
                row_number() OVER (
                    PARTITION BY channel, posted >= ?
                    ORDER BY posted DESC, id DESC
                ) AS position
            FROM posts WHERE body <> '' OR (kind = 'link' AND channel <> '未分類')
        )
        SELECT channel, recent, kind, body
        FROM by_channel WHERE position <= 20
        ORDER BY position, recent DESC, channel LIMIT 360
        """,
        (recent_after, recent_after),
    )
    groups = defaultdict(list)
    for post in posts:
        groups[post["channel"], post["recent"]].append(post)
    return groups


def profile_text(channel, posts):
    return f"{channel}\n" + "\n".join(post["body"][:280] for post in posts)


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def read_vectors(conn):
    return {
        row["digest"]: json.loads(row["vector"])
        for row in conn.execute("SELECT digest, vector FROM embeddings WHERE model=?", (MODEL,))
    }


def cosine(first, second):
    if not first or not second or len(first) != len(second):
        return 0.0
    norm = math.hypot(*first) * math.hypot(*second)
    return sum(a * b for a, b in zip(first, second)) / norm if norm else 0.0


def candidates_to_rank(conn):
    return conn.execute("""
        SELECT * FROM candidates AS c
        WHERE c.valid = 1
          AND NOT EXISTS (SELECT 1 FROM issue_items AS i WHERE i.url = c.url)
          AND NOT EXISTS (SELECT 1 FROM saved_urls AS s WHERE s.url = c.url)
        ORDER BY c.checked DESC, c.url
    """)


def site_name(url):
    return (urlsplit(url).hostname or "").removeprefix("www.")


def is_excluded(url, excluded_hosts):
    site = site_name(url)
    return any(site == host or site.endswith("." + host) for host in excluded_hosts)


def select_candidates(conn, limit=PAGE_SIZE, excluded_hosts=()):
    vectors = read_vectors(conn)
    groups = []
    for (channel, recent), posts in profile_samples(conn, datetime.now(timezone.utc)).items():
        group_terms = Counter()
        for post in posts:
            for term in terms(post["body"]):
                group_terms[term] += {"comment": 1.4, "note": 1.1, "link": 0.7}[post["kind"]]
        for term in terms(channel):
            group_terms[term] += 1.25
        groups.append((channel, recent, group_terms, vectors.get(digest(profile_text(channel, posts)))))

    if not groups:
        return []

    known = {comparison_key(row["url"]) for row in conn.execute(
        "SELECT url FROM saved_urls UNION SELECT url FROM issue_items"
    )}
    feedback = [
        (row["value"], terms(candidate_text(row)), vectors.get(digest(candidate_text(row))))
        for row in conn.execute("SELECT candidates.*, feedback.value FROM feedback JOIN candidates USING (url)")
        if not is_excluded(row["url"], excluded_hosts)
    ]
    scored = []
    for row in candidates_to_rank(conn):
        key = comparison_key(row["url"])
        if key in known or is_excluded(row["url"], excluded_hosts):
            continue
        row_text = candidate_text(row)
        title_terms = terms(row["title"])
        item_terms = terms(row_text)
        vector = vectors.get(digest(row_text))
        best, matched_channel, matched_recent, matched_terms = 0.0, "", False, set()
        for channel, recent, weighted, group_vector in groups:
            common = item_terms.intersection(weighted)
            lexical = sum(
                math.log1p(weighted[term]) * (1.6 if term in title_terms else 1) for term in common
            ) / max(4, math.sqrt(len(item_terms)))
            semantic = max(0.0, cosine(vector, group_vector) - 0.47) * 3.0
            if len(common) < 2 and not semantic:
                continue
            score = (lexical + semantic) * (1.15 if recent else 1.0)
            if score > best:
                best, matched_channel, matched_recent, matched_terms = score, channel, recent, common
        if not best:
            continue
        adjustment = 0.0
        for value, rated_terms, rated_vector in feedback:
            union = item_terms | rated_terms
            overlap = len(item_terms & rated_terms) / len(union) if union else 0
            similarity = max(overlap, max(0.0, cosine(vector, rated_vector) - 0.5))
            adjustment += value * similarity
        period = "最近" if matched_recent else "長期"
        phrase = shared_phrase(row["title"], matched_terms) or shared_phrase(row["summary"], matched_terms)
        overlap_reason = f"「{phrase}」が共通しています。" if phrase else "作品の内容が近い候補です。"
        reason = f"「{matched_channel}」の投稿から見える{period}の関心と、{overlap_reason}"
        scored.append((row, key, best + 0.5 * math.tanh(adjustment), reason))
    chosen, site_counts, kind_counts = [], Counter(), Counter()
    while scored and len(chosen) < limit:
        def priority(item):
            row, _, score, _ = item
            return score / (1 + 0.30 * site_counts[site_name(row["url"])] + 0.13 * kind_counts[row["kind"]])

        pick = max(range(len(scored)), key=lambda index: priority(scored[index]))
        row, key, _, reason = scored.pop(pick)
        site = site_name(row["url"])
        if key in known or site_counts[site] >= PER_SITE:
            continue
        known.add(key)
        site_counts[site] += 1
        kind_counts[row["kind"]] += 1
        chosen.append((row["url"], reason))
    return chosen


def active_issue(conn):
    return conn.execute("SELECT max(id) FROM issues").fetchone()[0]


def advance_issue(conn, expected, excluded_hosts=(), *, require_full=False):
    conn.execute("BEGIN IMMEDIATE")
    current = active_issue(conn)
    if current != expected:
        return current, False
    selected = select_candidates(conn, excluded_hosts=excluded_hosts)
    sites = {site_name(url) for url, _ in selected}
    if len(sites) < 2 or (require_full and len(selected) < PAGE_SIZE):
        return current, False
    issue_id = conn.execute("INSERT INTO issues DEFAULT VALUES").lastrowid
    conn.executemany(
        "INSERT INTO issue_items VALUES (?, ?, ?, ?)",
        ((issue_id, position, url, reason) for position, (url, reason) in enumerate(selected, 1)),
    )
    return issue_id, True


def set_feedback(conn, issue_id, position, expected, value):
    conn.execute("BEGIN IMMEDIATE")
    row = conn.execute(
        "SELECT url, value FROM issue_items LEFT JOIN feedback USING (url) WHERE issue_id=? AND position=?",
        (issue_id, position),
    ).fetchone()
    if not row or (row["value"] or 0) != expected:
        return
    if row["value"] == value:
        conn.execute("DELETE FROM feedback WHERE url=?", (row["url"],))
    else:
        conn.execute(
            "INSERT INTO feedback VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET value=excluded.value",
            (row["url"], value),
        )
