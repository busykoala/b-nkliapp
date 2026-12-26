import "server-only";
import { message } from "@/i18n/message";
import { addDays, bestDay, FORECAST_DAYS, hikeGeometry, hikeScore, inSeason, MEETING_TIME, suitsWalkers, type Hike, type HikeQuery, type HikeResult, type HikeSuggestion, type HikeTravel } from "@/features/hikes/model";
import hikes from "@/features/hikes/hikes.generated.json";
import { distanceMeters, swissWallTime, swissWallTimeToIso, walkingSeconds, type JourneyPoint } from "@/features/journey/model";
import { latestArrival, nearestStation } from "@/features/journey/provider";
import { benchesWithin } from "@/features/walks/provider";
import { benchVisits } from "@/features/walks/rest-stops";
import type { RestStop } from "@/features/walks/model";
import { getLocalForecast, type DailyForecast } from "@/integrations/weather/forecast";
import { loadWeatherGrid, sampleWeatherGrid } from "@/integrations/weather/repository";

const SUGGESTIONS = 5;
const SNOW_LIMIT_METERS = .03;
const SNOW_MAXIMUM_AGE_MS = 24 * 3_600_000;
/** Below this, paths are walkable for most of the year if no snow data is available. */
const USUALLY_SNOW_FREE_ELEVATION = 800;
const BENCH_REACH_METERS = 30;
/** Hikes from almost the same place are not a real choice. */
const DISTINCT_START_METERS = 3000;
const WALKABLE_MINUTES = 20;

type Candidate = { hike: Hike; forecast: DailyForecast; score: number };
type Travellers = [JourneyPoint, JourneyPoint];

function snowCheck() {
  const grid = loadWeatherGrid("H_SNOW");
  const current = grid && Date.now() - Date.parse(grid.valid_at) < SNOW_MAXIMUM_AGE_MS ? grid : null;
  return (hike: Hike) => {
    if (!current) return hike.maxElevation < USUALLY_SNOW_FREE_ELEVATION;
    return hikeGeometry(hike.line).every(([longitude, latitude]) => {
      const depth = sampleWeatherGrid(current, latitude, longitude);
      return depth === null ? hike.maxElevation < USUALLY_SNOW_FREE_ELEVATION : depth <= SNOW_LIMIT_METERS;
    });
  };
}

/** Rough door-to-door time, only to decide which few hikes deserve a timetable request. */
function estimatedMinutes(origin: JourneyPoint, hike: Hike) {
  return 25 + distanceMeters(origin, hike.start) / 1000 * .9;
}

function shortlist(query: HikeQuery, forecasts: Awaited<ReturnType<typeof getLocalForecast>>): Candidate[] {
  const tomorrow = addDays(swissWallTime(new Date().toISOString()).slice(0, 10), 1);
  const lastDay = addDays(tomorrow, FORECAST_DAYS - 1);
  const snowFree = snowCheck();
  const candidates = (hikes as unknown as Hike[]).filter((hike) => suitsWalkers(hike, query)).flatMap((hike) => {
    const days = (forecasts.get(hike.forecastPoint) ?? []).filter(({ date }) => (query.date ? date === query.date : date >= tomorrow && date <= lastDay));
    const walkable = !hike.winter && days.length > 0 && snowFree(hike);
    const forecast = bestDay(days.filter(({ date }) => inSeason(hike, date, walkable)));
    if (!forecast) return [];
    return [{ hike, forecast, score: hikeScore(forecast, [estimatedMinutes(query.origins[0], hike), estimatedMinutes(query.origins[1], hike)]) }];
  }).sort((a, b) => b.score - a.score);
  const chosen: Candidate[] = [];
  for (const candidate of candidates) {
    if (chosen.length === SUGGESTIONS) break;
    if (chosen.every(({ hike }) => distanceMeters(hike.start, candidate.hike.start) > DISTINCT_START_METERS)) chosen.push(candidate);
  }
  return chosen;
}

/** Paths are longer than the straight line; assume a leisurely pace. */
function walkMinutes(from: JourneyPoint, to: JourneyPoint) {
  return Math.ceil(walkingSeconds(distanceMeters(from, to) * 1.3, 3) / 60);
}

function minutesBefore(iso: string, minutes: number) {
  return new Date(Date.parse(iso) - minutes * 60_000).toISOString();
}

async function travelTo(hike: Hike, date: string, origin: JourneyPoint, station: JourneyPoint, signal: AbortSignal): Promise<HikeTravel | null> {
  const meeting = swissWallTimeToIso(`${date}T${MEETING_TIME}`)!;
  // The timetable has no connection between neighbouring stops.
  const onFoot = walkMinutes(origin, hike.start);
  if (onFoot <= WALKABLE_MINUTES) return { departure: minutesBefore(meeting, onFoot), arrival: meeting, minutes: onFoot, changes: null };
  const connection = await latestArrival(station.stationId!, hike.start.stationId, meeting, signal);
  if (!connection) return null;
  const departure = minutesBefore(connection.departure, walkMinutes(origin, station));
  return { departure, arrival: connection.arrival, changes: connection.changes, minutes: Math.ceil((Date.parse(connection.arrival) - Date.parse(departure)) / 60_000) };
}

function benchesAlong(hike: Hike, geometry: [number, number][]): RestStop[] {
  const longitudes = geometry.map(([longitude]) => longitude), latitudes = geometry.map(([, latitude]) => latitude);
  const margin = .0005;
  const benches = benchesWithin({ south: Math.min(...latitudes) - margin, north: Math.max(...latitudes) + margin, west: Math.min(...longitudes) - margin, east: Math.max(...longitudes) + margin }, 20_000);
  const path = { geometry, distance: hike.distance, ascent: hike.ascent, referenceSeconds: hike.minutes * 60, warnings: [], instructions: [], details: {} };
  const seen = new Set<string>();
  return benchVisits(path, benches, 5, BENCH_REACH_METERS).flatMap(({ bench, routeSeconds }) => {
    if (seen.has(bench.id)) return [];
    seen.add(bench.id);
    return [{ bench, routeSeconds }];
  });
}

function publicFacts({ id, name, winter, distance, minutes, ascent, maxSlope, start, end, url }: Hike) {
  return { id, name, winter, distance, minutes, ascent, maxSlope, start, end, url };
}

export async function discoverHikes(query: HikeQuery): Promise<HikeResult> {
  let forecasts;
  try { forecasts = await getLocalForecast(); }
  catch (error) {
    console.error("hike-forecast", error);
    return { query, suggestions: [], message: message("walks.together.result.noForecast") };
  }
  const candidates = shortlist(query, forecasts);
  if (!candidates.length) return { query, suggestions: [], message: message("walks.together.result.empty") };

  const signal = AbortSignal.timeout(15_000);
  const stations = await Promise.all(query.origins.map((origin) => nearestStation(origin, signal).catch(() => undefined)));
  let timetableMissing = stations.includes(undefined);
  const travel = (candidate: Candidate, person: 0 | 1) => {
    const station = stations[person];
    if (!station) return null;
    return travelTo(candidate.hike, candidate.forecast.date, (query.origins as Travellers)[person], station, signal)
      .catch(() => { timetableMissing = true; return null; });
  };
  const ranked = await Promise.all(candidates.map(async (candidate) => {
    const { hike } = candidate;
    const geometry = hikeGeometry(hike.line);
    const trips: HikeSuggestion["travel"] = await Promise.all([travel(candidate, 0), travel(candidate, 1)]);
    const benches = benchesAlong(hike, geometry);
    const suggestion: HikeSuggestion = { ...publicFacts(hike), geometry, forecast: candidate.forecast, travel: trips, benches };
    return { suggestion, score: hikeScore(candidate.forecast, [trips[0]?.minutes ?? null, trips[1]?.minutes ?? null], benches.length / (hike.minutes / 60)) };
  }));
  const suggestions = ranked.sort((a, b) => b.score - a.score).map(({ suggestion }) => suggestion);
  return { query, suggestions, ...(timetableMissing ? { message: message("walks.together.result.noTimetable") } : {}) };
}
