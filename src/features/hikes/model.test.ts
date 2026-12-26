import { describe, expect, it } from "vitest";
import { benchSlots, bestDay, HIKE_DURATIONS, hikeScore, inSeason, suitsWalkers, travelScore, weatherScore, type Hike, type HikeSettings } from "./model";
import hikes from "./hikes.generated.json";
import type { DailyForecast } from "@/integrations/weather/forecast";
import type { RestStop } from "@/features/walks/model";

const stop = { stationId: "1", label: "Bern", latitude: 46.9, longitude: 7.4 };
const hike: Hike = { id: "a", name: "Weg", winter: false, easy: true, dogs: true, distance: 6000, minutes: 100, ascent: 80, maxSlope: 11, dropMeters: 0, maxElevation: 600, lakeShare: 0, viewpoints: 0, waterfalls: 0, scenery: 0, start: stop, end: stop, forecastPoint: "1;1", url: "", line: "7.4,46.9 7.5,46.9" };
const settings: HikeSettings = { date: null, meetingTime: "10:30", duration: "short", steepness: "gentle", avoidDrops: false, withDog: false, maxTravelMinutes: 120, bufferMinutes: 6 };
const day = (date: string, condition: DailyForecast["condition"], precipitationMm = 0, temperatureMax: number | null = 15): DailyForecast => ({ date, condition, precipitationMm, temperatureMax });

describe("hike filters", () => {
  it("never offers a route steeper than the chosen limit", () => {
    expect(suitsWalkers(hike, settings)).toBe(true);
    expect(suitsWalkers({ ...hike, maxSlope: 13 }, settings)).toBe(false);
    expect(suitsWalkers({ ...hike, maxSlope: 13 }, { ...settings, steepness: "moderate" })).toBe(true);
  });

  it("excludes drops and mountain paths only for people afraid of heights", () => {
    const exposed = { ...hike, dropMeters: 10 }, mountain = { ...hike, easy: false };
    expect([exposed, mountain].map((route) => suitsWalkers(route, settings))).toEqual([true, true]);
    expect([exposed, mountain].map((route) => suitsWalkers(route, { ...settings, avoidDrops: true }))).toEqual([false, false]);
  });

  it("offers only suitable routes to people with a dog", () => {
    const banned = { ...hike, dogs: false };
    expect(suitsWalkers(banned, settings)).toBe(true);
    expect(suitsWalkers(banned, { ...settings, withDog: true })).toBe(false);
    expect(suitsWalkers(hike, { ...settings, withDog: true })).toBe(true);
  });

  it("offers winter trails only in winter and other routes only without snow", () => {
    expect(inSeason({ ...hike, winter: true }, "2027-01-10", false)).toBe(true);
    expect(inSeason({ ...hike, winter: true }, "2027-07-10", true)).toBe(false);
    expect(inSeason(hike, "2027-01-10", false)).toBe(false);
  });
});

describe("hike ranking", () => {
  it("prefers the driest and brightest day, and the earlier one when equal", () => {
    expect(bestDay([day("2027-05-01", "rain", 6), day("2027-05-02", "clear"), day("2027-05-03", "clear")])?.date).toBe("2027-05-02");
    expect(bestDay([])).toBeNull();
  });

  it("rates mild days above cold and hot ones", () => {
    const at = (degrees: number) => weatherScore(day("2027-05-01", "clear", 0, degrees));
    expect(at(16)).toBeGreaterThan(at(8));
    expect(at(8)).toBeGreaterThan(at(-2));
    expect(at(24)).toBeGreaterThan(at(30));
    expect(at(-30)).toBeGreaterThan(weatherScore(day("2027-05-01", "rain", 6, 16)));
  });

  it("lets good weather outweigh a shorter trip", () => {
    expect(hikeScore(day("2027-05-01", "clear"), [110, 100])).toBeGreaterThan(hikeScore(day("2027-05-01", "rain", 5), [20, 20], 1, 12));
  });

  it("prefers relaxed changes between otherwise equal hikes", () => {
    const sunny = day("2027-05-01", "clear");
    expect(hikeScore(sunny, [60, 60], 0, 6, true)).toBeGreaterThan(hikeScore(sunny, [60, 60], 0, 6, false));
  });

  it("prefers the more beautiful of two otherwise equal hikes", () => {
    const sunny = day("2027-05-01", "clear");
    expect(hikeScore(sunny, [60, 60], .8)).toBeGreaterThan(hikeScore(sunny, [60, 60], .2));
  });

  it("judges travel by the person with the longer trip", () => {
    expect(travelScore([60, 60])).toBeGreaterThan(travelScore([10, 100]));
    expect(travelScore([10, null])).toBe(0);
  });
});

it("contains only hikes the planner can offer", () => {
  const everyDuration = Object.keys(HIKE_DURATIONS) as HikeSettings["duration"][];
  const unreachable = (hikes as unknown as Hike[]).filter((route) => !everyDuration.some((duration) => suitsWalkers(route, { ...settings, duration, steepness: "steep" })));
  expect(unreachable.map(({ id }) => id)).toEqual([]);
});

it("draws neighbouring benches once and keeps the last one on the trail", () => {
  const at = (minutes: number) => ({ routeSeconds: minutes * 60 }) as RestStop;
  expect(benchSlots([at(0), at(1), at(50), at(90)], 90, 9)).toEqual([0, 5, 8]);
});
