from pathlib import Path

import pytest

from benchly.context.food_places import import_food_places
from benchly.context.models import FoodPlace
from benchly.db import open_database

NODES = """
<node id="1" version="1" lat="46.80" lon="8.20"><tag k="amenity" v="cafe"/><tag k="name" v="Seecafé"/><tag k="opening_hours" v="Mo-Su 09:00-18:00"/></node>
<node id="2" version="1" lat="46.81" lon="8.21"><tag k="amenity" v="bench"/></node>
<node id="3" version="1" lat="46.82" lon="8.22"><tag k="amenity" v="restaurant"/><tag k="access" v="private"/></node>
<node id="4" version="1" lat="46.80" lon="8.30"/><node id="5" version="1" lat="46.82" lon="8.32"/>
"""
HUT = '<way id="6" version="1"><nd ref="4"/><nd ref="5"/><tag k="tourism" v="alpine_hut"/><tag k="name" v="Berghütte"/></way>'


def osm(path: Path, content: str) -> Path:
    path.write_text(f'<osm version="0.6">{content}</osm>', encoding="utf-8")
    return path


def test_import_keeps_public_places_to_eat_and_replaces_the_previous_ones(tmp_path: Path) -> None:
    with open_database(tmp_path / "benchly.sqlite") as database:
        database.create_tables((FoodPlace,))
        assert import_food_places(database, osm(tmp_path / "first.osm", NODES + HUT)) == 2
        rows = [tuple(row) for row in database.execute("SELECT source_id,kind,name,latitude,opening_hours FROM food_places ORDER BY source_id")]
        assert rows == [("node-1", "cafe", "Seecafé", 46.8, "Mo-Su 09:00-18:00"), ("way-6", "hut", "Berghütte", pytest.approx(46.81), None)]
        assert import_food_places(database, osm(tmp_path / "second.osm", NODES)) == 1


def test_incomplete_extract_never_empties_the_table(tmp_path: Path) -> None:
    with open_database(tmp_path / "benchly.sqlite") as database:
        database.create_tables((FoodPlace,))
        import_food_places(database, osm(tmp_path / "first.osm", NODES + HUT))
        with pytest.raises(RuntimeError, match="refusing"):
            import_food_places(database, osm(tmp_path / "empty.osm", ""))
        assert database.execute("SELECT count(*) FROM food_places").fetchone()[0] == 2
