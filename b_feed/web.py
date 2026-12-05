import hmac
import logging
import secrets
from collections import Counter
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.parse import urlsplit

from fastapi import BackgroundTasks, FastAPI, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.middleware.trustedhost import TrustedHostMiddleware

from b_feed.collect import excluded_hosts
from b_feed.db import connect, data_dir
from b_feed.jobs import collection_running, run_collection
from b_feed.ranking import PAGE_SIZE, PER_SITE, active_issue, advance_issue, is_excluded, set_feedback, site_name

HERE = Path(__file__).resolve().parent
templates = Jinja2Templates(directory=HERE / "templates")


def create_app(root=None, sources_path=None):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
    csrf_token = secrets.token_urlsafe(32)
    root = root if root is not None else data_dir()
    blocked = excluded_hosts(sources_path) if sources_path else ()
    refill_lock = Lock()
    refilling = False
    last_refill = float("-inf")

    def refill():
        nonlocal refilling, last_refill
        try:
            run_collection(root, sources_path, embeddings=False, min_interval=0)
        except Exception:
            logging.getLogger(__name__).exception("追加収集に失敗しました")
        finally:
            with refill_lock:
                refilling = False
                last_refill = monotonic()

    def queue_refill(background):
        nonlocal refilling
        with refill_lock:
            if refilling or (sources_path and collection_running(root)):
                return True
            if not sources_path or monotonic() - last_refill < 30:
                return False
            refilling = True
            background.add_task(refill)
            return True

    def small_buffer(conn):
        counts = Counter()
        for row in conn.execute("""
            SELECT c.url FROM candidates AS c WHERE c.valid = 1
            AND NOT EXISTS (SELECT 1 FROM issue_items AS i WHERE i.url = c.url)
            AND NOT EXISTS (SELECT 1 FROM saved_urls AS s WHERE s.url = c.url)
        """):
            if not is_excluded(row["url"], blocked):
                counts[site_name(row["url"])] += 1
        return sum(min(2 * PER_SITE, count) for count in counts.values()) < 2 * PAGE_SIZE

    def check_token(token):
        if not token.isascii() or not hmac.compare_digest(token, csrf_token):
            raise HTTPException(403, "画面を開き直してから再度お試しください")

    @app.get("/")
    def home(request: Request, outcome: str = "", expected: int = 0):
        with connect(root) as conn:
            issue = active_issue(conn)
            if issue is None:
                issue, _ = advance_issue(conn, None, blocked)
            rows = conn.execute(
                """
                SELECT c.*, i.position, i.reason, f.value
                FROM issue_items AS i JOIN candidates AS c USING (url)
                LEFT JOIN feedback AS f USING (url)
                WHERE i.issue_id=? ORDER BY i.position
                """, (issue,),
            ).fetchall()
            sources = conn.execute("""
                SELECT count(*) AS total, max(succeeded) AS last_success,
                    count(error) AS failed FROM source_runs
            """).fetchone()
            configured = conn.execute("SELECT EXISTS(SELECT 1 FROM posts)").fetchone()[0]
        return templates.TemplateResponse(request, "home.html", {
            "items": [(row, urlsplit(row["url"]).hostname) for row in rows if not is_excluded(row["url"], blocked)],
            "issue": issue or 0,
            "outcome": outcome,
            "waiting": outcome == "collecting" and expected == (issue or 0),
            "csrf": csrf_token,
            "sources": sources,
            "has_posts": configured,
        }, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})

    @app.post("/refresh")
    def refresh(background: BackgroundTasks, issue: int = Form(), token: str = Form(), retry: bool = Form(False)):
        check_token(token)
        with connect(root) as conn:
            current, updated = advance_issue(conn, issue or None, blocked, require_full=bool(sources_path) and not retry)
            refill_soon = bool(sources_path) and updated and small_buffer(conn)
            has_posts = conn.execute("SELECT EXISTS(SELECT 1 FROM posts)").fetchone()[0]
        if updated or current != (issue or None):
            if refill_soon and not retry:
                queue_refill(background)
            target = "/"
        elif has_posts and not retry and queue_refill(background):
            target = f"/?outcome=collecting&expected={issue}"
        elif sources_path:
            if not retry:
                with connect(root) as conn:
                    current, updated = advance_issue(conn, issue or None, blocked)
            target = "/" if updated or current != (issue or None) else "/?outcome=empty"
        else:
            target = "/?outcome=empty"
        return RedirectResponse(target, status_code=303)

    @app.get("/collection-status")
    def collection_status():
        with refill_lock:
            return {"running": refilling or collection_running(root)}

    @app.post("/feedback")
    def feedback(
        issue: int = Form(), position: int = Form(), previous: int = Form(),
        value: int = Form(), token: str = Form(),
    ):
        check_token(token)
        if value not in (-1, 1) or previous not in (-1, 0, 1):
            raise HTTPException(422, "評価が無効です")
        with connect(root) as conn:
            set_feedback(conn, issue, position, previous, value)
            current = active_issue(conn)
        return RedirectResponse(f"/#item-{position}" if issue == current else "/", status_code=303)

    return app
