import { readFileSync } from "node:fs";
import { swissWallTimeToIso } from "../src/features/journey/model";

/** Playwright server preload only. Not imported by the application or production entrypoint. */
if (process.env.BENCHLY_JOURNEY_TEST_FIXTURES === "true") {
  const originalFetch = globalThis.fetch;
  const station = (id: string, name: string, x: number, y: number) => ({ id, name, coordinate: { x, y } });
  const bern = station("8507000", "Bern", 46.949, 7.439);
  const hb = station("8503000", "Zürich HB", 47.3785, 8.537);
  const tram = station("8503001", "Zürich, Bahnhofplatz", 47.3778, 8.5381);
  const end = station("8503002", "Zürich, Lindenhof", 47.3769, 8.5411);

  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "transport.opendata.ch") {
      if (url.pathname.endsWith("locations")) {
        if (url.searchParams.has("query")) return Response.json({ stations: [bern] });
        return Response.json({ stations: [end] });
      }
      if (url.pathname.endsWith("connections")) {
        // Trips planned for another day must run on that day.
        const planned = Date.parse(swissWallTimeToIso(`${url.searchParams.get("date")}T${url.searchParams.get("time")}`)!);
        const now = planned < Date.now() + 6 * 3_600_000 ? Date.now() : url.searchParams.get("isArrivalTime") === "1" ? planned - 3_600_000 : planned;
        const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
        return Response.json({ connections: [{ sections: [
          { departure: { station: bern, departure: at(10), platform: "2" }, arrival: { station: hb, arrival: at(40), platform: "31", prognosis: { platform: "32" } }, journey: { category: "IC", number: "8", to: "Zürich HB", passList: [] } },
          { departure: { station: hb, departure: at(40) }, arrival: { station: tram, arrival: at(42) }, walk: { duration: 0 } },
          { departure: { station: tram, departure: at(50), platform: "A" }, arrival: { station: end, arrival: at(54) }, journey: { category: "BUS", number: "31", to: "Lindenhof" } },
        ] }] });
      }
      return Response.json({ connections: [] });
    }
    if (url.hostname === "data.geo.admin.ch" && url.pathname.includes("ogd-local-forecasting")) {
      const parameters = ["jp2000d0", "rka150p0", "tre200px"];
      if (!url.pathname.endsWith(".csv")) return Response.json({ assets: Object.fromEntries(parameters.map((parameter) => [`vnut12.lssw.202601010000.${parameter}.csv`, { href: `https://data.geo.admin.ch/ogd-local-forecasting/${parameter}.csv` }])) });
      const value = { jp2000d0: 1, rka150p0: 0, tre200px: 18 }[url.pathname.split("/").at(-1)!.replace(".csv", "")];
      const days = Array.from({ length: 9 }, (_, index) => new Date(Date.now() + index * 86_400_000).toISOString().slice(0, 10).replaceAll("-", ""));
      const points = new Set(JSON.parse(readFileSync("src/features/hikes/hikes.generated.json", "utf8")).map((hike: { forecastPoint: string }) => hike.forecastPoint));
      return new Response(["point_id;point_type_id;Date;value", ...[...points].flatMap((point) => days.map((day) => `${point};${day}0000;${value}`))].join("\n"));
    }
    if (url.hostname === "127.0.0.1" && url.port === "8989") {
      if (url.pathname === "/nearest") return Response.json({type: "Point", coordinates: [8.54171, 47.3769], distance: 1.2});
      const body = JSON.parse(String(init?.body)) as { points: number[][]; algorithm?: string; custom_model?: object; "round_trip.seed"?: number };
      const roundTrip = body.algorithm === "round_trip";
      const seed = Number(body["round_trip.seed"] ?? 0);
      const direction = seed % 3;
      const origin = body.points[0];
      const bench = [8.54183, 47.37674];
      const loopCorners = direction === 0
        ? [[origin[0] + .004, origin[1] + .003], bench, [origin[0] - .003, origin[1] - .003]]
        : direction === 1
          ? [[origin[0] - .004, origin[1] + .002], bench, [origin[0] + .004, origin[1] - .004]]
          : [[origin[0] + .001, origin[1] - .005], bench, [origin[0] - .005, origin[1] + .001]];
      const coordinates = roundTrip
        ? [origin, ...loopCorners, origin]
        : body.points;
      const longWalk = roundTrip || Boolean(body.custom_model && body.points.length > 2);
      return Response.json({ paths: [{ distance: longWalk ? 3_350 : 140, time: longWalk ? 2_520_000 : 100_800, ascend: longWalk ? 35 : 0, instructions: [{sign: 0, street_name: "Lindenhofweg", text: "Continue onto Lindenhofweg", distance: longWalk ? 3350 : 140, interval: [0, coordinates.length - 1]}, {sign: 4, text: "Arrive at destination", distance: 0, interval: [coordinates.length - 1, coordinates.length - 1]}], details: { road_class: [[0, coordinates.length - 1, "steps"]], average_slope: [[0, coordinates.length - 1, 8]], surface: [[0, coordinates.length - 1, "paving_stones"]] }, points: { coordinates }, snapped_waypoints: { coordinates: roundTrip ? [origin, origin] : body.points } }] });
    }
    if (url.hostname === "api3.geo.admin.ch" && url.pathname.endsWith("/rest/services/api/SearchServer")) {
      // Keep Playwright independent from GeoAdmin availability. Journey address
      // search needs one typed-address result; map search already has seeded
      // local benches/places and only needs the remote supplement to return.
      if (url.searchParams.get("origins") === "address") {
        return Response.json({ results: [{ id: "journey-test-address", attrs: { origin: "address", label: "Bahnhofplatz 1, Zürich", lat: 47.378, lon: 8.538 } }] });
      }
      return Response.json({ results: [] });
    }
    if (url.hostname === "api3.geo.admin.ch" && url.pathname.endsWith("/rest/services/ech/MapServer/identify")) {
      // No live reverse-geocoder dependency in browser tests. An empty provider
      // response exercises the real nearest-known-place fallback in benches.ts.
      return Response.json({ results: [] });
    }
    return originalFetch(input, init);
  };
}
