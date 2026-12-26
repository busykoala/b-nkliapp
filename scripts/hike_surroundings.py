"""What OpenStreetMap knows about the places a hike leads through."""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import shapely
from shapely import STRtree
from shapely.geometry import LineString, Polygon
from shapely.ops import polygonize, unary_union

from benchly.context.geometry import WGS84_TO_LV95

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
IN_SWITZERLAND = '[out:json][timeout:170];\narea["ISO3166-1"~"^(CH|LI)$"][admin_level=2]->.c;\n'
ROADS_QUERY = IN_SWITZERLAND + 'way(area.c)[highway~"^(motorway|trunk|primary|secondary|tertiary)$"][tunnel!=yes];\nout geom;'
SETTLEMENTS_QUERY = IN_SWITZERLAND + """(
  way(area.c)[landuse~"^(residential|industrial|commercial|retail)$"];
  relation(area.c)[landuse~"^(residential|industrial|commercial|retail)$"];
);
out geom;"""
SCENERY_QUERY = IN_SWITZERLAND + """(
  way(area.c)[natural=water][water~"^(lake|reservoir|pond)$"];
  relation(area.c)[natural=water][water~"^(lake|reservoir|pond)$"];
  node(area.c)[tourism=viewpoint];
  node(area.c)[waterway=waterfall];
);
out geom;"""

# Paths within this reach count as the same path; short overlaps are only crossings.
PATH_REACH_METERS, CROSSING_METERS = 8, 25
# Closer than this, the path is the pavement or runs right beside the road.
ROAD_REACH_METERS = 12
MOTORWAY_REACH_METERS = 300
LAKE_REACH_METERS, SIGHT_REACH_METERS = 150, 150
# Smaller waters are garden and fire ponds.
MINIMUM_SHORE_METERS = 800


def load_overpass(query: str, cached: Path) -> list[dict]:
    if not cached.exists():
        request = urllib.request.Request(OVERPASS_URL, urllib.parse.urlencode({"data": query}).encode(), {"User-Agent": "Benchly (hiking routes)"})
        with urllib.request.urlopen(request, timeout=240) as response:
            partial = cached.with_suffix(".part")
            partial.write_bytes(response.read())
            partial.replace(cached)
    response = json.loads(cached.read_text())
    # Overpass reports an aborted query as a remark beside the elements it had found.
    if "remark" in response:
        raise RuntimeError(f"incomplete OpenStreetMap response in {cached.name}: {response['remark']}")
    if not response["elements"]:
        raise RuntimeError(f"empty OpenStreetMap response in {cached.name}")
    return response["elements"]


def lv95_line(points: list[dict[str, float]]) -> LineString:
    return LineString([WGS84_TO_LV95.transform(point["lon"], point["lat"]) for point in points])


def member_lines(relation: dict, roles: set[str]) -> list[LineString]:
    return [lv95_line(member["geometry"]) for member in relation["members"]
            if member["type"] == "way" and member["role"] in roles and len(member.get("geometry", [])) > 1]


def areas(element: dict) -> list[Polygon]:
    if element["type"] == "relation":
        return list(polygonize(unary_union(member_lines(element, {"outer", ""}))))
    points = element["geometry"]
    return [Polygon(lv95_line(points))] if len(points) >= 4 and points[0] == points[-1] else []


@dataclass(frozen=True)
class Sights:
    """One entry per sample point of a line."""

    road: np.ndarray
    motorway: np.ndarray
    lake: np.ndarray
    settlement: np.ndarray
    # Pairs of sample index and sight, because a sight is visible from several samples.
    viewpoints: np.ndarray
    waterfalls: np.ndarray


class Surroundings:
    def __init__(self, roads: Iterable[dict], scenery: Iterable[dict], settlements: Iterable[dict]):
        ordinary, motorways = [], []
        for way in roads:
            fast = way["tags"]["highway"] == "motorway" or way["tags"].get("motorroad") == "yes"
            (motorways if fast else ordinary).append(lv95_line(way["geometry"]))
        lakes, viewpoints, waterfalls = [], [], []
        for element in scenery:
            if element["type"] == "node":
                point = shapely.Point(WGS84_TO_LV95.transform(element["lon"], element["lat"]))
                (viewpoints if element["tags"].get("tourism") == "viewpoint" else waterfalls).append(point)
            else:
                lakes.extend(area for area in areas(element) if area.exterior.length >= MINIMUM_SHORE_METERS)
        self._settlements = STRtree([area for element in settlements for area in areas(element)])
        self._roads, self._motorways, self._lakes, self._viewpoints, self._waterfalls = map(
            STRtree, (ordinary, motorways, lakes, viewpoints, waterfalls))

    def along(self, points: np.ndarray) -> Sights:
        samples = shapely.points(points)

        def pairs(tree: STRtree, reach: float) -> np.ndarray:
            return tree.query(samples, predicate="dwithin", distance=reach)

        def close(tree: STRtree, reach: float) -> np.ndarray:
            result = np.zeros(len(points), dtype=bool)
            result[pairs(tree, reach)[0]] = True
            return result

        return Sights(close(self._roads, ROAD_REACH_METERS), close(self._motorways, MOTORWAY_REACH_METERS), close(self._lakes, LAKE_REACH_METERS),
                      close(self._settlements, 0), pairs(self._viewpoints, SIGHT_REACH_METERS), pairs(self._waterfalls, SIGHT_REACH_METERS))


class DogObstacles:
    """Paths and areas that rule out a walk with a dog. Missing tags stay unknown."""

    def __init__(self, elements: Iterable[dict]):
        paths, grounds = [], []
        for element in elements:
            if "highway" in element["tags"]:
                paths.append(lv95_line(element["geometry"]))
            else:
                grounds.extend(areas(element))
        if not paths or not grounds:
            raise RuntimeError("incomplete OpenStreetMap response for dogs")
        self._paths, self._areas = STRtree(paths), STRtree(grounds)

    def affect(self, route: LineString) -> bool:
        reach = route.buffer(PATH_REACH_METERS)
        return (
            any(self._paths.geometries[index].intersection(reach).length >= CROSSING_METERS for index in self._paths.query(reach, "intersects"))
            or any(self._areas.geometries[index].buffer(0).intersection(route).length >= CROSSING_METERS for index in self._areas.query(route, "intersects"))
        )
