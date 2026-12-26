import "server-only";
import * as SunCalc from "suncalc";
import { message } from "@/i18n/message";
import { addDays, addMinutes, bestDay, FORECAST_DAYS, hikeGeometry, hikeScore, inSeason, meetingAfter, suitsWalkers, travelTiming, tripInTime, type Hike, type HikeQuery, type HikeResult, type HikeSuggestion, type HikeTravel, type TravelTiming } from "@/features/hikes/model";
import hikes from "@/features/hikes/hikes.generated.json";
import { distanceMeters, swissDay, type JourneyPoint } from "@/features/journey/model";
import { tripsToHike } from "@/features/hikes/travel";
import type { FoodPlace } from "@/features/food/model";
import { openingOn } from "@/features/food/opening";
import { foodPlacesWithin } from "@/features/food/repository";
import { nearestStation } from "@/features/journey/provider";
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
const FOOD_REACH_METERS = 200;
const DAYLIGHT_RESERVE_MINUTES = 30;
/** Hikes from almost the same place are not a real choice. */
const DISTINCT_START_METERS = 3000;

type Candidate = { hike: Hike; forecast: DailyForecast; estimates: [number, number]; timing: TravelTiming; score: number };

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

/** Everyone should be off the path before it gets dark. */
function endsInDaylight(hike: Hike, date: string, meeting: string) {
  const { sunset } = SunCalc.getTimes(new Date(`${date}T12:00:00Z`), hike.start.latitude, hike.start.longitude);
  return sunset !== null && Date.parse(addMinutes(meeting, hike.minutes + DAYLIGHT_RESERVE_MINUTES)) <= sunset.getTime();
}

function shortlist(query: HikeQuery, now: string, forecasts: Awaited<ReturnType<typeof getLocalForecast>>): Candidate[] {
  const tomorrow = addDays(swissDay(now), 1);
  const lastDay = addDays(tomorrow, FORECAST_DAYS - 1);
  const snowFree = snowCheck();
  const candidates = (hikes as unknown as Hike[]).filter((hike) => suitsWalkers(hike, query)).flatMap((hike) => {
    const days = (forecasts.get(hike.forecastPoint) ?? []).filter(({ date }) => (query.date ? date === query.date : date >= tomorrow && date <= lastDay));
    const walkable = !hike.winter && days.length > 0 && snowFree(hike);
    const forecast = bestDay(days.filter(({ date }) => inSeason(hike, date, walkable)));
    if (!forecast) return [];
    const estimates: [number, number] = [estimatedMinutes(query.origins[0], hike), estimatedMinutes(query.origins[1], hike)];
    const longest = Math.max(...estimates);
    if (longest > query.maxTravelMinutes) return [];
    const timing = travelTiming(forecast.date, now, query);
    if (!endsInDaylight(hike, forecast.date, timing.arriveBy ? timing.time : addMinutes(timing.time, longest))) return [];
    return [{ hike, forecast, estimates, timing, score: hikeScore(forecast, estimates, hike.scenery) }];
  }).sort((a, b) => b.score - a.score);
  const chosen: Candidate[] = [];
  for (const candidate of candidates) {
    if (chosen.length === SUGGESTIONS * 2) break;
    if (chosen.every(({ hike }) => distanceMeters(hike.start, candidate.hike.start) > DISTINCT_START_METERS)) chosen.push(candidate);
  }
  return chosen;
}

function boundsAround(geometry: [number, number][], margin: number) {
  const longitudes = geometry.map(([longitude]) => longitude), latitudes = geometry.map(([, latitude]) => latitude);
  return { south: Math.min(...latitudes) - margin, north: Math.max(...latitudes) + margin, west: Math.min(...longitudes) - margin, east: Math.max(...longitudes) + margin };
}

/** Places near the path in walking order, each at its first visit. */
function firstVisits<T extends { id: string; latitude: number; longitude: number }>(hike: Hike, geometry: [number, number][], places: T[], reach: number) {
  const path = { geometry, distance: hike.distance, ascent: hike.ascent, referenceSeconds: hike.minutes * 60, warnings: [], instructions: [], details: {} };
  const seen = new Set<string>();
  return benchVisits(path, places, 5, reach).filter(({ bench: { id } }) => !seen.has(id) && seen.add(id));
}

function benchesAlong(hike: Hike, geometry: [number, number][]): RestStop[] {
  const benches = benchesWithin(boundsAround(geometry, .0005), 20_000);
  return firstVisits(hike, geometry, benches, BENCH_REACH_METERS).map(({ bench, routeSeconds }) => ({ bench, routeSeconds }));
}

/** Places to eat within a short detour, evaluated for the day of the hike. */
export function foodAlongHike(id: string, date: string): FoodPlace[] {
  const hike = (hikes as unknown as Hike[]).find((candidate) => candidate.id === id);
  if (!hike) throw new Error("Unknown hike");
  const geometry = hikeGeometry(hike.line);
  return firstVisits(hike, geometry, foodPlacesWithin(boundsAround(geometry, .003)), FOOD_REACH_METERS)
    .map(({ bench: { openingHours, ...place } }) => ({ ...place, opening: openingOn(openingHours, date, place) }));
}

function publicFacts({ id, name, winter, distance, minutes, ascent, maxSlope, lakeShare, viewpoints, waterfalls, start, end, url }: Hike) {
  return { id, name, winter, distance, minutes, ascent, maxSlope, lakeShare, viewpoints, waterfalls, start, end, url };
}

export async function discoverHikes(input: HikeQuery): Promise<HikeResult> {
  const now = new Date().toISOString(), today = swissDay(now);
  // A day chosen in an earlier visit may have passed.
  const query = { ...input, date: input.date && input.date >= today ? input.date : null };
  let forecasts;
  try { forecasts = await getLocalForecast(); }
  catch (error) {
    console.error("hike-forecast", error);
    return { query, suggestions: [], message: message("walks.together.result.noForecast") };
  }
  const nothingFound = message(query.date === today ? "walks.together.result.emptyToday" : "walks.together.result.empty");
  const candidates = shortlist(query, now, forecasts);
  if (!candidates.length) return { query, suggestions: [], message: nothingFound };

  const signal = AbortSignal.timeout(15_000);
  const stations = await Promise.all(query.origins.map((origin) => nearestStation(origin, signal).catch(() => undefined)));
  let timetableMissing = stations.includes(undefined);
  /** Undefined means the timetable did not answer. */
  const tripsFor = async (hike: Hike, person: 0 | 1, timing: TravelTiming): Promise<HikeTravel[] | undefined> => {
    const station = stations[person];
    if (!station) return station === null ? [] : undefined;
    try {
      return await tripsToHike(query.origins[person], station, hike.start, { ...query, ...timing }, signal);
    } catch {
      timetableMissing = true;
      return undefined;
    }
  };
  const evaluate = async (candidate: Candidate) => {
    const { hike, forecast, estimates, timing } = candidate;
    // The longer trip usually decides: ask for it first and spare the limited timetable the other.
    const farther = estimates[0] > estimates[1] ? 0 : 1;
    const nearer = farther === 0 ? 1 : 0;
    const longer = await tripsFor(hike, farther, timing);
    if (longer?.length === 0) return [];
    let meeting = timing.arriveBy ? timing.time : meetingAfter([longer?.[0].arrival ?? addMinutes(timing.time, estimates[farther])]);
    let shorter = await tripsFor(hike, nearer, { ...timing, time: meeting, arriveBy: true });
    if (shorter?.length === 0 && !timing.arriveBy) {
      shorter = await tripsFor(hike, nearer, timing);
      if (shorter?.length) meeting = meetingAfter([meeting, shorter[0].arrival]);
    }
    if (shorter?.length === 0) return [];
    const trips = farther === 0 ? [longer, shorter] : [shorter, longer];
    if (!endsInDaylight(hike, forecast.date, meeting)) return [];
    const [first, second] = trips.map((options) => options && tripInTime(options, meeting));
    const geometry = hikeGeometry(hike.line);
    const benches = benchesAlong(hike, geometry);
    const suggestion: HikeSuggestion = { ...publicFacts(hike), geometry, meeting, forecast, travel: [first ?? null, second ?? null], benches };
    return [{ suggestion, score: hikeScore(forecast, [first?.minutes ?? null, second?.minutes ?? null], hike.scenery, benches.length / (hike.minutes / 60), [first, second].every((trip) => trip?.comfortable !== false)) }];
  };
  let ranked = (await Promise.all(candidates.slice(0, SUGGESTIONS).map(evaluate))).flat();
  if (ranked.length < SUGGESTIONS) ranked = [...ranked, ...(await Promise.all(candidates.slice(SUGGESTIONS).map(evaluate))).flat()];
  if (!ranked.length) return { query, suggestions: [], message: nothingFound };
  const suggestions = ranked.sort((a, b) => b.score - a.score).slice(0, SUGGESTIONS).map(({ suggestion }) => suggestion);
  return { query, suggestions, ...(timetableMissing ? { message: message("walks.together.result.noTimetable") } : {}) };
}
