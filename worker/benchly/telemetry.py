"""One trace span and JSON start/end log lines per job, only when a collector is configured.

A single span needs no SDK: this posts the OTLP/HTTP JSON encoding directly.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import time
import traceback
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

EXPORT_TIMEOUT_SECONDS = 5
# What a message may quote: the query of an address, an e-mail address, a position.
PRIVATE = re.compile(r"(?<=[^\s])\?[^\s'\"]+|[^\s'\"<>]+@[^\s'\"<>]+|-?\d{1,3}\.\d{2,}")


class JobTelemetry:
    def __init__(self, job: str) -> None:
        self.job = job
        self.endpoint = os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT")
        self.trace_id = secrets.token_hex(16)
        self.span_id = secrets.token_hex(8)
        self.started = time.time_ns()
        self._log("info", "job started")

    def finish(self, outcome: str, exception: Exception | None = None) -> None:
        if not self.endpoint:
            return
        ended = time.time_ns()
        # The span gets only the type. The log is useless without the message, so that goes there without private parts.
        error = type(exception).__name__ if exception else None
        fields = {"outcome": outcome, "duration_ms": (ended - self.started) // 1_000_000}
        if exception:
            fields |= {"error": error, "error_message": PRIVATE.sub("…", str(exception))[:300], "stack": [f"{Path(frame.filename).name}:{frame.lineno} {frame.name}"
                                                  for frame in traceback.extract_tb(exception.__traceback__)]}
        self._log("error" if exception else "info", "job finished", **fields)
        try:
            self._export(ended, outcome, error)
        except Exception as failure:
            self._log("warn", "span export failed", error=type(failure).__name__)

    def _log(self, level: str, message: str, **fields: object) -> None:
        if self.endpoint:
            print(json.dumps({"time": datetime.now(UTC).isoformat(), "level": level, "msg": message, "job": self.job,
                              "trace_id": self.trace_id, "span_id": self.span_id, **fields}), flush=True)

    def _export(self, ended: int, outcome: str, error: str | None) -> None:
        attributes = {"job.name": self.job, "job.outcome": outcome} | ({"error.type": error} if error else {})
        span = {
            "traceId": self.trace_id, "spanId": self.span_id, "name": f"job {self.job}", "kind": 1,
            "startTimeUnixNano": str(self.started), "endTimeUnixNano": str(ended),
            "attributes": _attributes(attributes), "status": {"code": 2 if error else 0},
        }
        service = {"service.name": os.environ.get("OTEL_SERVICE_NAME", "benchly")}
        payload = {"resourceSpans": [{"resource": {"attributes": _attributes(service)},
                                      "scopeSpans": [{"scope": {"name": "benchly.worker"}, "spans": [span]}]}]}
        request = urllib.request.Request(f"{self.endpoint.rstrip('/')}/v1/traces", json.dumps(payload).encode(),
                                         {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=EXPORT_TIMEOUT_SECONDS):
            pass


def _attributes(values: dict[str, str]) -> list[dict[str, object]]:
    return [{"key": key, "value": {"stringValue": value}} for key, value in values.items()]
