"""Which parts of a route become hikes, and which are left out."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest
from scipy.spatial import cKDTree
from shapely.geometry import LineString

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from generate_hikes import Ground, Profile, Route, Stop, choose, local_trails, sections, whole_hike  # noqa: E402
from hike_surroundings import Sights  # noqa: E402

STOPS = [Stop(str(index), name, index * 6000.0, 50.0, 7.0, 47.0) for index, name in enumerate(["Aare", "Birch", "Chapf"])]
TREE = cKDTree([(stop.easting, stop.northing) for stop in STOPS])


def route(minutes: tuple[int, int] = (300, 300)) -> Route:
    return Route("wanderland-1-1", "Aare – Chapf", LineString([(0, 0), (12_000, 0)]), minutes, 0, 0, "Aare", True, False, "", "Seeweg")


def profile(road: slice = slice(0), motorway: slice = slice(0), lake: slice = slice(None), settlement: slice = slice(0), heights: np.ndarray | None = None) -> Profile:
    count = 1200
    points = np.column_stack((np.arange(count) * 10.0, np.zeros(count)))
    flags = {}
    for name, part in {"road": road, "motorway": motorway, "lake": lake, "settlement": settlement}.items():
        flags[name] = np.zeros(count, dtype=bool)
        flags[name][part] = True
    height = np.full(count, 500.0) if heights is None else heights
    nothing = np.empty((2, 0), dtype=int)
    return Profile(points, height, height, Sights(**flags, viewpoints=nothing, waterfalls=nothing))


def names(measured: Profile) -> list[str]:
    return sorted(hike.name for hike in choose([], sections(route(), measured, STOPS, TREE)))


def test_long_stage_is_divided_at_stops_and_keeps_the_published_pace() -> None:
    first, second = sections(route(), profile(), STOPS, TREE)
    assert [first.name, second.name] == ["Aare – Birch (Seeweg)", "Birch – Chapf (Seeweg)"]
    assert first.minutes == pytest.approx(150, abs=2)
    assert first.line.length == pytest.approx(6000)


@pytest.mark.parametrize("noise", [{"road": slice(100, 151)}, {"road": slice(100, 500, 5)}, {"motorway": slice(100, 140)}])
def test_section_beside_a_road_or_motorway_is_left_out(noise: dict[str, slice]) -> None:
    assert names(profile(**noise)) == ["Birch – Chapf (Seeweg)"]


def test_crossing_a_road_is_fine() -> None:
    assert len(names(profile(road=slice(100, 104)))) == 2


def test_section_without_a_sight_is_left_out() -> None:
    assert names(profile(lake=slice(0, 600))) == ["Aare – Birch (Seeweg)"]


def test_town_is_left_out_except_along_the_lake() -> None:
    town = slice(0, 300)
    assert len(names(profile(settlement=town))) == 2
    assert names(profile(settlement=town, lake=slice(300, 1200))) == ["Birch – Chapf (Seeweg)"]


def test_section_is_walked_downhill() -> None:
    climbing = np.linspace(500, 700, 1200)
    first = sections(route(), profile(heights=climbing), STOPS, TREE)[0]
    assert (first.start.name, first.end.name, first.ascent) == ("Birch", "Aare", 0)
    assert first.line.coords[0][0] > first.line.coords[-1][0]


def test_too_steep_or_unknown_terrain_is_left_out() -> None:
    cliff = np.full(1200, 500.0)
    cliff[300:] = 600
    assert names(profile(heights=cliff)) == ["Birch – Chapf (Seeweg)"]
    unknown = np.full(1200, 500.0)
    unknown[300] = np.nan
    assert names(profile(heights=unknown)) == []


def test_published_hike_beside_a_road_is_left_out() -> None:
    short = route((200, 200))
    assert whole_hike(short, profile(), STOPS, TREE) is not None
    assert whole_hike(short, profile(road=slice(0, 200)), STOPS, TREE) is None


def test_similar_hike_on_the_same_path_is_not_offered_twice() -> None:
    first, second = sections(route(), profile(), STOPS, TREE)
    ground = Ground()
    assert ground.add(first, .6)
    assert not ground.add(first, .6)
    assert ground.add(second, .6)


def trail(name: str, **tags: str) -> list[dict]:
    way = {"type": "way", "ref": 1, "role": "", "geometry": [{"lon": 7.4, "lat": 46.9}, {"lon": 7.5, "lat": 46.9}]}
    return [{"type": "relation", "id": 5, "tags": {"name": name}, "members": [way]}, {"type": "way", "id": 1, "tags": tags}]


def test_local_trails_exclude_links_winter_trails_and_alpine_paths() -> None:
    assert [found.name for found in local_trails(trail("Seerundweg", highway="track"))] == ["Seerundweg"]
    assert local_trails(trail("Wilen - Rüti", highway="track")) == []
    assert local_trails(trail("Winterwanderweg Alp", highway="track")) == []
    assert local_trails(trail("Gratweg", highway="path", sac_scale="alpine_hiking")) == []


def test_narrow_path_of_unknown_difficulty_is_not_called_easy() -> None:
    assert not local_trails(trail("Waldweg", highway="path"))[0].easy
    assert local_trails(trail("Waldweg", highway="path", sac_scale="hiking"))[0].easy
