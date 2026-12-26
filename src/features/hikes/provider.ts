import "server-only";
import * as SunCalc from "suncalc";
import { message } from "@/i18n/message";
import { addMinutes, bestDay, FORECAST_DAYS, hikeGeometry, hikeScore, inSeason, meetingAfter, suitsWalkers, travelTiming, tripInTime, type Hike, type HikeQuery, type HikeResult, type HikeSuggestion, type HikeTravel, type TravelTiming } from "@/features/hikes/model";
import hikes from "@/features/hikes/hikes.generated.json";
import { addDays, distanceMeters, swissDay, type JourneyPoint } from "@/features/journey/model";
import { tripsToHike } from "@/features/hikes/travel";
import { nearestStation } from "@/features/journey/provider";
import { routeBounds } from "@/features/routing/walking";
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
const DAYLIGHT_RESERVE_MINUTES = 30;
/** Hikes from almost the same place are not a real choice. */
const DISTINCT_START_METERS = 3000;

type Candidate = { hike: Hike; forecast: DailyForecast; estimates: number[]; timing: TravelTiming; score: number };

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
    const estimates = query.origins.map((origin) => estimatedMinutes(origin, hike));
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

function benchesAlong(hike: Hike, geometry: [number, number][]): RestStop[] {
  const benches = benchesWithin(routeBounds(geometry, .0005), 20_000);
  const path = { geometry, referenceSeconds: hike.minutes * 60, details: {} };
  const seen = new Set<string>();
  return benchVisits(path, benches, 5, BENCH_REACH_METERS).filter(({ bench: { id } }) => !seen.has(id) && seen.add(id))
    .map(({ bench, routeSeconds }) => ({ bench, routeSeconds }));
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
    return { query, fetchedAt: now, suggestions: [], message: message("walks.hike.result.noForecast") };
  }
  const nothingFound = message(query.date === today ? "walks.hike.result.emptyToday" : "walks.hike.result.empty");
  const candidates = shortlist(query, now, forecasts);
  if (!candidates.length) return { query, fetchedAt: now, suggestions: [], message: nothingFound };

  const signal = AbortSignal.timeout(15_000);
  const stations = await Promise.all(query.origins.map((origin) => nearestStation(origin, signal).catch(() => undefined)));
  let timetableMissing = stations.includes(undefined);
  /** Undefined means the timetable did not answer. */
  const tripsFor = async (hike: Hike, person: number, timing: TravelTiming): Promise<HikeTravel[] | undefined> => {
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
    const [farther, nearer] = estimates.map((_, person) => person).sort((a, b) => estimates[b] - estimates[a]);
    const longer = await tripsFor(hike, farther, timing);
    if (longer?.length === 0) return [];
    let meeting = timing.arriveBy ? timing.time : meetingAfter([longer?.[0].arrival ?? addMinutes(timing.time, estimates[farther])]);
    const trips = query.origins.map(() => longer);
    if (nearer !== undefined) {
      let shorter = await tripsFor(hike, nearer, { ...timing, time: meeting, arriveBy: true });
      if (shorter?.length === 0 && !timing.arriveBy) {
        shorter = await tripsFor(hike, nearer, timing);
        if (shorter?.length) meeting = meetingAfter([meeting, shorter[0].arrival]);
      }
      if (shorter?.length === 0) return [];
      trips[nearer] = shorter;
    }
    if (!endsInDaylight(hike, forecast.date, meeting)) return [];
    const travel = trips.map((options) => options ? tripInTime(options, meeting) : null);
    const geometry = hikeGeometry(hike.line);
    const benches = benchesAlong(hike, geometry);
    const suggestion: HikeSuggestion = { ...publicFacts(hike), geometry, meeting, forecast, travel, benches };
    return [{ suggestion, score: hikeScore(forecast, travel.map((trip) => trip?.minutes ?? null), hike.scenery, benches.length / (hike.minutes / 60), travel.every((trip) => trip?.comfortable !== false)) }];
  };
  let ranked = (await Promise.all(candidates.slice(0, SUGGESTIONS).map(evaluate))).flat();
  if (ranked.length < SUGGESTIONS) ranked = [...ranked, ...(await Promise.all(candidates.slice(SUGGESTIONS).map(evaluate))).flat()];
  if (!ranked.length) return { query, fetchedAt: now, suggestions: [], message: nothingFound };
  const suggestions = ranked.sort((a, b) => b.score - a.score).slice(0, SUGGESTIONS).map(({ suggestion }) => suggestion);
  return { query, fetchedAt: now, suggestions, ...(timetableMissing ? { message: message("walks.hike.result.noTimetable") } : {}) };
}
