import secrets
from urllib.parse import urljoin

import httpx
from fastapi import HTTPException


class MinifluxClient:
    """Miniflux REST APIへの単純なHTTP境界。"""

    def __init__(self, base_url, token, transport=None):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.http = httpx.Client(
            timeout=15, follow_redirects=False, trust_env=False, transport=transport,
        )

    def request(self, method, path, *, params=None, json=None, content=None, headers=None):
        if not self.token:
            raise HTTPException(503, "MINIFLUX_API_TOKEN を .env に設定してください")
        try:
            response = self.http.request(
                method, urljoin(self.base_url + "/", "v1/" + path.lstrip("/")),
                headers={"X-Auth-Token": self.token, **(headers or {})},
                params=params, json=json, content=content,
            )
            response.raise_for_status()
        except httpx.HTTPStatusError as error:
            status = 400 if error.response.status_code < 500 else 502
            raise HTTPException(status, f"Miniflux API がHTTP {error.response.status_code}を返しました") from error
        except httpx.HTTPError as error:
            raise HTTPException(503, "Minifluxに接続できません。Composeの状態を確認してください") from error
        if response.status_code == 204 or not response.content:
            return None
        if "json" in response.headers.get("content-type", ""):
            return response.json()
        return response.content

    def random_entry(self, category_id=None, search=None, choose=secrets.randbelow, status="all", feed_id=None):
        params = {"status": status if status in {"read", "unread"} else ["read", "unread"], "order": "id", "direction": "desc", "limit": 1, "offset": 0}
        if status == "starred":
            params["starred"] = "true"
        if category_id is not None:
            params["category_id"] = category_id
        if feed_id is not None:
            params["feed_id"] = feed_id
        if search:
            params["search"] = search
        first = self.request("GET", "entries/ids", params=params)
        total = int(first.get("total", 0))
        if total < 1:
            return None
        offset = choose(total)
        if offset:
            params["offset"] = offset
            result = self.request("GET", "entries/ids", params=params)
        else:
            result = first
        entry_ids = result.get("entry_ids", [])
        if not entry_ids:
            return None
        return self.request("GET", f"entries/{int(entry_ids[0])}")
