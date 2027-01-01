import sqlite3
import urllib.error

import pytest

from benchly.sources import service
from benchly.sources.models import SourceProbe


def test_a_missing_page_is_named_after_all_other_sources_were_checked(tmp_path, monkeypatch):
    def probe(source, timeout_seconds):
        if source.id == "isos":
            raise urllib.error.HTTPError(str(source.url), 404, "Not Found", {}, None)
        return SourceProbe(
            source_id=source.id, url=str(source.url), checked_at="2027-01-01T00:00:00Z", status_code=200,
            etag=None, last_modified=None, content_length=None, fingerprint="0" * 64,
        )

    monkeypatch.setattr(service, "_probe", probe)
    path = tmp_path / "status.sqlite"
    with pytest.raises(RuntimeError, match=r"isos \(https://.*404"):
        service.check_source_versions(path, ["swisssurface3d", "isos", "ivs"])
    with sqlite3.connect(path) as database:
        saved = {row[0] for row in database.execute("SELECT source_id FROM external_source_versions")}
    assert saved == {"swisssurface3d", "ivs"}
