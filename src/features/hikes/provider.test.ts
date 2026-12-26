import { beforeEach, expect, it, vi } from "vitest";
import type { HikeQuery } from "./model";

const { latestArrival, forecast } = vi.hoisted(() => ({ latestArrival: vi.fn(), forecast: new Map() }));
vi.mock("@/integrations/weather/forecast", () => ({ getLocalForecast: async () => forecast }));
vi.mock("@/integrations/weather/repository", () => ({ loadWeatherGrid: () => null, sampleWeatherGrid: () => null }));
vi.mock("@/features/walks/provider", () => ({ benchesWithin: () => [] }));
vi.mock("@/features/journey/provider", () => ({ latestArrival, nearestStation: async (point: unknown) => point }));
vi.mock("./hikes.generated.json", () => {
  const luzern = { stationId: "8505000", label: "Luzern", latitude: 47.0502, longitude: 8.3102 };
  return { default: [{ id: "lake", name: "Seeweg", winter: false, easy: true, distance: 3500, minutes: 50, ascent: 10, maxSlope: 3, dropMeters: 0, maxElevation: 440, start: luzern, end: luzern, forecastPoint: "1;1", url: "", line: "8.31,47.05 8.33,47.05" }] };
});
import { discoverHikes } from "./provider";

const luzern = { kind: "station", label: "Luzern", latitude: 47.0502, longitude: 8.3112, stationId: "8505001" } as const;
const bern = { kind: "station", label: "Bern", latitude: 46.949, longitude: 7.439, stationId: "8507000" } as const;
const query: HikeQuery = { date: "2027-05-10", duration: "short", steepness: "gentle", avoidDrops: true, origins: [bern, luzern] };

beforeEach(() => {
  latestArrival.mockReset();
  forecast.set("1;1", [{ date: "2027-05-10", condition: "clear", precipitationMm: 0, temperatureMax: 18 }]);
});

it("walks to a nearby meeting point instead of asking the timetable", async () => {
  latestArrival.mockResolvedValue({ departure: "2027-05-10T07:00:00.000Z", arrival: "2027-05-10T08:00:00.000Z", changes: 0 });
  const { suggestions: [hike], message } = await discoverHikes(query);
  expect(hike.travel[0]).toMatchObject({ minutes: 60, changes: 0 });
  expect(hike.travel[1]).toMatchObject({ minutes: 2, changes: null, arrival: "2027-05-10T08:30:00.000Z" });
  expect(latestArrival).toHaveBeenCalledTimes(1);
  expect(message).toBeUndefined();
});

it("still suggests hikes and says so when the timetable fails", async () => {
  latestArrival.mockRejectedValue(new Error("offline"));
  const { suggestions, message } = await discoverHikes(query);
  expect(suggestions[0].travel[0]).toBeNull();
  expect(message?.key).toBe("walks.together.result.noTimetable");
});
