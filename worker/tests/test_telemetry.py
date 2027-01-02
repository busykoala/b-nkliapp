import json
import re
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import pytest

from benchly import cli


@pytest.fixture
def collector(monkeypatch):
    bodies = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            bodies.append((self.path, self.rfile.read(int(self.headers["Content-Length"])).decode()))
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", f"http://127.0.0.1:{server.server_port}")
    yield bodies
    server.shutdown()
    server.server_close()


def run_inventory(monkeypatch, tmp_path, job):
    monkeypatch.setattr(cli, "inventory_job", job)
    return cli.main(["inventory", "--database", str(tmp_path / "benchly.sqlite")])


def fail(_args):
    raise ValueError("no answer from https://a.example/v1?key=secret for anna@example.ch at 47.37,8.54")


def test_failed_job_sends_one_span_and_a_message_without_private_parts(collector, monkeypatch, tmp_path, capsys):
    assert run_inventory(monkeypatch, tmp_path, fail) == 1
    (path, body), = collector
    output = capsys.readouterr()
    assert path == "/v1/traces"
    assert not [word for word in ("secret", "anna", "47.37", "8.54") if word in body + re.sub(r'"time": "[^"]*"', "", output.out) + output.err]
    assert "no answer" not in body
    span, = json.loads(body)["resourceSpans"][0]["scopeSpans"][0]["spans"]
    attributes = {item["key"]: item["value"]["stringValue"] for item in span["attributes"]}
    assert attributes == {"job.name": "inventory", "job.outcome": "failed", "error.type": "ValueError"}
    started, finished = map(json.loads, output.out.splitlines())
    assert (started["msg"], finished["msg"], finished["level"]) == ("job started", "job finished", "error")
    assert finished["stack"][-1].endswith("fail")
    assert finished["error_message"] == "no answer from https://a.example/v1… for … at …,…"


def test_unreachable_collector_does_not_fail_the_job(monkeypatch, tmp_path):
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:9")
    assert run_inventory(monkeypatch, tmp_path, lambda _args: None) == 0


def test_output_is_unchanged_without_a_collector(monkeypatch, tmp_path, capsys):
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    assert run_inventory(monkeypatch, tmp_path, fail) == 1
    output = capsys.readouterr()
    assert (output.out, output.err) == ("", "Benchly worker failed: no answer from https://a.example/v1?key=secret for anna@example.ch at 47.37,8.54\n")


def test_every_job_that_takes_the_database_lock_knows_the_database():
    jobs = next(action for action in cli.build_parser()._actions if hasattr(action, "choices") and isinstance(action.choices, dict))
    without = [name for name, job in jobs.choices.items() if job.get_default("uses_lock") and job.get_default("database") is None]
    assert without == []
