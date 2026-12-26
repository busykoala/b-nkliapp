"""Generate the scenic, signposted hikes offered to two people who meet.

Combines the official Wanderland and winter trail routes and named OpenStreetMap
trails with swissALTI3D terrain, public transport stops, MeteoSwiss forecast points
and OpenStreetMap roads, sights and dog restrictions. Long stages are divided at
stops on the way. Run it when ASTRA publishes a new edition, with an empty cache
directory:

    uv run python scripts/generate_hikes.py --cache-dir /path/outside/the/repository
"""

from __future__ import annotations

import argparse
import concurrent.futures
import csv
import functools
import json
import math
import re
import sqlite3
import sys
import urllib.parse
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import rasterio
from pyproj import Transformer
from scipy.spatial import cKDTree
from shapely import STRtree, wkb
from shapely.geometry import LineString, MultiLineString
from shapely.ops import linemerge, substring

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "worker"))

from benchly.context.sources import download_file  # noqa: E402
from benchly.panorama.terrain_download import TerrainAsset, _download_asset, _fetch_page, newest_assets  # noqa: E402
from benchly.settings import PROVIDERS  # noqa: E402
from generate_dialect_geography import gpkg_wkb  # noqa: E402
from hike_surroundings import (  # noqa: E402
    IN_SWITZERLAND, ROADS_QUERY, SCENERY_QUERY, SETTLEMENTS_QUERY, DogObstacles, Sights, Surroundings, load_overpass, member_lines,
)

OUTPUT = ROOT / "src/features/hikes/hikes.generated.json"
GEODATA = "https://data.geo.admin.ch"
WANDERLAND_URL = f"{GEODATA}/ch.astra.wanderland/wanderland/wanderland_2056.gpkg"
WINTER_URL = f"{GEODATA}/ch.astra.winterwanderwege/winterwanderwege/winterwanderwege_2056.gpkg"
FORECAST_POINTS_URL = f"{GEODATA}/ch.meteoschweiz.ogd-local-forecasting/ogd-local-forecasting_meta_point.csv"

# Dog bans and ground that is hard on paws. The national park bans dogs without carrying the tag.
DOG_OBSTACLES_QUERY = IN_SWITZERLAND + """(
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
# National and regional routes are the official ones; winter and snowshoe trails come from the official winter data.
TRAILS_QUERY = IN_SWITZERLAND + """
relation(area.c)[type=route][route~"^(hiking|foot)$"][name][network!~"^(iwn|nwn|rwn)$"]->.trails;
.trails out geom;
way(r.trails)[highway];
out tags;
"""
UNFINISHED_OR_WINTER_TRAIL = re.compile(r"fixme|\?|winter|schnee|snow|schlitt|raquette|neige|hiver|invern|neve|ciaspol|racchett", re.IGNORECASE)
# Links between two signposts, such as "Wilen - Rüti", are not trails of their own.
SIGNPOST_LINK = re.compile(r"\s[-–>]+\s")

MINIMUM_MINUTES, MAXIMUM_MINUTES = 45, 240
MAXIMUM_STOP_DISTANCE = 600
# Even a steep trail of this length is over before the shortest hike.
MINIMUM_TRAIL_METERS = 1000
# Faster than this, the published time leaves out part of the line, such as a boat trip.
MAXIMUM_SPEED_KMH = 6.5
# Median of the signposted times compared with DIN 33466 on the Wanderland stages.
SIGNPOST_PACE = .82
SAMPLE_METERS = 10
SLOPE_WINDOW_METERS = 100
# A fall of 16 m within 20 m beside the path is steeper than about 39 degrees.
DROP_REACH_METERS, DROP_HEIGHT_METERS = 20, 16

# Longest shares and stretches a pleasant hike spends beside a road or near a motorway.
MAXIMUM_ROAD_SHARE, MAXIMUM_ROAD_METERS, MAXIMUM_MOTORWAY_SHARE = .1, 500, .05
# Village lanes are fine and lake promenades are lovely, but a hike is not a walk through town.
MAXIMUM_TOWN_SHARE = 1 / 3
# A shorter stretch near a lake is only a glimpse of it.
MINIMUM_LAKE_SHARE = .15
# People leave a longer route only where the stop is close to the path.
SECTION_STOP_DISTANCE = 300
# The steepest choice in the planner; steeper hikes would never be offered.
MAXIMUM_SLOPE = 35
# Sections most people can walk come before steeper ones.
COMFORTABLE_SLOPE = 20
# Hikes compete for the same path only with hikes of similar length, as in the planner.
DURATION_LIMITS = (120, 180, MAXIMUM_MINUTES)
NEW_GROUND_SHARE, GROUND_CELL_METERS = .6, 100


@dataclass
class Route:
    id: str
    name: str | None
    line: LineString
    # Published times there and back, unknown for OpenStreetMap trails.
    minutes: tuple[int, int] | None
    ascent: int
    descent: int
    start_name: str
    easy: bool
    winter: bool
    url: str
    # The signposted route a stage belongs to.
    signposted_as: str = ""

    @property
    def divisible(self) -> bool:
        """Winter trails and local trails are only offered whole."""
        return self.minutes is not None and not self.winter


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


def moved_by_vehicle(database: sqlite3.Connection) -> STRtree:
    return STRtree([wkb.loads(gpkg_wkb(blob)) for (blob,) in database.execute("SELECT geom FROM Weg WHERE coalesce(VerkehrM, '') <> ''")])


def summer_routes(path: Path) -> list[Route]:
    database = sqlite3.connect(path)
    vehicles = moved_by_vehicle(database)
    rows = database.execute("""
        SELECT e.geom, e.NrR, e.NrEtappe, r.NameR, e.NameS, e.NameZ, e.ZeitStZiE * 60, e.ZeitZiStE * 60, e.HoeheAufE, e.HoeheAbE,
               e.TechnikE, r.Typ_TR, (SELECT count(*) FROM Etappe s WHERE s.NrR = e.NrR)
        FROM Etappe e JOIN (SELECT NrR, min(NameR) NameR, min(Typ_TR) Typ_TR FROM Route GROUP BY NrR) r ON r.NrR = e.NrR
        WHERE e.ZeitStZiE * 60 >= ? ORDER BY e.NrR, e.NrEtappe
    """, (MINIMUM_MINUTES,))
    routes = []
    for blob, number, stage, route_name, start, end, minutes, minutes_back, ascent, descent, technique, kind, stages in rows:
        line = geometry(blob)
        if line is None or technique == "difficult" or len(vehicles.query(line, "dwithin", 1)):
            continue
        routes.append(Route(
            id=f"wanderland-{number}-{stage}", name=route_name if stages == 1 else f"{start} – {end}", line=line,
            minutes=(round(minutes), round(minutes_back)), ascent=ascent or 0, descent=descent or 0, start_name=start or "",
            # The difficulty of barrier-free routes rates wheelchairs, not mountain paths.
            easy=technique == "easy" or kind == "handicap", winter=False,
            url=f"https://schweizmobil.ch/de/wanderland/route-{int(number)}", signposted_as=route_name or "",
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
        routes.append(Route(id=f"winter-{identifier}", name=name, line=line, minutes=(round(minutes), round(minutes)), ascent=ascent or 0,
                            descent=descent or 0, start_name=start or "", easy=True, winter=True, url=url or ""))
    return routes


def path_difficulty(ways: Iterable[dict[str, str]]) -> str:
    """Easy only when every narrow path is known to be a plain hiking path."""
    scales = [way.get("sac_scale") if way["highway"] == "path" else way.get("sac_scale", "hiking") for way in ways]
    if any(scale and scale not in {"strolling", "hiking", "mountain_hiking"} for scale in scales):
        return "difficult"
    return "easy" if scales and all(scale in {"strolling", "hiking"} for scale in scales) else "medium"


def local_trails(elements: list[dict]) -> list[Route]:
    ways = {element["id"]: element["tags"] for element in elements if element["type"] == "way"}
    routes = []
    for relation in elements:
        if relation["type"] != "relation":
            continue
        name = relation["tags"]["name"].strip()
        if UNFINISHED_OR_WINTER_TRAIL.search(name) or SIGNPOST_LINK.search(name):
            continue
        lines = member_lines(relation, {"", "main", "forward", "backward"})
        line = linemerge(lines)
        difficulty = path_difficulty(ways[member["ref"]] for member in relation["members"] if member["type"] == "way" and member["ref"] in ways)
        if not isinstance(line, LineString) or difficulty == "difficult":
            continue
        routes.append(Route(id=f"osm-{relation['id']}", name=name, line=line, minutes=None, ascent=0, descent=0, start_name="",
                            easy=difficulty == "easy", winter=False, url=f"https://hiking.waymarkedtrails.org/#route?id={relation['id']}"))
    return routes


class Terrain:
    def __init__(self, tiles: dict[tuple[int, int], Path]):
        self._tiles = tiles
        # One route touches few tiles; all of them together do not fit in memory.
        self._read = functools.lru_cache(maxsize=256)(self._read_tile)

    def _read_tile(self, cell: tuple[int, int]) -> tuple[np.ndarray, rasterio.Affine, float | None]:
        with rasterio.open(self._tiles[cell]) as source:
            return source.read(1), ~source.transform, source.nodata

    def heights(self, points: np.ndarray) -> np.ndarray:
        result = np.full(len(points), np.nan)
        cells = np.floor(points / 1000).astype(int)
        for cell in {tuple(cell) for cell in cells.tolist()}:
            if cell not in self._tiles:
                continue
            values, inverse, nodata = self._read(cell)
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


def cached_tiles(folder: Path) -> dict[tuple[int, int], Path]:
    names = ((re.search(r"_(\d+)-(\d+)_2_2056_5728\.tif$", path.name), path) for path in folder.iterdir())
    return {(int(match[1]), int(match[2])): path for match, path in names if match}


def download_tile(cell: tuple[int, int], cache: Path) -> tuple[tuple[int, int], Path] | None:
    """Look up single cells: the routes need far fewer tiles than the national collection holds."""
    longitude, latitude = Transformer.from_crs(2056, 4326, always_xy=True).transform(cell[0] * 1000 + 500, cell[1] * 1000 + 500)
    endpoint = str(PROVIDERS.swisstopoRasterItemsTemplate).format(collection=PROVIDERS.swissAltiCollection)
    bounds = f"{longitude:.5f},{latitude:.5f},{longitude + .0001:.5f},{latitude + .0001:.5f}"
    selected: dict[tuple[int, int], TerrainAsset] = {}
    newest_assets(_fetch_page(f"{endpoint}?{urllib.parse.urlencode({'limit': 100, 'bbox': bounds})}", cache / "stac"), {cell}, selected)
    return (cell, _download_asset(selected[cell], cache / "terrain")[1]) if cell in selected else None


@dataclass(frozen=True)
class Profile:
    """A route measured every ten metres."""

    points: np.ndarray
    heights: np.ndarray
    lowest_beside: np.ndarray
    sights: Sights


def measure(line: LineString, terrain: Terrain, surroundings: Surroundings) -> Profile:
    points = sample_line(line)
    left, right = (terrain.heights(side) for side in side_points(points))
    return Profile(points, terrain.heights(points), np.minimum(left, right), surroundings.along(points))


def terrain_facts(profile: Profile, part: slice) -> dict[str, int] | None:
    heights, beside = profile.heights[part], profile.lowest_beside[part]
    window = SLOPE_WINDOW_METERS // SAMPLE_METERS
    # Missing terrain must never look like a flat or safe path.
    if len(heights) <= window or np.isnan(heights).any() or np.isnan(beside).any():
        return None
    slopes = np.abs(heights[window:] - heights[:-window]) / SLOPE_WINDOW_METERS * 100
    return {
        "maxSlope": math.ceil(slopes.max()),
        "dropMeters": int((heights - beside >= DROP_HEIGHT_METERS).sum()) * SAMPLE_METERS,
        "maxElevation": round(heights.max()),
    }


def climbs(heights: np.ndarray) -> tuple[float, float]:
    """Metres up and down, without the ripples between neighbouring samples."""
    steps = np.diff(np.append(heights[:-1:5], heights[-1]))
    return float(steps[steps > 0].sum()), float(-steps[steps < 0].sum())


def standard_minutes(meters: float, up: float, down: float) -> float:
    """Walking time after DIN 33466."""
    across, vertical = meters / 4000 * 60, up / 300 * 60 + down / 500 * 60
    return max(across, vertical) + min(across, vertical) / 2


def longest_run(flags: np.ndarray) -> int:
    edges = np.flatnonzero(np.diff(np.concatenate(([0], flags.astype(int), [0]))))
    return int((edges[1::2] - edges[::2]).max(initial=0))


def is_pleasant(sights: Sights, part: slice) -> bool:
    road = sights.road[part]
    return bool(road.mean() <= MAXIMUM_ROAD_SHARE and longest_run(road) * SAMPLE_METERS < MAXIMUM_ROAD_METERS
                and sights.motorway[part].mean() <= MAXIMUM_MOTORWAY_SHARE
                and (sights.settlement[part] & ~sights.lake[part]).mean() <= MAXIMUM_TOWN_SHARE)


def scenery_facts(sights: Sights, part: slice) -> dict[str, float]:
    def seen(pairs: np.ndarray) -> int:
        return len(np.unique(pairs[1][(pairs[0] >= part.start) & (pairs[0] < part.stop)]))

    share, viewpoints, waterfalls = float(sights.lake[part].mean()), seen(sights.viewpoints), seen(sights.waterfalls)
    lake = min(1, share * 2) if share >= MINIMUM_LAKE_SHARE else 0
    outlook = min(1, (viewpoints + waterfalls) / 3)
    return {
        "lakeShare": round(share * 100) if lake else 0,
        "viewpoints": viewpoints,
        "waterfalls": waterfalls,
        # Either a long shore or several sights make a hike beautiful.
        "scenery": round(1 - (1 - lake) * (1 - outlook), 2),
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


def end_stops(line: LineString, stops: list[Stop], tree: cKDTree) -> tuple[Stop, Stop] | None:
    first, last = (nearest_stop(line.coords[index][:2], stops, tree) for index in (0, -1))
    return (first, last) if first and last else None


def passed_stops(points: np.ndarray, stops: list[Stop], tree: cKDTree) -> list[tuple[int, Stop]]:
    """The closest sample to every stop along the way, in walking order."""
    distances, indices = tree.query(points, distance_upper_bound=SECTION_STOP_DISTANCE)
    changes = np.flatnonzero(np.diff(indices)) + 1
    return [(start + int(np.argmin(distances[start:end])), stops[int(indices[start])])
            for start, end in zip([0, *changes.tolist()], [*changes.tolist(), len(points)]) if math.isfinite(distances[start])]


def start_loop_at_stop(line: LineString, tree: cKDTree) -> LineString:
    """A round trip is drawn from any point, but people begin it where they arrive."""
    if not line.is_closed:
        return line
    coordinates = list(line.coords)[:-1]
    nearest = int(np.argmin(tree.query([point[:2] for point in coordinates])[0]))
    return LineString([*coordinates[nearest:], *coordinates[:nearest + 1]])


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


def stop_output(stop: Stop) -> dict[str, object]:
    return {"stationId": stop.id, "label": stop.name, "latitude": round(stop.latitude, 5), "longitude": round(stop.longitude, 5)}


@dataclass(frozen=True)
class Hike:
    """A whole route, or a part of it between two stops."""

    route: Route
    id: str
    name: str
    line: LineString
    start: Stop
    end: Stop
    minutes: int
    ascent: int
    mean_elevation: float
    terrain: dict[str, int]
    scenery: dict[str, float]

    @property
    def comfort_and_beauty(self) -> tuple[bool, float]:
        return self.terrain["maxSlope"] <= COMFORTABLE_SLOPE, self.scenery["scenery"]


def fastest_minutes(meters: float) -> float:
    return meters / 1000 / MAXIMUM_SPEED_KMH * 60


def suitable(meters: float, minutes: int, terrain: dict[str, int] | None) -> bool:
    return (max(MINIMUM_MINUTES, fastest_minutes(meters)) <= minutes <= MAXIMUM_MINUTES
            and terrain is not None and terrain["maxSlope"] <= MAXIMUM_SLOPE)


def whole_hike(route: Route, profile: Profile, stops: list[Stop], tree: cKDTree) -> Hike | None:
    ends = end_stops(route.line, stops, tree)
    whole = slice(0, len(profile.points))
    facts = terrain_facts(profile, whole)
    if ends is None or facts is None or not is_pleasant(profile.sights, whole):
        return None
    up, down = climbs(profile.heights)
    minutes = route.minutes[0] if route.minutes else round(SIGNPOST_PACE * standard_minutes(route.line.length, up, down))
    if not suitable(route.line.length, minutes, facts):
        return None
    line, (first, last) = route.line, ends
    ascent = route.ascent if route.minutes else round(up)
    if runs_backwards(route, float(profile.heights[-1] - profile.heights[0]), first, last):
        line, first, last = line.reverse(), last, first
    name = route.name or (first.name if first == last else f"{first.name} – {last.name}")
    return Hike(route, route.id, name, line, first, last, minutes, ascent, float(profile.heights.mean()), facts, scenery_facts(profile.sights, whole))


def sections(route: Route, profile: Profile, stops: list[Stop], tree: cKDTree) -> list[Hike]:
    """Every pleasant part of a published stage between two stops, walked in the easier direction."""
    if not route.divisible or np.isnan(profile.heights).any():
        return []
    up, down = climbs(profile.heights)
    length = route.line.length
    # The published time knows the path better than the formula does.
    pace = sum(route.minutes) / (standard_minutes(length, up, down) + standard_minutes(length, down, up))
    passed = passed_stops(profile.points, stops, tree)
    result = []
    for position, (begin, first) in enumerate(passed):
        for finish, last in passed[position + 1:]:
            part = slice(begin, finish + 1)
            meters = (finish - begin) * SAMPLE_METERS
            if fastest_minutes(meters) > MAXIMUM_MINUTES:
                break
            if first == last or not is_pleasant(profile.sights, part):
                continue
            up, down = climbs(profile.heights[part])
            backwards = up > down
            minutes = round(pace * standard_minutes(meters, *sorted((up, down))))
            facts = terrain_facts(profile, part)
            if not suitable(meters, minutes, facts):
                continue
            line = substring(route.line, begin * SAMPLE_METERS, finish * SAMPLE_METERS)
            start, end = (last, first) if backwards else (first, last)
            result.append(Hike(route, f"{route.id}-{begin}-{finish}", f"{start.name} – {end.name}" + (f" ({route.signposted_as})" if route.signposted_as else ""),
                               line.reverse() if backwards else line, start, end, minutes, round(min(up, down)),
                               float(profile.heights[part].mean()), facts, scenery_facts(profile.sights, part)))
    return result


class Ground:
    """Remembers which paths the chosen hikes cover, so that further ones lead elsewhere."""

    def __init__(self) -> None:
        self._covered: dict[int, set[tuple[int, int]]] = {limit: set() for limit in DURATION_LIMITS}

    def add(self, hike: Hike, minimum_new_share: float = 0) -> bool:
        covered = self._covered[next(limit for limit in DURATION_LIMITS if hike.minutes <= limit)]
        cells = set(map(tuple, np.floor(sample_line(hike.line) / GROUND_CELL_METERS).astype(int).tolist()))
        if len(cells - covered) < minimum_new_share * len(cells):
            return False
        covered |= cells
        return True


def choose(whole: list[Hike], further: list[Hike]) -> list[Hike]:
    """Keep every published hike and add the most beautiful others that have a sight and lead elsewhere."""
    scenic = [hike for hike in further if hike.scenery["scenery"]]
    ground = Ground()
    for hike in whole:
        if not hike.route.winter:
            ground.add(hike)
    return whole + [hike for hike in sorted(scenic, key=lambda hike: hike.comfort_and_beauty, reverse=True) if ground.add(hike, NEW_GROUND_SHARE)]


def output(hike: Hike, points, dogs: DogObstacles, to_wgs84: Transformer) -> dict[str, object]:
    coordinates = (to_wgs84.transform(x, y) for x, y, *_ in hike.line.simplify(8).coords)
    return {
        "id": hike.id,
        "name": hike.name,
        "winter": hike.route.winter,
        "easy": hike.route.easy,
        # Marked mountain paths lead over rocks and high steps.
        "dogs": hike.route.easy and not dogs.affect(hike.line),
        "distance": round(hike.line.length),
        "minutes": hike.minutes,
        "ascent": hike.ascent,
        **hike.terrain,
        **hike.scenery,
        "start": stop_output(hike.start),
        "end": stop_output(hike.end),
        "forecastPoint": forecast_point(hike.line, hike.mean_elevation, points),
        "url": hike.route.url,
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
    official = summer_routes(download(WANDERLAND_URL, cache / "wanderland.gpkg")) + winter_routes(download(WINTER_URL, cache / "winter.gpkg"))
    trails = [trail for trail in local_trails(load_overpass(TRAILS_QUERY, cache / "trails.json"))
              if trail.line.length >= MINIMUM_TRAIL_METERS and fastest_minutes(trail.line.length) <= MAXIMUM_MINUTES]
    for trail in trails:
        trail.line = start_loop_at_stop(trail.line, tree)
    routes = [route for route in official + trails if route.divisible or end_stops(route.line, stops, tree)]
    cells = required_cells(routes)
    print(f"{len(routes)} reachable routes, {len(cells)} terrain tiles", flush=True)

    (cache / "terrain").mkdir(exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        tiles = cached_tiles(cache / "terrain")
        tiles.update(filter(None, pool.map(lambda cell: download_tile(cell, cache), sorted(cells - tiles.keys()))))

    points = load_forecast_points(download(FORECAST_POINTS_URL, cache / "forecast-points.csv"))
    dogs = DogObstacles(load_overpass(DOG_OBSTACLES_QUERY, cache / "dog-obstacles.json"))
    surroundings = Surroundings(
        load_overpass(ROADS_QUERY, cache / "roads.json"), load_overpass(SCENERY_QUERY, cache / "scenery.json"),
        load_overpass(SETTLEMENTS_QUERY, cache / "settlements.json"))
    terrain = Terrain(tiles)
    published, further = [], []
    for route in routes:
        profile = measure(route.line, terrain, surroundings)
        hike = whole_hike(route, profile, stops, tree)
        if hike:
            (published if route.minutes else further).append(hike)
        further.extend(sections(route, profile, stops, tree))
    to_wgs84 = Transformer.from_crs(2056, 4326, always_xy=True)
    hikes = [output(hike, points, dogs, to_wgs84) for hike in choose(published, further)]
    if len(hikes) < 800:
        raise RuntimeError(f"expected at least 800 hikes, generated {len(hikes)}")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text("[\n" + ",\n".join(json.dumps(hike, ensure_ascii=False, separators=(",", ":")) for hike in hikes) + "\n]\n")
    print(f"wrote {len(hikes)} hikes to {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
