"""Generate the signposted hikes offered to two people who meet.

Combines the official Wanderland and winter trail routes with swissALTI3D terrain,
public transport stops, MeteoSwiss forecast points
and OpenStreetMap dog restrictions. Run it when ASTRA publishes
a new edition,
with an empty cache directory:

    uv run python scripts/generate_hikes.py --cache-dir /path/outside/the/repository
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import json
import math
import sqlite3
import sys
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import STRtree, wkb
from shapely.geometry import LineString, MultiLineString, Polygon
from shapely.ops import linemerge, polygonize, unary_union

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "worker"))

from benchly.context.sources import download_file  # noqa: E402
from benchly.panorama.terrain_download import TerrainAsset, _download_asset, _fetch_page, newest_assets  # noqa: E402
from benchly.settings import PROVIDERS  # noqa: E402
from generate_dialect_geography import gpkg_wkb  # noqa: E402

OUTPUT = ROOT / "src/features/hikes/hikes.generated.json"
GEODATA = "https://data.geo.admin.ch"
WANDERLAND_URL = f"{GEODATA}/ch.astra.wanderland/wanderland/wanderland_2056.gpkg"
WINTER_URL = f"{GEODATA}/ch.astra.winterwanderwege/winterwanderwege/winterwanderwege_2056.gpkg"
FORECAST_POINTS_URL = f"{GEODATA}/ch.meteoschweiz.ogd-local-forecasting/ogd-local-forecasting_meta_point.csv"

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
# Dog bans and ground that is hard on paws. The national park bans dogs without carrying the tag.
DOG_OBSTACLES_QUERY = """
[out:json][timeout:170];
area["ISO3166-1"~"^(CH|LI)$"][admin_level=2]->.c;
(
  way(area.c)[highway][dog=no];
  way(area.c)[highway~"^(path|footway|track|steps|via_ferrata)$"][surface~"^(rock|bare_rock|scree|metal_grid|grating)$"];
  way(area.c)[highway][ladder=yes];
  way(area.c)[highway=via_ferrata];
  way(area.c)[highway~"^(path|footway)$"][sac_scale~"demanding|alpine|difficult"];
  way(area.c)[!highway][dog=no][~"^(leisure|boundary|landuse|natural|tourism)$"~"."];
  relation(area.c)[dog=no][~"^(leisure|boundary|landuse|natural|tourism)$"~"."];
  relation(area.c)[boundary~"^(national_park|protected_area)$"][name="Schweizerischer Nationalpark"];
);
out geom;
"""

MINIMUM_MINUTES, MAXIMUM_MINUTES = 45, 240
MAXIMUM_STOP_DISTANCE = 600
# Paths within this reach count as the same path; short overlaps are only crossings.
PATH_REACH_METERS, CROSSING_METERS = 8, 25
# Faster than this, the published time leaves out part of the line, such as a boat trip.
MAXIMUM_SPEED_KMH = 6.5
SAMPLE_METERS = 10
SLOPE_WINDOW_METERS = 100
# A fall of 16 m within 20 m beside the path is steeper than about 39 degrees.
DROP_REACH_METERS, DROP_HEIGHT_METERS = 20, 16


@dataclass
class Route:
    id: str
    name: str | None
    line: LineString
    minutes: int
    ascent: int
    descent: int
    start_name: str
    easy: bool
    winter: bool
    url: str


@dataclass(frozen=True)
class Stop:
    id: str
    name: str
    easting: float
    northing: float
    longitude: float
    latitude: float


def download(url: str, target: Path) -> Path:
    if not target.exists():
        download_file(url, target)
    return target


def geometry(blob: bytes) -> LineString | None:
    """Routes with real gaps are not usable as one walk."""
    shape = wkb.loads(gpkg_wkb(blob))
    merged = linemerge(shape) if isinstance(shape, MultiLineString) else shape
    return merged if isinstance(merged, LineString) else None


def summer_routes(path: Path) -> list[Route]:
    rows = sqlite3.connect(path).execute("""
        SELECT e.geom, e.NrR, e.NrEtappe, r.NameR, e.NameS, e.NameZ, e.ZeitStZiE * 60, e.HoeheAufE, e.HoeheAbE,
               e.TechnikE, r.Typ_TR, (SELECT count(*) FROM Etappe s WHERE s.NrR = e.NrR)
        FROM Etappe e JOIN (SELECT NrR, min(NameR) NameR, min(Typ_TR) Typ_TR FROM Route GROUP BY NrR) r ON r.NrR = e.NrR
        WHERE e.ZeitStZiE * 60 BETWEEN ? AND ? ORDER BY e.NrR, e.NrEtappe
    """, (MINIMUM_MINUTES, MAXIMUM_MINUTES))
    routes = []
    for blob, number, stage, route_name, start, end, minutes, ascent, descent, technique, kind, stages in rows:
        line = geometry(blob)
        if line is None or technique == "difficult":
            continue
        routes.append(Route(
            id=f"wanderland-{number}-{stage}", name=route_name if stages == 1 else f"{start} – {end}", line=line,
            minutes=round(minutes), ascent=ascent or 0, descent=descent or 0, start_name=start or "",
            # The difficulty of barrier-free routes rates wheelchairs, not mountain paths.
            easy=technique == "easy" or kind == "handicap", winter=False,
            url=f"https://schweizmobil.ch/de/wanderland/route-{int(number)}",
        ))
    return routes


def winter_routes(path: Path) -> list[Route]:
    rows = sqlite3.connect(path).execute("""
        SELECT fid, geom, NameR, AOrt, ZeitStZiR, HoeheAufR, HoeheAbR, ChmURL_de FROM Winterwanderwege
        WHERE ZeitStZiR BETWEEN ? AND ? ORDER BY fid
    """, (MINIMUM_MINUTES, MAXIMUM_MINUTES))
    routes = []
    for identifier, blob, name, start, minutes, ascent, descent, url in rows:
        line = geometry(blob)
        if line is None:
            continue
        routes.append(Route(id=f"winter-{identifier}", name=name, line=line, minutes=round(minutes), ascent=ascent or 0,
                            descent=descent or 0, start_name=start or "", easy=True, winter=True, url=url or ""))
    return routes


class Terrain:
    def __init__(self, tiles: dict[tuple[int, int], Path]):
        self._tiles = tiles
        self._cache: dict[tuple[int, int], tuple[np.ndarray, rasterio.Affine, float | None]] = {}

    def heights(self, points: np.ndarray) -> np.ndarray:
        result = np.full(len(points), np.nan)
        cells = np.floor(points / 1000).astype(int)
        for cell in {tuple(cell) for cell in cells.tolist()}:
            tile = self._tiles.get(cell)
            if tile is None:
                continue
            if cell not in self._cache:
                with rasterio.open(tile) as source:
                    self._cache[cell] = source.read(1), ~source.transform, source.nodata
            values, inverse, nodata = self._cache[cell]
            selected = np.flatnonzero((cells == cell).all(axis=1))
            columns, rows = inverse * (points[selected, 0], points[selected, 1])
            sampled = values[np.clip(rows.astype(int), 0, values.shape[0] - 1),
                             np.clip(columns.astype(int), 0, values.shape[1] - 1)].astype(float)
            sampled[(sampled == nodata) | (sampled < 100)] = np.nan
            result[selected] = sampled
        return result


def sample_line(line: LineString) -> np.ndarray:
    distances = np.arange(0, line.length, SAMPLE_METERS)
    return np.array([line.interpolate(distance).coords[0][:2] for distance in distances])


def side_points(points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    direction = np.gradient(points, axis=0)
    direction /= np.maximum(np.hypot(direction[:, 0], direction[:, 1]), 1e-9)[:, None]
    normal = np.column_stack((-direction[:, 1], direction[:, 0])) * DROP_REACH_METERS
    return points + normal, points - normal


def required_cells(routes: list[Route]) -> set[tuple[int, int]]:
    cells: set[tuple[int, int]] = set()
    for route in routes:
        points = sample_line(route.line)
        for group in (points, *side_points(points)):
            cells.update(map(tuple, np.unique(np.floor(group / 1000).astype(int), axis=0).tolist()))
    return cells


def download_tile(cell: tuple[int, int], cache: Path) -> tuple[tuple[int, int], Path] | None:
    """Look up single cells: the routes need far fewer tiles than the national collection holds."""
    cached = next((cache / "terrain").glob(f"*_{cell[0]}-{cell[1]}_2_2056_5728.tif"), None)
    if cached:
        return cell, cached
    longitude, latitude = Transformer.from_crs(2056, 4326, always_xy=True).transform(cell[0] * 1000 + 500, cell[1] * 1000 + 500)
    endpoint = str(PROVIDERS.swisstopoRasterItemsTemplate).format(collection=PROVIDERS.swissAltiCollection)
    bounds = f"{longitude:.5f},{latitude:.5f},{longitude + .0001:.5f},{latitude + .0001:.5f}"
    selected: dict[tuple[int, int], TerrainAsset] = {}
    newest_assets(_fetch_page(f"{endpoint}?{urllib.parse.urlencode({'limit': 100, 'bbox': bounds})}", cache / "stac"), {cell}, selected)
    return (cell, _download_asset(selected[cell], cache / "terrain")[1]) if cell in selected else None


def terrain_facts(line: LineString, terrain: Terrain) -> dict[str, object] | None:
    points = sample_line(line)
    heights = terrain.heights(points)
    # Missing terrain must never look like a flat or safe path.
    if len(points) <= SLOPE_WINDOW_METERS // SAMPLE_METERS or np.isnan(heights).any():
        return None
    window = SLOPE_WINDOW_METERS // SAMPLE_METERS
    slopes = np.abs(heights[window:] - heights[:-window]) / SLOPE_WINDOW_METERS * 100
    left, right = (terrain.heights(side) for side in side_points(points))
    if np.isnan(left).any() or np.isnan(right).any():
        return None
    drops = heights - np.minimum(left, right) >= DROP_HEIGHT_METERS
    return {
        "maxSlope": math.ceil(slopes.max()),
        "dropMeters": int(drops.sum()) * SAMPLE_METERS,
        "maxElevation": round(heights.max()),
        "meanElevation": float(heights.mean()),
        "climb": float(heights[-1] - heights[0]),
    }


def load_stops(path: Path) -> list[Stop]:
    transformer = Transformer.from_crs(4326, 2056, always_xy=True)
    rows = sqlite3.connect(f"file:{path}?mode=ro", uri=True).execute("""
        SELECT public_id, name, lat, lon FROM stops WHERE lat BETWEEN 45.7 AND 47.9 AND lon BETWEEN 5.9 AND 10.6
        ORDER BY public_id, parent = '' DESC, platform = '' DESC, id
    """)
    stops: dict[str, Stop] = {}
    for public_id, name, latitude, longitude in rows:
        identifier = public_id.lstrip("0")
        if identifier.isdigit() and identifier not in stops:
            easting, northing = transformer.transform(longitude, latitude)
            stops[identifier] = Stop(identifier, name, easting, northing, longitude, latitude)
    return list(stops.values())


def nearest_stop(point: tuple[float, ...], stops: list[Stop], tree: cKDTree) -> Stop | None:
    distance, index = tree.query(point, distance_upper_bound=MAXIMUM_STOP_DISTANCE)
    return stops[int(index)] if math.isfinite(distance) else None


def runs_backwards(route: Route, climb: float, start: Stop, end: Stop) -> bool:
    """The drawn direction is arbitrary, so compare it with the published start and climb."""
    place = route.start_name.split(",")[0].split("(")[0].strip().lower()
    if place:
        starts_there, ends_there = place in start.name.lower(), place in end.name.lower()
        if starts_there != ends_there:
            return ends_there
    published = route.ascent - route.descent
    return abs(published) >= 50 and (published > 0) != (climb > 0)


def load_forecast_points(path: Path) -> list[tuple[str, float, float, float]]:
    with path.open(encoding="latin1") as handle:
        return [
            (f"{row['point_id']};{row['point_type_id']}", float(row["point_coordinates_lv95_east"]),
             float(row["point_coordinates_lv95_north"]), float(row["point_height_masl"]))
            for row in csv.DictReader(handle, delimiter=";")
            if row["point_coordinates_lv95_east"] and row["point_height_masl"]
        ]


def forecast_point(line: LineString, elevation: float, points: list[tuple[str, float, float, float]]) -> str:
    """Nearby and at a similar height: 100 m of height count like one kilometre."""
    middle = line.interpolate(.5, normalized=True)
    return min(points, key=lambda p: math.hypot(p[1] - middle.x, p[2] - middle.y) / 1000 + abs(p[3] - elevation) / 100)[0]


class DogObstacles:
    """OpenStreetMap paths and areas that rule out a walk with a dog. Missing tags stay unknown."""

    def __init__(self, path: Path):
        to_lv95 = Transformer.from_crs(4326, 2056, always_xy=True)

        def line(points: list[dict[str, float]]) -> LineString:
            return LineString([to_lv95.transform(point["lon"], point["lat"]) for point in points])

        paths, areas = [], []
        response = json.loads(path.read_text())
        # Overpass reports an aborted query as a remark beside the elements it had found.
        if "remark" in response:
            raise RuntimeError(f"incomplete OpenStreetMap response for dogs: {response['remark']}")
        for element in response["elements"]:
            if element["type"] == "relation":
                rings = [line(member["geometry"]) for member in element["members"] if member["type"] == "way" and member["role"] in {"outer", ""}]
                areas.extend(polygonize(unary_union(rings)))
            elif "highway" in element["tags"]:
                paths.append(line(element["geometry"]))
            elif len(element["geometry"]) >= 4 and element["geometry"][0] == element["geometry"][-1]:
                areas.append(Polygon(line(element["geometry"])))
        if not paths or not areas:
            raise RuntimeError("incomplete OpenStreetMap response for dogs")
        self._paths, self._areas = STRtree(paths), STRtree(areas)

    def affect(self, route: LineString) -> bool:
        reach = route.buffer(PATH_REACH_METERS)
        return (
            any(self._paths.geometries[index].intersection(reach).length >= CROSSING_METERS for index in self._paths.query(reach, "intersects"))
            or any(self._areas.geometries[index].buffer(0).intersection(route).length >= CROSSING_METERS for index in self._areas.query(route, "intersects"))
        )


def download_dog_obstacles(target: Path) -> Path:
    if not target.exists():
        body = urllib.parse.urlencode({"data": DOG_OBSTACLES_QUERY}).encode()
        request = urllib.request.Request(OVERPASS_URL, body, {"User-Agent": "Benchly (hiking routes)"})
        with urllib.request.urlopen(request, timeout=240) as response:
            target.write_bytes(response.read())
    return target


def stop_output(stop: Stop) -> dict[str, object]:
    return {"stationId": stop.id, "label": stop.name, "latitude": round(stop.latitude, 5), "longitude": round(stop.longitude, 5)}


def build(route: Route, terrain: Terrain, stops: list[Stop], tree: cKDTree, points, dogs: DogObstacles, to_wgs84: Transformer) -> dict[str, object] | None:
    first, last = (nearest_stop(route.line.coords[index][:2], stops, tree) for index in (0, -1))
    facts = terrain_facts(route.line, terrain)
    speed = route.line.length / 1000 / (route.minutes / 60)
    if first is None or last is None or facts is None or speed > MAXIMUM_SPEED_KMH:
        return None
    line = route.line
    if runs_backwards(route, facts["climb"], first, last):
        line, first, last = LineString(list(line.coords)[::-1]), last, first
    coordinates = (to_wgs84.transform(x, y) for x, y, *_ in line.simplify(8).coords)
    return {
        "id": route.id,
        "name": route.name or (first.name if first == last else f"{first.name} – {last.name}"),
        "winter": route.winter,
        "easy": route.easy,
        # Marked mountain paths lead over rocks and high steps.
        "dogs": route.easy and not dogs.affect(line),
        "distance": round(line.length),
        "minutes": route.minutes,
        "ascent": route.ascent,
        "maxSlope": facts["maxSlope"],
        "dropMeters": facts["dropMeters"],
        "maxElevation": facts["maxElevation"],
        "start": stop_output(first),
        "end": stop_output(last),
        "forecastPoint": forecast_point(line, facts["meanElevation"], points),
        "url": route.url,
        # One string keeps type checking of this large file cheap.
        "line": " ".join(f"{longitude:.5f},{latitude:.5f}" for longitude, latitude in coordinates),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--transit-database", type=Path, default=ROOT / "data/transit.sqlite")
    args = parser.parse_args()
    cache: Path = args.cache_dir
    cache.mkdir(parents=True, exist_ok=True)

    stops = load_stops(args.transit_database)
    tree = cKDTree([(stop.easting, stop.northing) for stop in stops])
    published = summer_routes(download(WANDERLAND_URL, cache / "wanderland.gpkg")) + winter_routes(download(WINTER_URL, cache / "winter.gpkg"))
    routes = [route for route in published if all(nearest_stop(route.line.coords[index][:2], stops, tree) for index in (0, -1))]
    cells = required_cells(routes)
    print(f"{len(published)} routes, {len(routes)} with stops at both ends, {len(cells)} terrain tiles", flush=True)

    (cache / "terrain").mkdir(exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(16) as pool:
        tiles = dict(filter(None, pool.map(lambda cell: download_tile(cell, cache), sorted(cells))))

    points = load_forecast_points(download(FORECAST_POINTS_URL, cache / "forecast-points.csv"))
    dogs = DogObstacles(download_dog_obstacles(cache / "dog-obstacles.json"))
    to_wgs84 = Transformer.from_crs(2056, 4326, always_xy=True)
    terrain = Terrain(tiles)
    hikes = [hike for route in routes if (hike := build(route, terrain, stops, tree, points, dogs, to_wgs84))]
    if len(hikes) < 300:
        raise RuntimeError(f"expected at least 300 hikes, generated {len(hikes)}")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text("[\n" + ",\n".join(json.dumps(hike, ensure_ascii=False, separators=(",", ":")) for hike in hikes) + "\n]\n")
    print(f"wrote {len(hikes)} hikes to {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
