"""HTTP client for the MediTrace (Bun) backend.

The AI service never stores users or passwords. It authenticates by calling
the existing MediTrace login endpoint and keeps the session token in memory
for the current Streamlit session.
"""

from __future__ import annotations

import logging
from typing import Any

import requests

logger = logging.getLogger("meditrace.ai.auth")

MSG_BACKEND_UNAVAILABLE = (
    "The MediTrace backend is unavailable. Check that the backend is running and try again."
)


class BunUnavailableError(RuntimeError):
    """Raised when the MediTrace backend cannot be reached or returns a server error."""


class BunClient:
    def __init__(self, base_url: str):
        self.base_url = base_url.rstrip("/")
        self.session = requests.Session()
        self._csrf: str | None = None

    # -- internal helpers -------------------------------------------------
    def _refresh_csrf(self) -> None:
        try:
            r = self.session.get(self.base_url + "/", timeout=10)
            # cookie may be set
            c = self.session.cookies.get("mt_csrf")
            if c:
                self._csrf = c
        except Exception as exc:  # noqa: BLE001
            logger.warning("csrf_refresh_failed: %s", type(exc).__name__)

    def _headers(self) -> dict[str, str]:
        h = {"Accept": "application/json"}
        if self._csrf:
            h["X-CSRF-Token"] = self._csrf
        return h

    def _ensure_csrf(self) -> None:
        if not self._csrf:
            self._refresh_csrf()

    @staticmethod
    def _log_backend_error(action: str, path: str, exc: Exception) -> None:
        logger.warning("backend_unavailable action=%s path=%s error=%s", action, path, type(exc).__name__)

    # -- auth -------------------------------------------------------------
    def login(self, email: str, password: str) -> dict[str, Any]:
        self._ensure_csrf()
        try:
            r = self.session.post(
                self.base_url + "/api/v1/auth/login",
                json={"email": email, "password": password},
                headers=self._headers(),
                timeout=15,
            )
        except (requests.ConnectionError, requests.Timeout) as exc:
            self._log_backend_error("login", "/api/v1/auth/login", exc)
            raise BunUnavailableError(MSG_BACKEND_UNAVAILABLE) from exc
        if r.status_code != 200:
            try:
                msg = r.json().get("error", r.text)
            except Exception:
                msg = r.text
            raise RuntimeError(f"Login failed ({r.status_code}): {msg}")
        data = r.json()
        # refresh csrf from cookie
        c = self.session.cookies.get("mt_csrf")
        if c:
            self._csrf = c
        return data

    def logout(self) -> None:
        try:
            self._ensure_csrf()
            self.session.post(self.base_url + "/api/v1/auth/logout", headers=self._headers(), timeout=10)
        except Exception as exc:  # noqa: BLE001
            logger.warning("logout_failed: %s", type(exc).__name__)
        self.session.cookies.clear()

    def me(self) -> dict[str, Any] | None:
        try:
            r = self.session.get(self.base_url + "/api/v1/auth/me", headers=self._headers(), timeout=10)
        except (requests.ConnectionError, requests.Timeout) as exc:
            self._log_backend_error("me", "/api/v1/auth/me", exc)
            raise BunUnavailableError(MSG_BACKEND_UNAVAILABLE) from exc
        if r.status_code != 200:
            return None
        return r.json()

    # -- generic request --------------------------------------------------
    def request(self, method: str, path: str, **kwargs) -> requests.Response:
        if method.upper() in ("POST", "PATCH", "PUT", "DELETE"):
            self._ensure_csrf()
            kwargs.setdefault("headers", {})
            kwargs["headers"] = {**self._headers(), **kwargs["headers"]}
        else:
            kwargs.setdefault("headers", {})
            kwargs["headers"] = {**{"Accept": "application/json"}, **kwargs["headers"]}
        url = self.base_url + path
        try:
            return self.session.request(method, url, timeout=kwargs.pop("timeout", 30), **kwargs)
        except (requests.ConnectionError, requests.Timeout) as exc:
            self._log_backend_error(method.upper(), path, exc)
            raise BunUnavailableError(MSG_BACKEND_UNAVAILABLE) from exc

    def _raise_for_status(self, r: requests.Response, path: str) -> None:
        try:
            r.raise_for_status()
        except requests.HTTPError as exc:
            if r.status_code >= 500:
                self._log_backend_error("http", path, exc)
                raise BunUnavailableError(MSG_BACKEND_UNAVAILABLE) from exc
            raise

    def get_json(self, path: str, **kwargs) -> dict[str, Any]:
        r = self.request("GET", path, **kwargs)
        self._raise_for_status(r, path)
        return r.json()

    def post_json(self, path: str, payload: dict | None = None, **kwargs) -> dict[str, Any]:
        r = self.request("POST", path, json=payload or {}, **kwargs)
        self._raise_for_status(r, path)
        return r.json()

    def download(self, path: str) -> tuple[bytes, str]:
        r = self.request("GET", path)
        self._raise_for_status(r, path)
        mime = r.headers.get("Content-Type", "application/octet-stream")
        return r.content, mime
