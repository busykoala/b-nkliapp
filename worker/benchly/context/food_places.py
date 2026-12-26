"""Restaurants, cafés and mountain huts where hikers can take a break."""

from __future__ import annotations

import json
from argparse import Namespace
from datetime import datetime, timezone
from pathlib import Path

import osmium

from benchly.context.repository import replace_food_places
from benchly.db import connect_database
from benchly.runs.repository import begin_run, finish_run, set_source_version

KIND_BY_AMENITY = {"restaurant": "restaurant", "pub": "restaurant", "biergarten": "restaurant", "cafe": "cafe"}


def food_kind(tags) -> str | None:
    if tags.get("access") in {"private", "no"}:
        return None
    return "hut" if tags.get("tourism") == "alpine_hut" else KIND_BY_AMENITY.get(tags.get("amenity"))


def read_food_places(path: Path) -> list[dict[str, object]]:
    rows = []
    elements = osmium.FileProcessor(str(path), osmium.osm.NODE | osmium.osm.WAY).with_locations()
    for element in elements.with_filter(osmium.filter.KeyFilter("amenity", "tourism")):
        kind = food_kind(element.tags)
        nodes = [element] if element.is_node() else element.nodes
        points = [node.location for node in nodes if node.location.valid()]
        if kind is None or not points:
            continue
        rows.append({
            "source_id": f"{'node' if element.is_node() else 'way'}-{element.id}",
            "kind": kind,
            "name": element.tags.get("name"),
            "latitude": sum(point.lat for point in points) / len(points),
            "longitude": sum(point.lon for point in points) / len(points),
            "opening_hours": element.tags.get("opening_hours"),
        })
    return rows


def import_food_places(database, path: Path) -> int:
    rows = read_food_places(path)
    previous = database.execute("SELECT count(*) FROM food_places").fetchone()[0]
    if not rows or len(rows) < previous / 2:
        raise RuntimeError(f"refusing to replace {previous} food places with {len(rows)}")
    replace_food_places(database, rows)
    database.commit()
    return len(rows)


def import_food_places_job(args: Namespace) -> None:
    """Read the national extract that the weekly bench import keeps beside the database."""
    path = Path(args.database).resolve()
    source = Path(args.pbf).resolve() if args.pbf else path.parent / "sources" / "osm" / "switzerland-latest.osm.pbf"
    if not source.exists():
        raise FileNotFoundError(f"{source} is missing; run import-osm first or pass --pbf")
    database = connect_database(path)
    run_id = begin_run(database, "import-food-places")
    try:
        stats = {"food_places": import_food_places(database, source)}
        set_source_version(database, run_id, datetime.fromtimestamp(source.stat().st_mtime, timezone.utc).isoformat(timespec="seconds"))
        finish_run(database, run_id, "completed", stats)
        print(json.dumps(stats, indent=2))
    except Exception as error:
        database.rollback()
        finish_run(database, run_id, "failed", {"error": str(error)})
        raise
    finally:
        database.close()
