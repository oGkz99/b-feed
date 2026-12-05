from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


def normalized_url(value):
    try:
        parts = urlsplit(value.strip())
        host = parts.hostname
        port = parts.port
        if (
            parts.scheme not in {"http", "https"} or not host
            or parts.username is not None or parts.password is not None
            or any(char.isspace() for char in value.strip()) or "\\" in value
        ):
            return None
        host = host.lower().rstrip(".")
        if ":" in host:
            host = f"[{host}]"
        else:
            host = host.encode("idna").decode("ascii")
        if port is not None and (parts.scheme, port) not in {("http", 80), ("https", 443)}:
            host = f"{host}:{port}"
        query = urlencode([
            (key, val) for key, val in parse_qsl(parts.query, keep_blank_values=True)
            if not key.lower().startswith("utm_") and key.lower() not in {"fbclid", "gclid"}
        ])
        return urlunsplit((parts.scheme, host, parts.path or "/", query, ""))
    except (AttributeError, ValueError, UnicodeError):
        return None


def comparison_key(url):
    parts = urlsplit(url)
    query = urlencode(sorted(parse_qsl(parts.query, keep_blank_values=True)))
    return parts._replace(scheme="", path=parts.path.rstrip("/"), query=query).geturl()
