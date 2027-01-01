import { defaultTextMapSetter, ROOT_CONTEXT, SpanKind, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { expect, test } from "vitest";
import { ClusterPropagator, logLine, scrubSpan } from "./telemetry";

const exporter = new InMemorySpanExporter();
const tracer = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }).getTracer("test");

function clientSpan(host: string) {
  return tracer.startSpan("GET", { kind: SpanKind.CLIENT, attributes: {
    "server.address": host, "url.full": `https://${host}/v1/secret?point=47.37,8.54`, "url.path": "/v1/secret", "url.query": "point=47.37,8.54",
  } });
}

test("an exported span holds no URL, exception message or status message", () => {
  const span = clientSpan("api.example.com");
  span.setAttributes({ "http.target": "/einladung/secret-token", "http.route": "/einladung/[token]" });
  span.recordException(new Error("secret address"));
  span.setStatus({ code: 2, message: "secret address" });
  span.end();
  expect(scrubSpan(exporter.getFinishedSpans()[0])).toMatchObject({
    name: "GET", attributes: { "server.address": "api.example.com", "http.route": "/einladung/[token]" }, events: [], status: { code: 2 },
  });
  expect(Object.keys(scrubSpan(exporter.getFinishedSpans()[0]).attributes)).toHaveLength(2);
});

test.each([
  ["graphhopper.routing.svc.cluster.local", true], ["alloy.observability.svc", true], ["garage", true],
  ["transport.opendata.ch", false], ["svc.example.com", false], ["10.0.0.1", false], ["[fd00::1]", false],
])("traceparent for %s: %s", (host, sent) => {
  const carrier: Record<string, string> = {};
  new ClusterPropagator().inject(trace.setSpan(ROOT_CONTEXT, clientSpan(host)), carrier, defaultTextMapSetter);
  expect("traceparent" in carrier).toBe(sent);
});

test("a log entry is one JSON line without error messages, addresses, tokens or query strings", () => {
  const line = logLine("error", ["Mail to anna@example.com for https://user:pw@example.com/einladung/secret?token=secret failed", new Error("secret address\nsecond line"), { status: 502 }]);
  expect(line).not.toMatch(/secret|anna|pw|second line|\n/);
  const entry = JSON.parse(line);
  expect(entry).toMatchObject({ msg: "Mail to [email] for https://example.com/einladung/[token] failed", status: 502, error: { name: "Error" } });
  expect(entry.error.stack).toContain("telemetry.test.ts");
});
