import hmac
import secrets
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.middleware.trustedhost import TrustedHostMiddleware

from b_feed.db import connect
from b_feed.ranking import active_issue, advance_issue, set_feedback

HERE = Path(__file__).resolve().parent
templates = Jinja2Templates(directory=HERE / "templates")


def create_app(root=None):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
    csrf_token = secrets.token_urlsafe(32)

    def check_token(token):
        if not token.isascii() or not hmac.compare_digest(token, csrf_token):
            raise HTTPException(403, "画面を開き直してから再度お試しください")

    @app.get("/")
    def home(request: Request, outcome: str = ""):
        with connect(root) as conn:
            issue = active_issue(conn)
            if issue is None:
                issue, _ = advance_issue(conn, None)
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
            "items": [(row, urlsplit(row["url"]).hostname) for row in rows],
            "issue": issue or 0,
            "outcome": outcome,
            "csrf": csrf_token,
            "sources": sources,
            "has_posts": configured,
        }, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})

    @app.post("/refresh")
    def refresh(issue: int = Form(), token: str = Form()):
        check_token(token)
        with connect(root) as conn:
            current, updated = advance_issue(conn, issue or None)
        target = "/" if updated or current != (issue or None) else "/?outcome=empty"
        return RedirectResponse(target, status_code=303)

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
