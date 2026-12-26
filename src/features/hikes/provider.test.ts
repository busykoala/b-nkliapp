import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HikeQuery } from "./model";

const { quickTrips, forecast } = vi.hoisted(() => ({ quickTrips: vi.fn(), forecast: new Map() }));
vi.mock("@/integrations/weather/forecast", () => ({ getLocalForecast: async () => forecast }));
vi.mock("@/integrations/weather/repository", () => ({ loadWeatherGrid: () => null, sampleWeatherGrid: () => null }));
vi.mock("@/features/walks/provider", () => ({ benchesWithin: () => [] }));
vi.mock("@/features/journey/provider", () => ({ quickTrips, nearestStation: async (point: unknown) => point }));
vi.mock("./hikes.generated.json", () => {
  const luzern = { stationId: "8505000", label: "Luzern", latitude: 47.0502, longitude: 8.3102 };
  return { default: [{ id: "lake", name: "Seeweg", winter: false, easy: true, dogs: true, distance: 3500, minutes: 50, ascent: 10, maxSlope: 3, dropMeters: 0, maxElevation: 440, lakeShare: 100, viewpoints: 0, waterfalls: 0, scenery: 1, start: luzern, end: luzern, forecastPoint: "1;1", url: "", line: "8.31,47.05 8.33,47.05" }] };
});
import { discoverHikes } from "./provider";

const luzern = { kind: "station", label: "Luzern", latitude: 47.0502, longitude: 8.3112, stationId: "8505001" } as const;
const bern = { kind: "station", label: "Bern", latitude: 46.949, longitude: 7.439, stationId: "8507000" } as const;
const query: HikeQuery = { date: "2027-05-10", meetingTime: "10:30", duration: "short", steepness: "gentle", avoidDrops: true, withDog: false, maxTravelMinutes: 90, bufferMinutes: 6, origins: [bern, luzern] };

const trip = (departure: string) => ({ departure, arrival: "2027-05-10T08:00:00.000Z", legs: [{ line: "IR 15" }], comfortable: true });

afterEach(() => vi.useRealTimers());
beforeEach(() => {
  quickTrips.mockReset();
  forecast.set("1;1", [{ date: "2027-05-10", condition: "clear", precipitationMm: 0, temperatureMax: 18 }]);
});

it("walks to a nearby meeting point instead of asking the timetable", async () => {
  quickTrips.mockResolvedValue([trip("2027-05-10T07:00:00.000Z")]);
  const { suggestions: [hike], message } = await discoverHikes(query);
  expect(hike.travel[0]).toMatchObject({ minutes: 60 });
  expect(hike.travel[1]).toMatchObject({ minutes: 2, legs: [], arrival: "2027-05-10T08:30:00.000Z" });
  expect(quickTrips).toHaveBeenCalledTimes(1);
  expect(message).toBeUndefined();
});

it("still suggests hikes and says so when the timetable fails", async () => {
  quickTrips.mockRejectedValue(new Error("offline"));
  const { suggestions, message } = await discoverHikes(query);
  expect(suggestions[0].travel[0]).toBeNull();
  expect(message?.key).toBe("walks.hike.result.noTimetable");
});

it("leaves out hikes that take either person longer than their limit", async () => {
  quickTrips.mockResolvedValue([trip("2027-05-10T06:29:00.000Z")]);
  const { suggestions, message } = await discoverHikes(query);
  expect(suggestions).toEqual([]);
  expect(message?.key).toBe("walks.hike.result.empty");
});

it("accepts a tighter change when the relaxed trip exceeds the limit", async () => {
  const relaxed = trip("2027-05-10T06:00:00.000Z"), tight = { ...trip("2027-05-10T07:00:00.000Z"), comfortable: false };
  quickTrips.mockResolvedValue([relaxed, tight]);
  const { suggestions: [hike] } = await discoverHikes(query);
  expect(hike.travel[0]).toMatchObject({ minutes: 60, comfortable: false });
});

function planToday(now: string) {
  vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
  return discoverHikes(query);
}

it("meets today as soon as the person travelling longer can be there", async () => {
  quickTrips.mockResolvedValue([{ ...trip("2027-05-10T11:20:00.000Z"), arrival: "2027-05-10T12:22:00.000Z" }]);
  const { suggestions: [hike] } = await planToday("2027-05-10T11:00:00.000Z");
  expect(quickTrips.mock.calls[0][0]).toMatchObject({ time: "2027-05-10T11:15:00.000Z", arriveBy: false });
  expect(hike.meeting).toBe("2027-05-10T12:25:00.000Z");
  expect(hike.travel[1]).toMatchObject({ departure: "2027-05-10T12:23:00.000Z", arrival: "2027-05-10T12:25:00.000Z" });
});

it("keeps the usual meeting time early in the morning", async () => {
  quickTrips.mockResolvedValue([trip("2027-05-10T07:00:00.000Z")]);
  const { suggestions: [hike] } = await planToday("2027-05-10T04:00:00.000Z");
  expect(hike.meeting).toBe("2027-05-10T08:30:00.000Z");
});

it.each(["2027-05-10T17:30:00.000Z", "2027-05-10T21:30:00.000Z"])("does not send anyone into the dark at %s", async (now) => {
  const { suggestions, message } = await planToday(now);
  expect(suggestions).toEqual([]);
  expect(message?.key).toBe("walks.hike.result.emptyToday");
  expect(quickTrips).not.toHaveBeenCalled();
});

it("never suggests a train that has already left", async () => {
  const missed = trip("2027-05-10T05:30:00.000Z"), next = { ...trip("2027-05-10T07:00:00.000Z"), comfortable: false };
  quickTrips.mockResolvedValue([missed, next].map((item) => ({ ...item, arrival: new Date(Date.parse(item.departure) + 3_600_000).toISOString() })));
  const { suggestions: [hike] } = await planToday("2027-05-10T06:00:00.000Z");
  expect(hike.meeting).toBe("2027-05-10T08:30:00.000Z");
  expect(hike.travel[0]?.departure).toBe("2027-05-10T07:00:00.000Z");
});

it("prefers a tight change to hours of waiting at the meeting point", async () => {
  const at = (departure: string, arrival: string, comfortable: boolean) => ({ ...trip(departure), arrival, comfortable });
  quickTrips.mockResolvedValue([at("2027-05-10T02:42:00.000Z", "2027-05-10T04:02:00.000Z", true), at("2027-05-10T06:42:00.000Z", "2027-05-10T08:02:00.000Z", false)]);
  const { suggestions: [hike] } = await discoverHikes(query);
  expect(hike.travel[0]?.arrival).toBe("2027-05-10T08:02:00.000Z");
});

it("meets at the chosen time", async () => {
  quickTrips.mockResolvedValue([{ ...trip("2027-05-10T11:00:00.000Z"), arrival: "2027-05-10T11:50:00.000Z" }]);
  const { suggestions: [hike] } = await discoverHikes({ ...query, meetingTime: "14:00" });
  expect(quickTrips.mock.calls[0][0]).toMatchObject({ time: "2027-05-10T12:00:00.000Z", arriveBy: true });
  expect(hike.meeting).toBe("2027-05-10T12:00:00.000Z");
});

it("finds hikes for one person with a single timetable request", async () => {
  quickTrips.mockResolvedValue([trip("2027-05-10T07:00:00.000Z")]);
  const { suggestions: [hike] } = await discoverHikes({ ...query, origins: [bern] });
  expect(hike.travel).toEqual([expect.objectContaining({ minutes: 60 })]);
  expect(quickTrips).toHaveBeenCalledTimes(1);
});
