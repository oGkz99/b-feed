"""合成データだけを使う推薦順位の比較。実行にはローカルの bge-m3 を使う。"""
import tempfile
import time
from pathlib import Path

from b_feed.db import connect
from b_feed.embeddings import prepare_embeddings
from b_feed.ranking import select_candidates

PROFILES = [
    ("影絵の短編映画", "切り絵をコマ撮りした無声の短編映画。手作りの影絵や人形、照明の工夫を集めている。"),
    ("フィールド録音", "風や鳥の声、街角の音を採集した録音作品。屋外の環境音を使った自主制作の音楽に関心がある。"),
    ("物語ゲーム", "文章による選択肢から物語が分岐する、個人制作の短編ゲーム。対話や入力で結末が変化する。"),
]

CASES = [
    ("切り絵の夜", "影絵の人形をコマ撮りした短編映画。", "短編映画", "ja", True),
    ("梟の劇場", "無声映画の影絵と照明を記録する。", "短編映画", "ja", True),
    ("風を録る", "屋外で鳥の声や風をフィールド録音した自主制作作品。", "録音", "ja", True),
    ("街角の採集", "街角の音と環境音だけで制作した音楽。", "録音", "ja", True),
    ("駅の選択肢", "文章の選択肢で結末が変わる物語ゲーム。", "ゲーム", "ja", True),
    ("九つの結末", "対話と入力によって分岐する個人制作の短編ゲーム。", "ゲーム", "ja", True),
    ("Silhouettes at Dusk", "A silent animated short made with paper cutouts and stop-motion shadow puppets.", "film", "en", True),
    ("Paper Lanterns", "An independent shadow-puppet animation with a handmade lighting rig and no dialogue.", "film", "en", True),
    ("Wind on Tape", "Field recordings of birds and wind on a marsh, composed as an independent sound work.", "audio", "en", True),
    ("Listening to a Street", "An album assembled from outdoor environmental recordings and city sounds.", "audio", "en", True),
    ("A Fork in the Story", "Independent interactive fiction with branching narrative choices and different endings.", "game", "en", True),
    ("The Empty Terminal", "A short text adventure game driven by dialogue choices and typed responses.", "game", "en", True),
    ("Portfolio Balancing", "New methods of tracking a fixed-income corporate bond index.", "finance", "en", False),
    ("Kitchen Storage", "Shelving measurements and steps to assemble cabinet drawers.", "howto", "en", False),
    ("庭の支柱", "トマトと豆の苗を育てるための園芸用品。", "園芸", "ja", False),
    ("Accountancy Manual", "Year-end accounting records and tax documentation.", "reference", "en", False),
    ("橋の補修", "道路下のコンクリート構造の耐久性を再評価する。", "土木", "ja", False),
    ("Desktop Organisation", "A catalog of office accessories and filing systems.", "design", "en", False),
]


def report(conn):
    start = time.perf_counter()
    selected = select_candidates(conn)
    elapsed = time.perf_counter() - start
    cases = [CASES[int(url.rsplit("/", 1)[-1])] for url, _ in selected]
    return {
        "selected": len(cases),
        "relevant": sum(case[4] for case in cases),
        "cross_language_relevant": sum(case[3] == "en" and case[4] for case in cases),
        "select_seconds": round(elapsed, 3),
    }


def main():
    with tempfile.TemporaryDirectory(prefix="b-feed-benchmark-") as workdir:
        with connect(Path(workdir)) as conn:
            conn.executemany(
                "INSERT INTO posts VALUES (?, ?, ?, ?, ?)",
                ((str(index), channel, "2025-01-01T00:00:00+00:00", "note", text)
                 for index, (channel, text) in enumerate(PROFILES)),
            )
            conn.executemany(
                "INSERT INTO candidates VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
                (
                    (
                        f"https://archive-{index % 5}.example.test/items/{index}", title, text, f"資料庫 {index % 5}",
                        kind, "1999-01-01", "合成データ", "2026-01-01",
                    )
                    for index, (title, text, kind, _, _) in enumerate(CASES)
                ),
            )
            print("基準", report(conn))
            start = time.perf_counter()
            count = prepare_embeddings(conn)
            print("埋め込み", report(conn), {"prepared": count, "embed_seconds": round(time.perf_counter() - start, 2)})


if __name__ == "__main__":
    main()
