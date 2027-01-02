"""The image jobs when a provider is slow, throttles or has moved."""
import sqlite3
import time
import unittest
import urllib.error
from unittest.mock import patch

from benchly.benches.media import commons_metadata
from benchly.cli import default_lock_wait
from benchly.enrichment.service import PIPELINE_VERSION, next_enrichment_bounds
from benchly.imagery.client import _public_image_url
from benchly.imagery.providers import ProviderDelay
from benchly.imagery.service import analyze_scenes

PAGE = {"query": {"pages": {"7": {"pageid": 7, "title": "File:See.jpg", "coordinates": [{"lat": 47, "lon": 8}],
                                  "imageinfo": [{"url": "https://upload.wikimedia.org/a.jpg", "extmetadata": {}}]}}}}


class CommonsTests(unittest.TestCase):
    def setUp(self):
        self.database = sqlite3.connect(":memory:")
        self.database.row_factory = sqlite3.Row
        self.database.executescript("""
            CREATE TABLE benches(row_id INTEGER PRIMARY KEY,latitude REAL,longitude REAL,active INTEGER DEFAULT 1);
            CREATE TABLE pipeline_runs(id INTEGER PRIMARY KEY,kind TEXT,stats TEXT);
            CREATE TABLE media(id INTEGER PRIMARY KEY,bench_row_id INTEGER,relation TEXT,provider TEXT,external_id TEXT,source_url TEXT,
              thumbnail_url TEXT,author TEXT,license TEXT,latitude REAL,longitude REAL,distance_meters REAL,title TEXT,fetched_at TEXT,
              UNIQUE(provider,external_id,bench_row_id));
            INSERT INTO benches(row_id,latitude,longitude) VALUES(1,47,8),(2,47,8),(3,47,8);
            INSERT INTO media(bench_row_id,relation,provider,external_id,fetched_at) VALUES(1,'nearby','Wikimedia Commons','old','2026-01-01');
        """)

    def run_job(self, limit, answer):
        with patch("benchly.benches.media._request_json", **answer) as request:
            return commons_metadata(self.database, limit, requests_per_second=10_000), request

    def test_next_run_continues_after_the_last_bench_and_starts_over_at_the_end(self):
        empty = {"return_value": {"query": {"pages": {}}}}
        stats, _ = self.run_job(2, empty)
        self.assertEqual(stats["last_bench"], 2)
        self.database.execute("INSERT INTO pipeline_runs(kind,stats) VALUES('refresh-commons','{\"last_bench\":2}')")
        stats, _ = self.run_job(2, empty)
        self.assertEqual(stats["last_bench"], 1)

    def test_a_failed_request_keeps_the_photos_and_leaves_the_database_unlocked(self):
        def refuse(*_args, **_options):
            self.assertFalse(self.database.in_transaction)
            raise ProviderDelay("429", 3600)
        with self.assertRaises(RuntimeError):
            self.run_job(3, {"side_effect": refuse})
        self.assertEqual(self.database.execute("SELECT external_id FROM media").fetchall()[0][0], "old")

    def test_throttling_ends_the_run_and_keeps_what_it_has(self):
        stats, request = self.run_job(3, {"side_effect": [PAGE, ProviderDelay("429", 3600), PAGE]})
        self.assertEqual((request.call_count, stats["benches"], stats["last_bench"]), (2, 1, 1))
        self.assertEqual(self.database.execute("SELECT external_id FROM media WHERE bench_row_id=1").fetchall()[0][0], "7")


class SceneTests(unittest.TestCase):
    def test_kartaview_pictures_come_from_its_image_server(self):
        self.assertEqual(_public_image_url("https://storage1.openstreetcam.org/a.jpg"),
                         "https://cdn.kartaview.org/pr:sharp/aHR0cHM6Ly9zdG9yYWdlMS5vcGVuc3RyZWV0Y2FtLm9yZy9hLmpwZw")
        self.assertEqual(_public_image_url("https://panoramax.example/a.jpg"), "https://panoramax.example/a.jpg")

    def test_an_unreachable_provider_is_given_up_without_using_up_attempts(self):
        database = sqlite3.connect(":memory:")
        database.row_factory = sqlite3.Row
        database.executescript("""
            CREATE TABLE image_observations(id INTEGER PRIMARY KEY,provider TEXT,provider_image_id TEXT,capture_group_id TEXT,source_url TEXT,
              fetch_url TEXT,latitude REAL,longitude REAL,heading REAL,license TEXT,analysis_status TEXT,attempts INTEGER DEFAULT 0,
              last_error TEXT,analyzed_at TEXT,discovered_at TEXT);
            CREATE TABLE bench_image_evidence(bench_row_id INTEGER,image_observation_id INTEGER,distance_meters REAL);
        """)
        for number in range(6):
            database.execute("""INSERT INTO image_observations(provider,provider_image_id,capture_group_id,source_url,fetch_url,latitude,longitude,
              license,analysis_status,discovered_at) VALUES('KartaView',?,?,'https://s','https://f',47,8,'CC-BY-SA','pending','2026')""", (number, number))
        with patch.dict("os.environ", {"INFERENCE_API_KEY": "x"}), \
                patch("benchly.imagery.service.download_image", side_effect=urllib.error.URLError("no address")) as download:
            stats = analyze_scenes(database, 300, time.monotonic() + 20, requests_per_second=10_000)
        self.assertEqual((download.call_count, stats["failed"]), (3, 3))
        self.assertEqual(database.execute("SELECT max(attempts) FROM image_observations").fetchone()[0], 0)


class QueueTests(unittest.TestCase):
    def test_benches_that_cannot_succeed_do_not_block_the_others(self):
        database = sqlite3.connect(":memory:")
        database.row_factory = sqlite3.Row
        database.executescript("""
            CREATE TABLE benches(row_id INTEGER PRIMARY KEY,latitude REAL,longitude REAL,active INTEGER DEFAULT 1);
            CREATE TABLE bench_enrichments(bench_row_id INTEGER,pipeline_version TEXT,computed_at TEXT);
            CREATE TABLE bench_terrain_attempts(bench_row_id INTEGER,latitude REAL,longitude REAL,method_version TEXT,status TEXT,attempted_at TEXT);
            INSERT INTO benches(row_id,latitude,longitude) VALUES(1,46.51,6.51),(2,46.96,7.46);
        """)
        database.execute("INSERT INTO bench_terrain_attempts VALUES(1,46.51,6.51,?,'missing_source','2026-01-01')", (PIPELINE_VERSION,))
        west, south, east, north = next_enrichment_bounds(database)
        self.assertTrue(west <= 7.46 < east and south <= 46.96 < north)

    def test_a_daily_job_waits_for_the_database_and_a_frequent_one_does_not(self):
        self.assertEqual(default_lock_wait("refresh-weather"), 0)
        self.assertGreater(default_lock_wait("discover-open-images"), 0)


if __name__ == "__main__":
    unittest.main()
