import json
from datetime import datetime, timedelta, timezone

from b_feed.db import connect
from b_feed.discord import import_file

TOPICS = [
    ("実験映像", "実験映像と影絵の短編で、手描きのアニメーションや光学合成に興味がある。"),
    ("インディーゲーム", "個人制作のゲームとゲーム史。interactive fiction and experimental adventure games."),
    ("録音文化", "自主制作の電子音楽やフィールド録音に興味がある。electronic music and field recording."),
]


def seed(root):
    imported = root / "import" / "discord"
    imported.mkdir(parents=True, exist_ok=True)
    now = datetime.now(timezone.utc)
    for index, (channel, body) in enumerate(TOPICS):
        path = imported / f"channel-{index}.json"
        path.write_text(json.dumps({
            "channel": {"name": channel},
            "messages": [
                {"id": f"{index}-1", "timestamp": now.isoformat(), "content": body},
                {
                    "id": f"{index}-2",
                    "timestamp": (now - timedelta(days=700)).isoformat(),
                    "content": f"{body} https://example.test/known-{index}?utm_source=discord",
                    "embeds": [{"title": channel, "description": body}],
                },
            ],
        }, ensure_ascii=False), encoding="utf-8")
    names = [
        ("影絵の習作", "実験映像", "手描きの影絵と光学合成を用いた短編で、画材や機材を制作記録で紹介している。"),
        ("The Lantern Game", "ゲーム", "An experimental adventure game blending interactive fiction with independent game design."),
        ("街角の音を採集する", "音楽", "夕方の街のフィールド録音と電子音楽を組み合わせた自主制作作品。録音の工程も紹介している。"),
    ]
    with connect(root) as conn:
        for path in imported.glob("*.json"):
            import_file(conn, path)
        candidates = []
        for topic, (title, kind, text) in enumerate(names):
            for index in range(11):
                candidates.append((
                    f"https://topic-{topic}.example.test/{topic}-{index}", f"{title} {index + 1:02d}", text,
                    f"合成資料庫 {index % 4 + 1}", kind, "1998-04-15" if index % 2 else None,
                    "ダミーの公開情報" if index % 2 else None, now.isoformat(), 1,
                ))
            candidates.append((
                f"http://example.test/known-{topic}/", f"{title} 保存済み", text,
                "合成資料庫", kind, None, None, now.isoformat(), 1,
            ))
        candidates.append((
            "https://example.test/unrelated", "野菜の植え付け", "トマトときゅうりの土壌管理。",
            "合成資料庫", "園芸", None, None, now.isoformat(), 1,
        ))
        conn.executemany("INSERT INTO candidates VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", candidates)
    return root
