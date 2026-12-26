import "server-only";
import { message } from "@/i18n/message";
import { addDays, bestDay, FORECAST_DAYS, hikeGeometry, hikeScore, inSeason, MEETING_TIME, suitsWalkers, type Hike, type HikeQuery, type HikeResult, type HikeSuggestion, type HikeTravel } from "@/features/hikes/model";
import hikes from "@/features/hikes/hikes.generated.json";
import { distanceMeters, swissWallTime, swissWallTimeToIso, type JourneyPoint } from "@/features/journey/model";
import { travelToHike } from "@/features/hikes/travel";
import { nearestStation } from "@/features/journey/provider";
import { benchesWithin } from "@/features/walks/provider";
import { benchVisits } from "@/features/walks/rest-stops";
import type { RestStop } from "@/features/walks/model";
import { getLocalForecast, type DailyForecast } from "@/integrations/weather/forecast";
import { loadWeatherGrid, sampleWeatherGrid } from "@/integrations/weather/repository";

const SUGGESTIONS = 5;
/** With fewer hikes within reach than this, look up the next ones too. */
const ENOUGH_SUGGESTIONS = 3;
const SNOW_LIMIT_METERS = .03;
const SNOW_MAXIMUM_AGE_MS = 24 * 3_600_000;
/** Below this, paths are walkable for most of the year if no snow data is available. */
const USUALLY_SNOW_FREE_ELEVATION = 800;
const BENCH_REACH_METERS = 30;
/** Hikes from almost the same place are not a real choice. */
const DISTINCT_START_METERS = 3000;

type Candidate = { hike: Hike; forecast: DailyForecast; score: number };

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
    const estimates: [number, number] = [estimatedMinutes(query.origins[0], hike), estimatedMinutes(query.origins[1], hike)];
    return Math.max(...estimates) <= query.maxTravelMinutes ? [{ hike, forecast, score: hikeScore(forecast, estimates) }] : [];
  }).sort((a, b) => b.score - a.score);
  const chosen: Candidate[] = [];
  for (const candidate of candidates) {
    if (chosen.length === SUGGESTIONS * 2) break;
    if (chosen.every(({ hike }) => distanceMeters(hike.start, candidate.hike.start) > DISTINCT_START_METERS)) chosen.push(candidate);
  }
  return chosen;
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
  /** Undefined means the timetable did not answer, null that there is no trip within the limit. */
  const travel = async (candidate: Candidate, person: 0 | 1): Promise<HikeTravel | null | undefined> => {
    const station = stations[person];
    if (!station) return station;
    try {
      const trip = await travelToHike(query.origins[person], station, candidate.hike.start, swissWallTimeToIso(`${candidate.forecast.date}T${MEETING_TIME}`)!, query.bufferMinutes, signal);
      return trip && trip.minutes <= query.maxTravelMinutes ? trip : null;
    } catch {
      timetableMissing = true;
      return undefined;
    }
  };
  const evaluate = async (candidate: Candidate) => {
    const { hike, forecast } = candidate;
    // The longer trip usually decides: ask for it first and spare the limited timetable the other.
    const farther = distanceMeters(query.origins[0], hike.start) > distanceMeters(query.origins[1], hike.start) ? 0 : 1;
    const longer = await travel(candidate, farther);
    if (longer === null) return [];
    const shorter = await travel(candidate, farther === 0 ? 1 : 0);
    if (shorter === null) return [];
    const [first, second] = farther === 0 ? [longer, shorter] : [shorter, longer];
    const geometry = hikeGeometry(hike.line);
    const benches = benchesAlong(hike, geometry);
    const suggestion: HikeSuggestion = { ...publicFacts(hike), geometry, forecast, travel: [first ?? null, second ?? null], benches };
    return [{ suggestion, score: hikeScore(forecast, [first?.minutes ?? null, second?.minutes ?? null], benches.length / (hike.minutes / 60)) }];
  };
  let ranked = (await Promise.all(candidates.slice(0, SUGGESTIONS).map(evaluate))).flat();
  if (ranked.length < ENOUGH_SUGGESTIONS) ranked = [...ranked, ...(await Promise.all(candidates.slice(SUGGESTIONS).map(evaluate))).flat()];
  if (!ranked.length) return { query, suggestions: [], message: message("walks.together.result.empty") };
  const suggestions = ranked.sort((a, b) => b.score - a.score).slice(0, SUGGESTIONS).map(({ suggestion }) => suggestion);
  return { query, suggestions, ...(timetableMissing ? { message: message("walks.together.result.noTimetable") } : {}) };
}
