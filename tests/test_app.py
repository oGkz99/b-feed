from fastapi.testclient import TestClient
from lxml import html

from b_feed import web
from b_feed.db import connect
from b_feed.discord import import_file
from b_feed.ranking import active_issue, advance_issue, select_candidates
from b_feed.web import create_app
from tests.fixtures import seed


def content(response):
    tree = html.fromstring(response.content)
    issue = tree.xpath("//form[@action='/refresh']/input[@name='issue']/@value")[0]
    token = tree.xpath("//form[@action='/refresh']/input[@name='token']/@value")[0]
    links = tree.xpath("//li[@class='item']//h3/a/@href")
    return tree, {"issue": issue, "token": token}, links


def test_home_persistence_refresh_and_feedback(tmp_path):
    root = seed(tmp_path)
    with TestClient(create_app(root), base_url="http://localhost") as client:
        tree, initial, first = content(client.get("/"))
        assert len(first) == 12
        assert all("/known-" not in url and not url.endswith("unrelated") for url in first)
        assert len(set(tree.xpath("//span[@class='kind']/text()"))) == 3
        assert "公開日不明" in tree.text_content()
        assert any(
            "影絵" in reason.text_content() for reason in tree.xpath("//p[@class='reason']")
        )
        assert content(client.get("/"))[2] == first

        assert client.post("/refresh", data={**initial, "token": "不明"}).status_code == 403
        evaluated = client.post("/feedback", data={**initial, "position": 1, "value": 1, "previous": 0})
        assert content(evaluated)[0].xpath("//li[1]//button[@value='1']/@aria-pressed") == ["true"]
        retried = client.post("/feedback", data={**initial, "position": 1, "value": 1, "previous": 0})
        assert content(retried)[0].xpath("//li[1]//button[@value='1']/@aria-pressed") == ["true"]
        down = client.post("/feedback", data={**initial, "position": 1, "value": -1, "previous": 1})
        assert content(down)[0].xpath("//li[1]//button[@value='-1']/@aria-pressed") == ["true"]
        cleared = client.post("/feedback", data={**initial, "position": 1, "value": -1, "previous": -1})
        assert content(cleared)[0].xpath("//li[1]//button[@value='-1']/@aria-pressed") == ["false"]

        _, second_issue, second = content(client.post("/refresh", data=initial))
        assert len(second) == 12
        assert not set(first) & set(second)
        assert content(client.post("/refresh", data=initial))[2] == second

    with TestClient(create_app(root), base_url="http://localhost") as client:
        _, resumed, links = content(client.get("/"))
        assert links == second
        assert resumed["issue"] == second_issue["issue"]
        _, third_issue, third = content(client.post("/refresh", data=resumed))
        assert len(third) == 9
        assert not (set(first) | set(second)) & set(third)
        empty = client.post("/refresh", data=third_issue)
        assert content(empty)[2] == third
        assert "未紹介の候補がありません" in empty.text


def test_discord_reimport_and_dedup(tmp_path):
    root = seed(tmp_path)
    with connect(root) as conn:
        imported = root / "import" / "discord"
        for path in imported.glob("*.json"):
            import_file(conn, path)
        assert conn.execute("SELECT count(*) FROM posts").fetchone()[0] == 6
        assert conn.execute("SELECT count(*) FROM saved_urls").fetchone()[0] == 3
        selected = select_candidates(conn)
        assert len(selected) == 12
        assert all("known-" not in url for url, _ in selected)


def test_feedback_has_effect_on_ranking(tmp_path):
    root = seed(tmp_path)
    with connect(root) as conn:
        first, _ = advance_issue(conn, None)
        conn.commit()
        expected_first = select_candidates(conn)[0][0]
        other = conn.execute(
            "SELECT url FROM issue_items WHERE issue_id=? AND url NOT LIKE ? ORDER BY position LIMIT 1",
            (first, expected_first.rsplit("-", 1)[0] + "-%"),
        ).fetchone()[0]
        topic = expected_first.rsplit("-", 1)[0]
        conn.execute(
            "INSERT INTO feedback SELECT url, -1 FROM issue_items WHERE issue_id=? AND url LIKE ?",
            (first, topic + "-%"),
        )
        conn.execute("INSERT INTO feedback VALUES (?, 1)", (other,))
        reordered = select_candidates(conn)
        assert reordered[0][0] != expected_first
        assert active_issue(conn) == first


def test_refresh_refills_and_recovers_after_candidates_run_out(tmp_path, monkeypatch):
    root = seed(tmp_path)
    config = tmp_path / "sources.toml"
    config.write_text('excluded_hosts = ["simonwillison.net"]\n')
    replenished = []

    with connect(root) as conn:
        conn.execute("DELETE FROM candidates WHERE url NOT GLOB '*-[0123]'")
        old = [tuple(row) for row in conn.execute("SELECT * FROM candidates")]
        with conn:
            conn.executemany(
                "INSERT INTO candidates VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ((f"https://simonwillison.net/{index}", *row[1:]) for index, row in enumerate(old)),
            )

    def refill(root, _sources, **kwargs):
        assert kwargs["embeddings"] is False
        replenished.append(True)
        with connect(root) as conn:
            conn.executemany(
                "INSERT INTO candidates VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ((f"{row[0]}-new", *row[1:]) for row in old),
            )
        return 0

    monkeypatch.setattr(web, "run_collection", refill)
    with TestClient(create_app(root, config), base_url="http://localhost") as client:
        _, fields, first = content(client.get("/"))
        assert len(first) == 12
        assert all("simonwillison.net" not in url for url in first)
        waiting = client.post("/refresh", data=fields)
        assert "次の候補を追加収集中です" in waiting.text
        assert content(waiting)[2] == first
        assert client.get("/collection-status").json() == {"running": False}
        second = content(client.post("/refresh", data={**fields, "retry": True}))[2]
        assert len(second) == 12
        assert not set(first) & set(second)
        assert len(replenished) == 1


def test_saved_issue_excludes_removed_site_and_avoids_a_single_site_issue(tmp_path):
    root = seed(tmp_path)
    config = tmp_path / "sources.toml"
    config.write_text('excluded_hosts = ["simonwillison.net"]\n')
    with connect(root) as conn:
        conn.execute("DELETE FROM candidates WHERE url NOT LIKE 'https://topic-0.%'")
        conn.execute("""
            INSERT INTO candidates
            SELECT 'https://simonwillison.net/old', title, summary, '別名', kind,
                published, date_evidence, checked, valid FROM candidates LIMIT 1
        """)
        legacy = conn.execute("INSERT INTO issues DEFAULT VALUES").lastrowid
        conn.execute("INSERT INTO issue_items VALUES (?, 1, ?, '旧版の表示')", (legacy, "https://simonwillison.net/old"))
        assert len(select_candidates(conn, excluded_hosts={"simonwillison.net"})) == 4
        conn.commit()
        assert advance_issue(conn, legacy, {"simonwillison.net"}) == (legacy, False)
    with TestClient(create_app(root, config), base_url="http://localhost") as client:
        assert content(client.get("/"))[2] == []
