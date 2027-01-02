"""Fetch reusable nearby Wikimedia Commons media for benches."""

from __future__ import annotations

import sqlite3
import sys
import time
import urllib.parse
from typing import Optional

from pydantic import ValidationError

from benchly.benches.media_contracts import CommonsPage, CommonsResponse
from benchly.benches.repository import add_media, remove_nearby_media
from benchly.catalog import load_catalog
from benchly.geo import distance_meters
from benchly.imagery.client import _request_json
from benchly.imagery.providers import ProviderDelay
from benchly.runtime import now_iso

COMMONS_API_URL = str(load_catalog().providers.commonsApiUrl)

MAX_CONSECUTIVE_FAILURES = 5


def commons_metadata(connection: sqlite3.Connection, limit: int, requests_per_second: float = 1.0) -> dict[str, int]:
    """Refresh the next benches after the last run, so that every bench gets its turn."""
    previous = connection.execute("""
        SELECT json_extract(stats,'$.last_bench') FROM pipeline_runs
        WHERE kind='refresh-commons' AND json_extract(stats,'$.last_bench') IS NOT NULL ORDER BY id DESC LIMIT 1
    """).fetchone()
    last_bench = int(previous[0]) if previous else 0
    benches = connection.execute("""
        SELECT b.row_id,b.latitude,b.longitude FROM benches b
        WHERE b.active=1 AND NOT EXISTS(
          SELECT 1 FROM media m WHERE m.bench_row_id=b.row_id AND m.provider='Wikimedia Commons'
            AND m.relation='nearby' AND datetime(m.fetched_at) >= datetime('now','-30 days')
        )
        ORDER BY b.row_id<=?,b.row_id LIMIT ?
    """, (last_bench, limit)).fetchall()
    stats = {"benches": 0, "media": 0, "failed": 0, "last_bench": last_bench}
    consecutive_failures = 0
    for bench in benches:
        started = time.monotonic()
        try:
            # The answer comes first: a failed request must neither delete photos nor keep the database locked.
            rows = nearby_photos(bench)
        except ProviderDelay as error:
            print(f"Commons asks for a pause, continuing in the next run: {error}", file=sys.stderr)
            break
        except Exception as error:
            stats["failed"] += 1
            consecutive_failures += 1
            if consecutive_failures >= MAX_CONSECUTIVE_FAILURES:
                print(f"Commons failed {consecutive_failures} times in a row: {error}", file=sys.stderr)
                break
            continue
        consecutive_failures = 0
        remove_nearby_media(connection, bench["row_id"], "Wikimedia Commons")
        add_media(connection, rows)
        connection.commit()
        stats["benches"] += 1
        stats["media"] += len(rows)
        stats["last_bench"] = bench["row_id"]
        time.sleep(max(0, 1 / requests_per_second - (time.monotonic() - started)))
    if benches and not stats["benches"]:
        raise RuntimeError("Commons answered no request")
    return stats


def nearby_photos(bench: sqlite3.Row) -> list[dict[str, object]]:
    parameters = {
        "action": "query", "format": "json", "generator": "geosearch", "ggsprimary": "all",
        "ggsnamespace": "6", "ggsradius": "300", "ggslimit": "6",
        "ggscoord": f"{bench['latitude']}|{bench['longitude']}", "prop": "coordinates|imageinfo",
        "iiprop": "url|extmetadata", "iiurlwidth": "640",
    }
    answer = _request_json(f"{COMMONS_API_URL}?{urllib.parse.urlencode(parameters)}", retry_throttled=True)
    rows: list[dict[str, object]] = []
    for raw_page in CommonsResponse.model_validate(answer).query.pages.values():
        try:
            page = CommonsPage.model_validate(raw_page)
        except ValidationError:
            continue
        info = page.imageinfo[0] if page.imageinfo else None
        if info is None or (info.thumburl is None and info.url is None):
            continue
        metadata = info.extmetadata
        coordinates = page.coordinates[0] if page.coordinates else None
        latitude = coordinates.lat if coordinates else None
        longitude = coordinates.lon if coordinates else None
        rows.append({
            "bench_row_id": bench["row_id"],
            "relation": "nearby",
            "provider": "Wikimedia Commons",
            "external_id": str(page.pageid),
            "source_url": str(info.descriptionurl or "https://commons.wikimedia.org"),
            "thumbnail_url": str(info.thumburl or info.url),
            "author": strip_html(metadata.get("Artist").value if metadata.get("Artist") else None),
            "license": metadata.get("LicenseShortName").value if metadata.get("LicenseShortName") else None,
            "latitude": latitude,
            "longitude": longitude,
            "distance_meters": distance_meters(bench["latitude"], bench["longitude"], latitude, longitude)
            if latitude is not None and longitude is not None else None,
            "title": page.title.removeprefix("File:"),
            "fetched_at": now_iso(),
        })
    return rows


def strip_html(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    output, inside = [], False
    for character in value:
        if character == "<": inside = True
        elif character == ">": inside = False
        elif not inside: output.append(character)
    return "".join(output).strip()[:200]
