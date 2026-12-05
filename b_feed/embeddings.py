import json
import math
from datetime import datetime, timezone

import httpx

from b_feed.ranking import MODEL, candidate_text, digest, profile_samples, profile_text


def prepare_embeddings(conn):
    groups = profile_samples(conn, datetime.now(timezone.utc))
    texts = [profile_text(channel, posts) for (channel, _), posts in groups.items()]
    texts.extend(candidate_text(row) for row in conn.execute(
        "SELECT * FROM candidates WHERE valid=1 ORDER BY checked DESC, url LIMIT 600"
    ))
    known = {row[0] for row in conn.execute("SELECT digest FROM embeddings WHERE model=?", (MODEL,))}
    pending = {digest(text): text for text in texts if digest(text) not in known}
    entries = list(pending.items())
    with httpx.Client(base_url="http://127.0.0.1:11434", trust_env=False, timeout=120) as client:
        for offset in range(0, len(entries), 16):
            batch = entries[offset:offset + 16]
            response = client.post("/api/embed", json={
                "model": MODEL, "input": [text for _, text in batch], "truncate": True,
            })
            response.raise_for_status()
            vectors = response.json()["embeddings"]
            if len(vectors) != len(batch) or any(
                not vector or not all(isinstance(n, (int, float)) and math.isfinite(n) for n in vector)
                for vector in vectors
            ):
                raise ValueError("埋め込みの応答が不正です")
            with conn:
                conn.executemany(
                    "INSERT OR IGNORE INTO embeddings VALUES (?, ?, ?)",
                    ((MODEL, key, json.dumps(vector)) for (key, _), vector in zip(batch, vectors)),
                )
    return len(entries)
