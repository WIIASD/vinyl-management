#!/usr/bin/env python3
"""Automated Day-0 onboarding, sync, Gatefold, and static showcase E2E suite.

Runs a self-contained offline Mock Discogs HTTP server (including in-memory PNG
covers) and exercises both:
  - Phase 1 (unconfigured): fresh empty DATA_DIR, DISCOGS_TOKEN=""
  - Phase 2 (configured): same DATA_DIR, DISCOGS_TOKEN=mock-token,
    DISCOGS_USERNAME="" (auto-discovery), SHOWCASE_EXPORT_DIR enabled, real
    browser click on "Full Sync + Prices", Gatefold inspection, and static
    showcase zero-/api/ verification.

Supports:
  --mode local    Spawns uvicorn + Python static server (no Docker needed)
  --mode compose  Uses the repository docker-compose.yml (used in CI)
"""

from __future__ import annotations

import argparse
import functools
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zlib
from http.server import (
    BaseHTTPRequestHandler,
    SimpleHTTPRequestHandler,
    ThreadingHTTPServer,
)
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parents[2]
BROWSER_CHECK = REPO_ROOT / "tests" / "integration" / "day0_browser_check.mjs"
EXPECTED_USERNAME = "demo_user"
IFA_F_TENTATIVE = 0x40


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def make_solid_png(
    rgb: tuple[int, int, int],
    accent: tuple[int, int, int],
    size: int = 16,
) -> bytes:
    """Generate a valid RGB PNG image purely with Python stdlib."""
    rows: list[bytes] = []
    for y in range(size):
        row = bytearray([0])  # filter type 0 (None)
        for x in range(size):
            is_border = x in (0, size - 1) or y in (0, size - 1)
            is_band = size // 3 <= y <= (size * 2) // 3 and size // 4 <= x <= (size * 3) // 4
            pixel = accent if (is_border or is_band) else rgb
            row.extend(pixel)
        rows.append(bytes(row))
    raw = b"".join(rows)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, level=6))
        + _png_chunk(b"IEND", b"")
    )


def build_mock_fixtures(
    cover_base_url: str,
) -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]]]:
    """Return 3 diverse mock releases (2LP colored OST, numbered LP, 7\" single)."""
    collection = [
        {
            "instance_id": 1001,
            "folder_id": 1,
            "date_added": "2026-10-01T00:00:00Z",
            "rating": 0,
            "notes": [{"field_id": 3, "value": "Demo Shop. Total 85.00$"}],
            "basic_information": {
                "id": 5001,
                "title": "Starlight Harbor OST",
                "artists": [{"name": "Aoi Soundworks"}],
                "year": 2025,
                "genres": ["Stage & Screen"],
                "styles": ["Soundtrack", "Anison"],
                "labels": [{"name": "Demo Label", "catno": "DL-01"}],
                "formats": [
                    {
                        "name": "Vinyl",
                        "qty": "2",
                        "text": "Translucent Cyan",
                        "descriptions": ["LP", "Album", "Limited Edition"],
                    }
                ],
                "cover_image": f"{cover_base_url}/images/cover-ost.png",
                "thumb": f"{cover_base_url}/images/cover-ost.png",
                "master_id": 9901,
            },
        },
        {
            "instance_id": 1002,
            "folder_id": 1,
            "date_added": "2026-10-02T00:00:00Z",
            "rating": 0,
            "notes": [{"field_id": 3, "value": "Limited #042/500. Demo Shop. Total 48.00$"}],
            "basic_information": {
                "id": 5002,
                "title": "Amber Nocturne",
                "artists": [{"name": "Kuroi Ensemble"}],
                "year": 2024,
                "genres": ["Jazz"],
                "styles": ["Modal"],
                "labels": [{"name": "Brass Press", "catno": "BP-042"}],
                "formats": [
                    {
                        "name": "Vinyl",
                        "qty": "1",
                        "text": "Amber Smoke",
                        "descriptions": ["LP", "Limited Edition", "Numbered"],
                    }
                ],
                "cover_image": f"{cover_base_url}/images/cover-numbered.png",
                "thumb": f"{cover_base_url}/images/cover-numbered.png",
                "master_id": 9902,
            },
        },
        {
            "instance_id": 1003,
            "folder_id": 1,
            "date_added": "2026-10-03T00:00:00Z",
            "rating": 0,
            "notes": [{"field_id": 3, "value": "Demo Shop. Total 22.00$"}],
            "basic_information": {
                "id": 5003,
                "title": "Midnight Signal",
                "artists": [{"name": "Harbor Lights"}],
                "year": 2026,
                "genres": ["Electronic"],
                "styles": ["Synthwave"],
                "labels": [{"name": "Pulse 45", "catno": "P45-07"}],
                "formats": [
                    {
                        "name": "Vinyl",
                        "qty": "1",
                        "text": "Crimson",
                        "descriptions": ['7"', "Single"],
                    }
                ],
                "cover_image": f"{cover_base_url}/images/cover-single.png",
                "thumb": f"{cover_base_url}/images/cover-single.png",
                "master_id": 9903,
            },
        },
    ]

    details: dict[int, dict[str, Any]] = {
        5001: {
            "id": 5001,
            "tracklist": [
                {"position": "A1", "title": "Harbor Dawn", "duration": "3:12"},
                {"position": "B1", "title": "Paper Lanterns", "duration": "4:05"},
                {"position": "C1", "title": "Night Ferry", "duration": "3:44"},
                {"position": "D1", "title": "Starlight Reprise", "duration": "5:10"},
            ],
            "identifiers": [{"type": "Barcode", "value": "123456001"}],
            "community": {"have": 50, "want": 120, "rating": {"average": 4.9}},
            "lowest_price": 110.0,
            "num_for_sale": 4,
            "videos": [],
        },
        5002: {
            "id": 5002,
            "tracklist": [
                {"position": "A1", "title": "Nocturne in Gold", "duration": "6:01"},
                {"position": "B1", "title": "Quiet Platform", "duration": "4:52"},
            ],
            "identifiers": [{"type": "Barcode", "value": "123456002"}],
            "community": {"have": 30, "want": 85, "rating": {"average": 4.8}},
            "lowest_price": 75.0,
            "num_for_sale": 2,
            "videos": [],
        },
        5003: {
            "id": 5003,
            "tracklist": [
                {"position": "A1", "title": "Midnight Signal", "duration": "3:38"},
                {"position": "B1", "title": "Beacon (Dub)", "duration": "3:51"},
            ],
            "identifiers": [{"type": "Barcode", "value": "123456003"}],
            "community": {"have": 19, "want": 44, "rating": {"average": 4.6}},
            "lowest_price": 29.0,
            "num_for_sale": 3,
            "videos": [],
        },
    }
    return collection, details


def make_discogs_handler(
    collection: list[dict[str, Any]],
    details: dict[int, dict[str, Any]],
    covers: dict[str, bytes],
):
    stats_by_id = {
        5001: {"num_for_sale": 5, "lowest_price": {"value": 125.0, "currency": "USD"}},
        5002: {"num_for_sale": 2, "lowest_price": {"value": 78.0, "currency": "USD"}},
        5003: {"num_for_sale": 3, "lowest_price": {"value": 31.0, "currency": "USD"}},
        7001: {"num_for_sale": 2, "lowest_price": {"value": 68.0, "currency": "USD"}},
    }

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

        def _send_png(self, data: bytes) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Cache-Control", "public, max-age=300")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path in covers:
                self._send_png(covers[path])
            elif path == "/oauth/identity":
                self._send_json(200, {"id": 1, "username": EXPECTED_USERNAME})
            elif path == f"/users/{EXPECTED_USERNAME}/collection/folders":
                self._send_json(
                    200,
                    {
                        "folders": [
                            {"id": 0, "name": "All", "count": len(collection)},
                            {"id": 1, "name": "Uncategorized", "count": len(collection)},
                        ]
                    },
                )
            elif path == f"/users/{EXPECTED_USERNAME}/collection/fields":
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
            elif path == f"/users/{EXPECTED_USERNAME}/collection/folders/0/releases":
                self._send_json(
                    200,
                    {
                        "pagination": {
                            "page": 1,
                            "pages": 1,
                            "per_page": 100,
                            "items": len(collection),
                        },
                        "releases": collection,
                    },
                )
            elif path == f"/users/{EXPECTED_USERNAME}/collection/value":
                self._send_json(
                    200,
                    {"minimum": "$180.00", "median": "$234.00", "maximum": "$320.00"},
                )
            elif path == f"/users/{EXPECTED_USERNAME}/wants":
                self._send_json(
                    200,
                    {
                        "pagination": {"page": 1, "pages": 1, "per_page": 100, "items": 1},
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
            elif path.startswith("/releases/"):
                raw_id = path.removeprefix("/releases/")
                if raw_id.isdigit() and int(raw_id) in details:
                    self._send_json(200, details[int(raw_id)])
                else:
                    self._send_json(404, {"message": f"Unknown release {raw_id}"})
            elif path.startswith("/marketplace/stats/"):
                raw_id = path.removeprefix("/marketplace/stats/")
                if raw_id.isdigit() and int(raw_id) in stats_by_id:
                    payload = dict(stats_by_id[int(raw_id)])
                    payload["blocked_from_sale"] = False
                    self._send_json(200, payload)
                else:
                    self._send_json(404, {"message": f"Unknown stats {raw_id}"})
            else:
                self._send_json(404, {"message": f"Unhandled mock GET {path}"})

    return DiscogsHandler


class QuietStaticHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        return


def get_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def http_json(url: str, timeout: float = 5.0) -> Any:
    with urllib.request.urlopen(url, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def wait_for_health(
    base_url: str,
    *,
    expect_configured: bool,
    timeout_s: float = 30.0,
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_s
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            data = http_json(f"{base_url}/api/health", timeout=3.0)
            if data.get("status") == "ok" and data.get("discogs_configured") is expect_configured:
                return data
            last_err = RuntimeError(f"Unexpected health payload: {data}")
        except (OSError, urllib.error.URLError, ValueError, RuntimeError) as exc:
            last_err = exc
        time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for healthy API at {base_url}: {last_err}")


def wait_for_http_ready(url: str, *, timeout_s: float = 20.0) -> None:
    deadline = time.monotonic() + timeout_s
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3.0) as resp:
                if resp.status < 500:
                    return
                last_err = RuntimeError(f"HTTP {resp.status} from {url}")
        except urllib.error.HTTPError as exc:
            if exc.code < 500:
                return
            last_err = exc
        except (OSError, urllib.error.URLError) as exc:
            last_err = exc
        time.sleep(0.2)
    raise RuntimeError(f"Timed out waiting for HTTP server at {url}: {last_err}")


def _read_ipv6_addr_state(
    proc_path: Path = Path("/proc/net/if_inet6"),
) -> tuple[bool, tuple[tuple[str, str, str, str], ...]] | None:
    try:
        raw = proc_path.read_text(encoding="utf-8")
    except OSError:
        return None

    has_tentative = False
    entries: list[tuple[str, str, str, str]] = []
    for line in raw.splitlines():
        parts = line.split()
        if len(parts) < 6:
            continue
        try:
            flags = int(parts[4], 16)
        except ValueError:
            continue
        if flags & IFA_F_TENTATIVE:
            has_tentative = True
        entries.append((parts[0], parts[1], parts[4], parts[5]))
    return has_tentative, tuple(sorted(entries))


def wait_for_host_network_settled(*, timeout_s: float = 10.0, settle_s: float = 0.25) -> None:
    """Wait until Docker veth/bridge IPv6 link-local addresses exit tentative (DAD) state."""
    deadline = time.monotonic() + timeout_s
    prev_snapshot: tuple[tuple[str, str, str, str], ...] | None = None
    while time.monotonic() < deadline:
        state = _read_ipv6_addr_state()
        if state is None:
            return
        has_tentative, snapshot = state
        if not has_tentative and prev_snapshot is not None and snapshot == prev_snapshot:
            return
        prev_snapshot = None if has_tentative else snapshot
        time.sleep(settle_s)


def find_node() -> str:
    node = shutil.which("node")
    if node:
        return node
    raise RuntimeError("node (v22+) not found on PATH")


def run_browser_check(
    *,
    phase: str,
    dashboard_url: str,
    showcase_url: str | None = None,
    expected_records: int = 3,
    expected_titles: list[str] | None = None,
    screenshots_dir: Path | None = None,
) -> dict[str, Any]:
    cmd = [
        find_node(),
        str(BROWSER_CHECK),
        "--phase",
        phase,
        "--dashboard-url",
        dashboard_url,
    ]
    if showcase_url:
        cmd.extend(["--showcase-url", showcase_url])
    cmd.extend(["--expected-records", str(expected_records)])
    if expected_titles:
        cmd.extend(["--expected-titles", "||".join(expected_titles)])
    cmd.extend(["--expected-username", EXPECTED_USERNAME])
    if screenshots_dir is not None:
        cmd.extend(["--screenshots-dir", str(screenshots_dir)])

    proc = subprocess.run(cmd, cwd=REPO_ROOT, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(
            f"Browser check failed (phase={phase}, exit={proc.returncode}):\n"
            f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
    return json.loads(proc.stdout)


def verify_showcase_export_files(showcase_dir: Path, expected_records: int) -> dict[str, Any]:
    index_path = showcase_dir / "index.html"
    data_path = showcase_dir / "data" / "collection.json"
    shelf_path = showcase_dir / "data" / "shelf.json"
    releases_dir = showcase_dir / "data" / "releases"
    if not index_path.is_file():
        raise AssertionError(f"Missing exported {index_path}")
    if not data_path.is_file():
        raise AssertionError(f"Missing exported {data_path}")
    if not shelf_path.is_file():
        raise AssertionError(f"Missing exported {shelf_path}")

    index_text = index_path.read_text(encoding="utf-8")
    data_text = data_path.read_text(encoding="utf-8")
    shelf_text = shelf_path.read_text(encoding="utf-8")
    if "/api/" in index_text:
        raise AssertionError("Exported showcase index.html must not contain '/api/'")
    if "/api/" in data_text:
        raise AssertionError("Exported showcase data/collection.json must not contain '/api/'")
    if "/api/" in shelf_text:
        raise AssertionError("Exported showcase data/shelf.json must not contain '/api/'")

    payload = json.loads(data_text)
    if payload.get("total_records") != expected_records:
        raise AssertionError(
            f"Expected {expected_records} showcase records, got {payload.get('total_records')}"
        )

    shelf_payload = json.loads(shelf_text)
    if shelf_payload.get("total_records") != expected_records:
        raise AssertionError(
            f"Expected {expected_records} shelf records, got {shelf_payload.get('total_records')}"
        )
    for item in shelf_payload.get("items") or []:
        if "tracklist" in item or "videos" in item:
            raise AssertionError("Exported shelf.json items must omit tracklist and videos")
        rid = item["release_id"]
        detail_path = releases_dir / f"{rid}.json"
        if not detail_path.is_file():
            raise AssertionError(f"Missing exported release detail {detail_path}")
        detail_text = detail_path.read_text(encoding="utf-8")
        if "/api/" in detail_text:
            raise AssertionError(f"Exported {detail_path.name} must not contain '/api/'")

    assets_dir = showcase_dir / "assets"
    js_files = sorted(assets_dir.glob("*.js")) if assets_dir.is_dir() else []
    if not js_files:
        raise AssertionError(f"No exported JS assets found in {assets_dir}")
    for js_file in js_files:
        if "/api/" in js_file.read_text(encoding="utf-8"):
            raise AssertionError(f"Exported JS asset {js_file.name} must not contain '/api/'")

    return {
        "index_html": True,
        "collection_json_records": payload["total_records"],
        "shelf_json_bytes": len(shelf_text.encode("utf-8")),
        "collection_json_bytes": len(data_text.encode("utf-8")),
        "release_detail_files": len(shelf_payload.get("items") or []),
        "js_assets_checked": len(js_files),
        "api_hits": 0,
    }


def stop_process(proc: subprocess.Popen[Any] | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def run_local_mode(
    *,
    collection: list[dict[str, Any]],
    mock_port: int,
    screenshots_dir: Path | None,
) -> dict[str, Any]:
    static_dir = REPO_ROOT / "frontend" / "dist"
    showcase_dist_dir = REPO_ROOT / "frontend" / "dist-showcase"
    if not (static_dir / "index.html").is_file():
        raise RuntimeError(
            f"Missing {static_dir / 'index.html'}; run npm --prefix frontend run build first"
        )
    if not (showcase_dist_dir / "index.html").is_file():
        raise RuntimeError(
            f"Missing {showcase_dist_dir / 'index.html'}; "
            "run npm --prefix frontend run build:showcase first"
        )

    expected_titles = [item["basic_information"]["title"] for item in collection]
    expected_records = len(collection)
    tmp_dir = Path(tempfile.mkdtemp(prefix="vinyl-day0-local-"))
    data_dir = tmp_dir / "data"
    showcase_dir = tmp_dir / "showcase-site"
    data_dir.mkdir(parents=True, exist_ok=True)
    showcase_dir.mkdir(parents=True, exist_ok=True)

    uvicorn_proc: subprocess.Popen[Any] | None = None
    showcase_server: ThreadingHTTPServer | None = None

    try:
        # Phase 1: unconfigured Day-0 (0 records, DISCOGS_TOKEN="")
        port1 = get_free_port()
        env1 = os.environ.copy()
        env1.update(
            {
                "DATA_DIR": str(data_dir),
                "DB_PATH": str(data_dir / "vinyl.db"),
                "STATIC_DIR": str(static_dir),
                "SHOWCASE_DIST_DIR": str(showcase_dist_dir),
                "SHOWCASE_EXPORT_DIR": str(showcase_dir),
                "DISCOGS_TOKEN": "",
                "DISCOGS_USERNAME": "",
                "DISCOGS_API_BASE": f"http://127.0.0.1:{mock_port}",
                "MUSICBRAINZ_API_BASE": "",
                "ENABLE_SCHEDULER": "false",
            }
        )
        uvicorn_proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--app-dir",
                str(REPO_ROOT / "backend"),
                "--host",
                "127.0.0.1",
                "--port",
                str(port1),
            ],
            env=env1,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        dash_url_1 = f"http://127.0.0.1:{port1}"
        health1 = wait_for_health(dash_url_1, expect_configured=False)
        assert health1["total_records"] == 0, health1
        phase1_report = run_browser_check(
            phase="unconfigured",
            dashboard_url=dash_url_1,
            expected_records=expected_records,
            screenshots_dir=screenshots_dir,
        )
        stop_process(uvicorn_proc)
        uvicorn_proc = None

        # Phase 2: configured Day-0 with username auto-discovery + static showcase server
        handler = functools.partial(QuietStaticHandler, directory=str(showcase_dir))
        showcase_server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        showcase_port = showcase_server.server_address[1]
        threading.Thread(target=showcase_server.serve_forever, daemon=True).start()

        port2 = get_free_port()
        env2 = env1.copy()
        env2.update(
            {
                "DISCOGS_TOKEN": "mock-token",
                "DISCOGS_USERNAME": "",
                "DISCOGS_API_BASE": f"http://127.0.0.1:{mock_port}",
            }
        )
        uvicorn_proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--app-dir",
                str(REPO_ROOT / "backend"),
                "--host",
                "127.0.0.1",
                "--port",
                str(port2),
            ],
            env=env2,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        dash_url_2 = f"http://127.0.0.1:{port2}"
        showcase_url = f"http://127.0.0.1:{showcase_port}"
        health2 = wait_for_health(dash_url_2, expect_configured=True)
        assert health2["total_records"] == 0, health2

        phase2_report = run_browser_check(
            phase="configured",
            dashboard_url=dash_url_2,
            showcase_url=showcase_url,
            expected_records=expected_records,
            expected_titles=expected_titles,
            screenshots_dir=screenshots_dir,
        )

        final_health = http_json(f"{dash_url_2}/api/health")
        assert final_health["total_records"] == expected_records, final_health
        assert final_health["discogs_username"] == EXPECTED_USERNAME, final_health
        showcase_status = http_json(f"{dash_url_2}/api/showcase/status")
        assert showcase_status["enabled"] is True, showcase_status
        assert showcase_status["record_count"] == expected_records, showcase_status
        assert showcase_status["bundle_synced"] is True, showcase_status
        export_audit = verify_showcase_export_files(showcase_dir, expected_records)

        return {
            "ok": True,
            "mode": "local",
            "phase1": phase1_report,
            "phase2": phase2_report,
            "finalHealth": final_health,
            "showcaseStatus": showcase_status,
            "exportAudit": export_audit,
        }
    finally:
        stop_process(uvicorn_proc)
        if showcase_server is not None:
            showcase_server.shutdown()
            showcase_server.server_close()
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _compose_cmd(override_path: Path, *args: str) -> list[str]:
    return [
        "docker",
        "compose",
        "-f",
        str(REPO_ROOT / "docker-compose.yml"),
        "-f",
        str(override_path),
        *args,
    ]


def _run_compose(
    override_path: Path,
    env: dict[str, str],
    *args: str,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        _compose_cmd(override_path, *args),
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        check=check,
    )


def run_compose_mode(
    *,
    collection: list[dict[str, Any]],
    mock_port: int,
    screenshots_dir: Path | None,
) -> dict[str, Any]:
    image_tag = os.environ.get("IMAGE_TAG", "vinyl-management:ci")
    expected_titles = [item["basic_information"]["title"] for item in collection]
    expected_records = len(collection)
    project_name = f"vinyl-day0-e2e-{os.getpid()}"
    port = get_free_port()
    showcase_port = get_free_port()
    while showcase_port == port:
        showcase_port = get_free_port()

    tmp_dir = Path(tempfile.mkdtemp(prefix="vinyl-day0-compose-"))
    data_host_dir = tmp_dir / "data"
    showcase_dir = data_host_dir / "showcase-site"
    showcase_dir.mkdir(parents=True, exist_ok=True)
    override_path = tmp_dir / "override.yml"
    override_path.write_text(
        "\n".join(
            [
                "services:",
                "  vinyl-management:",
                "    environment:",
                f"      - DISCOGS_API_BASE=http://host.docker.internal:{mock_port}",
                "      - MUSICBRAINZ_API_BASE=",
                "      - ENABLE_SCHEDULER=false",
                "    extra_hosts:",
                '      - "host.docker.internal:host-gateway"',
                "",
            ]
        ),
        encoding="utf-8",
    )

    base_env = os.environ.copy()
    base_env.update(
        {
            "COMPOSE_PROJECT_NAME": project_name,
            "CONTAINER_NAME": f"{project_name}-app",
            "SHOWCASE_CONTAINER_NAME": f"{project_name}-showcase",
            "IMAGE_TAG": image_tag,
            "DATA_HOST_DIR": str(data_host_dir),
            "PORT": str(port),
            "SHOWCASE_PORT": str(showcase_port),
            "SHOWCASE_EXPORT_DIR": "/data/showcase-site",
            "ENABLE_SCHEDULER": "false",
            "DISCOGS_USERNAME": "",
        }
    )

    repo_discogs_env = REPO_ROOT / "discogs.env"
    tmp_discogs_env = tmp_dir / "discogs.env"
    had_repo_discogs_env = repo_discogs_env.exists()

    try:
        # Phase 1: default Compose stack without showcase profile and empty DISCOGS_TOKEN
        env1 = base_env.copy()
        env1["DISCOGS_TOKEN"] = ""
        res1 = _run_compose(override_path, env1, "up", "-d", check=False)
        if res1.returncode != 0:
            raise RuntimeError(f"Compose Phase 1 up failed:\n{res1.stdout}\n{res1.stderr}")

        if not had_repo_discogs_env and repo_discogs_env.exists():
            raise AssertionError(f"Unexpected {repo_discogs_env} created by docker compose!")
        if tmp_discogs_env.exists():
            raise AssertionError(f"Unexpected {tmp_discogs_env} created by docker compose!")

        dash_url = f"http://127.0.0.1:{port}"
        health1 = wait_for_health(dash_url, expect_configured=False, timeout_s=45.0)
        assert health1["total_records"] == 0, health1
        wait_for_host_network_settled()
        phase1_report = run_browser_check(
            phase="unconfigured",
            dashboard_url=dash_url,
            expected_records=expected_records,
            screenshots_dir=screenshots_dir,
        )

        # Phase 2: enable token + showcase profile (reuses same DATA_HOST_DIR)
        env2 = base_env.copy()
        env2["DISCOGS_TOKEN"] = "mock-token"
        res2 = _run_compose(
            override_path,
            env2,
            "--profile",
            "showcase",
            "up",
            "-d",
            "--force-recreate",
            check=False,
        )
        if res2.returncode != 0:
            raise RuntimeError(f"Compose Phase 2 up failed:\n{res2.stdout}\n{res2.stderr}")

        showcase_url = f"http://127.0.0.1:{showcase_port}"
        health2 = wait_for_health(dash_url, expect_configured=True, timeout_s=45.0)
        assert health2["total_records"] == 0, health2
        wait_for_http_ready(showcase_url, timeout_s=20.0)
        wait_for_host_network_settled()
        phase2_report = run_browser_check(
            phase="configured",
            dashboard_url=dash_url,
            showcase_url=showcase_url,
            expected_records=expected_records,
            expected_titles=expected_titles,
            screenshots_dir=screenshots_dir,
        )

        final_health = http_json(f"{dash_url}/api/health")
        assert final_health["total_records"] == expected_records, final_health
        assert final_health["discogs_username"] == EXPECTED_USERNAME, final_health
        showcase_status = http_json(f"{dash_url}/api/showcase/status")
        assert showcase_status["enabled"] is True, showcase_status
        assert showcase_status["record_count"] == expected_records, showcase_status
        assert showcase_status["bundle_synced"] is True, showcase_status
        export_audit = verify_showcase_export_files(showcase_dir, expected_records)

        return {
            "ok": True,
            "mode": "compose",
            "imageTag": image_tag,
            "phase1": phase1_report,
            "phase2": phase2_report,
            "finalHealth": final_health,
            "showcaseStatus": showcase_status,
            "exportAudit": export_audit,
        }
    finally:
        _run_compose(
            override_path,
            base_env,
            "--profile",
            "showcase",
            "down",
            "-v",
            "--remove-orphans",
            check=False,
        )
        try:
            shutil.rmtree(tmp_dir)
        except PermissionError:
            subprocess.run(
                [
                    "docker",
                    "run",
                    "--rm",
                    "-v",
                    f"{tmp_dir}:/cleanup",
                    image_tag,
                    "rm",
                    "-rf",
                    "/cleanup/data",
                ],
                check=False,
                capture_output=True,
            )
            shutil.rmtree(tmp_dir, ignore_errors=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run Day-0 Vinyl Archive E2E verification.")
    parser.add_argument(
        "--mode",
        choices=("local", "compose"),
        default="local",
        help="Execution mode: local uvicorn/static server or repo docker-compose.yml",
    )
    parser.add_argument(
        "--screenshots-dir",
        type=Path,
        default=None,
        help="Optional directory to save browser verification PNG screenshots",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    bind_host = "127.0.0.1" if args.mode == "local" else "0.0.0.0"

    covers = {
        "/images/cover.png": make_solid_png((42, 62, 74), (214, 160, 84)),
        "/images/cover-ost.png": make_solid_png((24, 96, 114), (112, 212, 224)),
        "/images/cover-numbered.png": make_solid_png((118, 76, 30), (232, 186, 102)),
        "/images/cover-single.png": make_solid_png((122, 32, 44), (234, 118, 126)),
    }

    # Bind port 0 first, then build cover URLs pointing at 127.0.0.1 so host Chrome
    # can load mock PNG covers identically in both local and compose modes.
    dummy_collection: list[dict[str, Any]] = []
    dummy_details: dict[int, dict[str, Any]] = {}
    server = ThreadingHTTPServer(
        (bind_host, 0),
        make_discogs_handler(dummy_collection, dummy_details, covers),
    )
    mock_port = int(server.server_address[1])
    cover_base_url = f"http://127.0.0.1:{mock_port}"
    collection, details = build_mock_fixtures(cover_base_url)
    server.RequestHandlerClass = make_discogs_handler(collection, details, covers)

    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        if args.mode == "local":
            report = run_local_mode(
                collection=collection,
                mock_port=mock_port,
                screenshots_dir=args.screenshots_dir,
            )
        else:
            report = run_compose_mode(
                collection=collection,
                mock_port=mock_port,
                screenshots_dir=args.screenshots_dir,
            )
        print(json.dumps(report, indent=2))
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
