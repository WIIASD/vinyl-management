#!/usr/bin/env python3
"""End-to-end integration test against the built frontend + FastAPI server or container.

Starts a lightweight mock Discogs HTTP server on 127.0.0.1:18201, then exercises
health, auto-discovered username sync, purchase CRUD, Discogs write endpoints,
preorders, unassigned purchases, wantlist delete, settings, exports, and SPA HTML.
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse


class MockDiscogsState:
    def __init__(self) -> None:
        self.updated_instances: list[dict[str, Any]] = []
        self.updated_fields: list[dict[str, Any]] = []
        self.deleted_wants: list[str] = []


def make_discogs_handler(state: MockDiscogsState):
    class DiscogsHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, code: int, payload: Any) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("X-Discogs-Ratelimit-Remaining", "55")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or "0")
            if length == 0:
                return {}
            return json.loads(self.rfile.read(length).decode("utf-8"))

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path == "/oauth/identity":
                self._send_json(200, {"id": 1, "username": "demo_user"})
            elif path == "/users/demo_user/collection/folders":
                self._send_json(
                    200,
                    {
                        "folders": [
                            {"id": 0, "name": "All", "count": 1},
                            {"id": 1, "name": "Uncategorized", "count": 1},
                        ]
                    },
                )
            elif path == "/users/demo_user/collection/fields":
                self._send_json(
                    200,
                    {
                        "fields": [
                            {
                                "id": 1,
                                "name": "Media Condition",
                                "type": "dropdown",
                                "position": 1,
                                "options": ["Mint (M)", "Near Mint (NM or M-)"],
                            },
                            {
                                "id": 2,
                                "name": "Sleeve Condition",
                                "type": "dropdown",
                                "position": 2,
                                "options": ["Mint (M)", "Near Mint (NM or M-)"],
                            },
                            {
                                "id": 3,
                                "name": "Notes",
                                "type": "textarea",
                                "position": 3,
                            },
                        ]
                    },
                )
            elif path == "/users/demo_user/collection/folders/0/releases":
                self._send_json(
                    200,
                    {
                        "pagination": {
                            "page": 1,
                            "pages": 1,
                            "per_page": 100,
                            "items": 1,
                        },
                        "releases": [
                            {
                                "instance_id": 1001,
                                "folder_id": 1,
                                "date_added": "2026-10-01T00:00:00Z",
                                "rating": 0,
                                "notes": [
                                    {"field_id": 3, "value": "Demo Shop. Total 85.00$"}
                                ],
                                "basic_information": {
                                    "id": 5001,
                                    "title": "Sample OST",
                                    "artists": [{"name": "Demo Composer"}],
                                    "year": 2025,
                                    "genres": ["Stage & Screen"],
                                    "styles": ["Soundtrack"],
                                    "labels": [
                                        {"name": "Demo Label", "catno": "DL-01"}
                                    ],
                                    "formats": [
                                        {
                                            "name": "Vinyl",
                                            "qty": "2",
                                            "descriptions": ["LP", "Limited Edition"],
                                        }
                                    ],
                                    "cover_image": "",
                                    "thumb": "",
                                    "master_id": 99,
                                },
                            }
                        ],
                    },
                )
            elif path == "/releases/5001":
                self._send_json(
                    200,
                    {
                        "id": 5001,
                        "tracklist": [
                            {"position": "A1", "title": "Opening", "duration": "3:12"}
                        ],
                        "identifiers": [{"type": "Barcode", "value": "123456"}],
                        "community": {
                            "have": 50,
                            "want": 120,
                            "rating": {"average": 4.9},
                        },
                        "lowest_price": 110.0,
                        "num_for_sale": 4,
                        "videos": [],
                    },
                )
            elif path == "/users/demo_user/wants":
                self._send_json(
                    200,
                    {
                        "pagination": {
                            "page": 1,
                            "pages": 1,
                            "per_page": 100,
                            "items": 1,
                        },
                        "wants": [
                            {
                                "id": 7001,
                                "date_added": "2026-09-01T00:00:00Z",
                                "basic_information": {
                                    "id": 7001,
                                    "title": "Wanted Soundtrack",
                                    "artists": [{"name": "Demo Artist"}],
                                    "year": 2023,
                                    "genres": ["Stage & Screen"],
                                    "styles": ["Soundtrack"],
                                    "labels": [],
                                    "formats": [],
                                    "cover_image": "",
                                    "thumb": "",
                                    "master_id": None,
                                    "resource_url": "",
                                },
                            }
                        ],
                    },
                )
            elif path == "/users/demo_user/collection/value":
                self._send_json(
                    200,
                    {"minimum": "$90.00", "median": "$120.00", "maximum": "$180.00"},
                )
            elif path == "/marketplace/stats/5001":
                self._send_json(
                    200,
                    {
                        "num_for_sale": 5,
                        "lowest_price": {"value": 125.0, "currency": "USD"},
                        "blocked_from_sale": False,
                    },
                )
            elif path == "/marketplace/stats/7001":
                self._send_json(
                    200,
                    {
                        "num_for_sale": 2,
                        "lowest_price": {"value": 68.0, "currency": "USD"},
                        "blocked_from_sale": False,
                    },
                )
            else:
                self._send_json(404, {"message": f"Unhandled mock GET {path}"})

        def do_POST(self) -> None:
            path = urlparse(self.path).path
            body = self._read_json()
            if "/fields/" in path:
                state.updated_fields.append({"path": path, "body": body})
                self.send_response(204)
                self.end_headers()
            elif "/instances/" in path:
                state.updated_instances.append({"path": path, "body": body})
                self.send_response(204)
                self.end_headers()
            else:
                self._send_json(404, {"message": f"Unhandled mock POST {path}"})

        def do_DELETE(self) -> None:
            path = urlparse(self.path).path
            if path.startswith("/users/demo_user/wants/"):
                state.deleted_wants.append(path)
                self.send_response(204)
                self.end_headers()
            else:
                self._send_json(404, {"message": f"Unhandled mock DELETE {path}"})

    return DiscogsHandler


def _http_json(
    base_url: str,
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
) -> tuple[int, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        f"{base_url}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data is not None else {},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        raw = resp.read()
        return resp.status, (json.loads(raw.decode("utf-8")) if raw else None)


def _http_text(base_url: str, path: str) -> tuple[int, str]:
    with urllib.request.urlopen(f"{base_url}{path}", timeout=10) as resp:
        return resp.status, resp.read().decode("utf-8")


def main() -> None:
    base_url = os.environ.get("BASE_URL", "http://127.0.0.1:18000").rstrip("/")
    mock_port = int(os.environ.get("MOCK_DISCOGS_PORT", "18201"))

    state = MockDiscogsState()
    server = ThreadingHTTPServer(("127.0.0.1", mock_port), make_discogs_handler(state))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        # Wait for server to come up
        for _ in range(40):
            try:
                code, health = _http_json(base_url, "GET", "/api/health")
                if code == 200:
                    break
            except (OSError, urllib.error.URLError):
                time.sleep(0.25)
        else:
            raise RuntimeError(f"Service at {base_url} did not become ready in time")

        assert health["status"] == "ok"
        assert health["discogs_configured"] is True

        # Auth status & CSRF protection (auth disabled by default, CSRF always on)
        code, auth_status = _http_json(base_url, "GET", "/api/auth/status")
        assert code == 200
        assert auth_status["auth_enabled"] is False
        assert auth_status["authenticated"] is True

        cross_req = urllib.request.Request(
            f"{base_url}/api/settings",
            data=json.dumps({"price_refresh_mode": "weekly"}).encode("utf-8"),
            method="PATCH",
            headers={
                "Content-Type": "application/json",
                "Origin": "https://evil.example",
            },
        )
        try:
            urllib.request.urlopen(cross_req, timeout=10)
            raise AssertionError("Expected 403 for cross-origin PATCH /api/settings")
        except urllib.error.HTTPError as err:
            assert err.code == 403, f"Expected 403, got {err.code}"

        # SPA HTML
        code, html = _http_text(base_url, "/")
        assert code == 200
        assert "<title>Vinyl Dashboard</title>" in html

        # Full sync triggers auto-discovery of demo_user + deep fetch + price stats + wantlist
        code, trig = _http_json(
            base_url, "POST", "/api/sync/trigger", {"job_type": "full"}
        )
        assert code == 202
        assert trig["job_type"] == "full"

        for _ in range(40):
            _, status = _http_json(base_url, "GET", "/api/sync/status")
            if not status["progress"]["running"]:
                break
            time.sleep(0.25)
        else:
            raise RuntimeError("Sync job did not finish in time")

        assert status["last_run"]["status"] == "success", status["last_run"]
        assert status["discogs_username"] == "demo_user"
        assert status["last_run"]["items_synced"] == 1
        assert status["last_run"]["deep_fetched"] == 1
        assert status["last_run"]["prices_refreshed"] == 1
        assert status["last_run"]["wantlist_synced"] == 1

        # Purchase inbox hint parsed from Discogs notes
        _, inbox = _http_json(base_url, "GET", "/api/purchases/inbox")
        assert len(inbox) == 1
        assert inbox[0]["hint"]["suggested_price_usd"] == 85.0

        # Save purchase and verify valuation
        code, _ = _http_json(
            base_url,
            "PUT",
            "/api/collection/5001/purchase",
            {"price_usd": 85.0, "retailer": "Demo Shop", "purchase_date": "2026-10-01"},
        )
        assert code == 200

        _, stats = _http_json(base_url, "GET", "/api/stats")
        assert stats["total_cost_usd"] == 85.0
        assert stats["fallback_value_usd"] == 125.0
        assert stats["traded_gain_usd"] == 40.0
        assert stats["discogs_median_usd"] == 120.0

        # Discogs write endpoints
        code, updated = _http_json(
            base_url,
            "PATCH",
            "/api/collection/5001/discogs",
            {"rating": 5, "media_condition": "Mint (M)"},
        )
        assert code == 200
        assert updated["rating"] == 5
        assert len(state.updated_instances) == 1
        assert len(state.updated_fields) == 1

        # Preorder & unassigned CRUD
        code, po = _http_json(
            base_url,
            "POST",
            "/api/preorders",
            {"title": "Test Preorder", "price_usd": 50.0, "retailer": "Demo Shop"},
        )
        assert code == 201
        code, _ = _http_json(base_url, "DELETE", f"/api/preorders/{po['id']}")
        assert code == 204

        code, ua = _http_json(
            base_url,
            "POST",
            "/api/unassigned",
            {"title": "Test Unassigned", "price_usd": 30.0, "retailer": "Demo Shop"},
        )
        assert code == 201
        code, _ = _http_json(base_url, "DELETE", f"/api/unassigned/{ua['id']}")
        assert code == 204

        # Settings & exports
        code, s = _http_json(
            base_url, "PATCH", "/api/settings", {"price_refresh_mode": "weekly"}
        )
        assert code == 200
        assert s["price_refresh_mode"] == "weekly"

        code, backup = _http_json(base_url, "GET", "/api/export/json")
        assert code == 200
        assert "5001" in backup["purchases_db"]

        code, csv_text = _http_text(base_url, "/api/export/csv")
        assert code == 200
        assert "Sample OST" in csv_text

        # Wantlist price tracking, watch update, status, and delete synced to mock Discogs
        code, wl_status = _http_json(base_url, "GET", "/api/wantlist/status")
        assert code == 200
        assert wl_status["total_count"] == 1

        code, watched = _http_json(
            base_url,
            "PATCH",
            "/api/wantlist/7001/watch",
            {"priority": "high", "target_price_usd": 75.0},
        )
        assert code == 200
        assert watched["priority"] == "high"

        code, refreshed = _http_json(base_url, "POST", "/api/wantlist/7001/refresh")
        assert code == 200
        assert refreshed["lowest_price"] == 68.0
        assert refreshed["is_target_hit"] is True

        code, _ = _http_json(base_url, "DELETE", "/api/wantlist/7001")
        assert code == 204
        assert state.deleted_wants == ["/users/demo_user/wants/7001"]

        print("Integration test PASSED")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
