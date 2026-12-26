import { swissWallTimeToIso } from "@/features/journey/model";
import type { JourneyOrigin, JourneyPoint, JourneyQuery, QuickLeg, QuickTrip } from "@/features/journey/model";
import type { RestStop } from "@/features/walks/model";
import type { DailyForecast } from "@/integrations/weather/forecast";
import type { UiMessage } from "@/i18n/message";

/** Longest published walking time in minutes; each choice starts where the previous one ends. */
export const HIKE_DURATIONS = { short: [45, 120], medium: [120, 180], long: [180, 240] } as const;
/** Steepest 100 m of the route, in percent. */
export const HIKE_STEEPNESS = { gentle: 12, moderate: 20, steep: 35 } as const;
export const FORECAST_DAYS = 7;
export const MEETING_TIME = "10:30";
/** Time for lunch and benches before anyone travels home. */
const BREAK_MINUTES = 60;
const WINTER_MONTHS = [12, 1, 2, 3];
/** Longest trip either person accepts, door to meeting point. */
export const TRAVEL_LIMIT = { minimum: 30, maximum: 180, step: 15 } as const;

export type HikeStop = JourneyPoint & { stationId: string };
export type Hike = {
  id: string; name: string; winter: boolean; easy: boolean; distance: number; minutes: number; ascent: number;
  maxSlope: number; dropMeters: number; maxElevation: number; start: HikeStop; end: HikeStop; forecastPoint: string; url: string; line: string;
};
export type HikeSettings = {
  /** Swiss calendar day, or null for the day with the best weather. */
  date: string | null;
  duration: keyof typeof HIKE_DURATIONS;
  steepness: keyof typeof HIKE_STEEPNESS;
  avoidDrops: boolean;
  maxTravelMinutes: number;
  bufferMinutes: JourneyQuery["bufferMinutes"];
};
export type HikeQuery = HikeSettings & { origins: [JourneyOrigin, JourneyOrigin] };
/** Door to door, including the walk to or from the stop. Without legs it is close enough to walk. */
export type HikeTravel = QuickTrip & { minutes: number; walkMinutes: number };
export type HikeSuggestion = Pick<Hike, "id" | "name" | "winter" | "distance" | "minutes" | "ascent" | "maxSlope" | "start" | "end" | "url"> & {
  geometry: [number, number][]; forecast: DailyForecast; travel: [HikeTravel | null, HikeTravel | null]; benches: RestStop[];
};
export type HikeResult = { query: HikeQuery; suggestions: HikeSuggestion[]; message?: UiMessage };
export type HikeDraft = { second: JourneyOrigin | null; settings: HikeSettings; result: HikeResult | null; selected: string; dirty: boolean };

export const NEW_HIKE_DRAFT: HikeDraft = {
  second: null, settings: { date: null, duration: "short", steepness: "moderate", avoidDrops: false, maxTravelMinutes: 120, bufferMinutes: 6 }, result: null, selected: "", dirty: false,
};

export function hikeGeometry(line: string): [number, number][] {
  return line.split(" ").map((pair) => {
    const [longitude, latitude] = pair.split(",").map(Number);
    return [longitude, latitude];
  });
}

export function suitsWalkers(hike: Hike, settings: HikeSettings) {
  const [shortest, longest] = HIKE_DURATIONS[settings.duration];
  return hike.minutes >= shortest && hike.minutes <= longest
    && hike.maxSlope <= HIKE_STEEPNESS[settings.steepness]
    && (!settings.avoidDrops || (hike.easy && hike.dropMeters === 0));
}

/** Winter trails are only prepared in winter; other routes need a path without snow. */
export function inSeason(hike: Hike, date: string, snowFree: boolean) {
  return hike.winter ? WINTER_MONTHS.includes(Number(date.slice(5, 7))) : snowFree;
}

export function weatherScore(forecast: DailyForecast) {
  const sky = { clear: 1, "partly-cloudy": .8, cloudy: .5, overcast: .4, rain: .1, mixed: .05, snow: .1, unknown: 0 }[forecast.condition];
  const wet = Math.min(.4, forecast.precipitationMm / 10);
  const hot = forecast.temperatureMax !== null && forecast.temperatureMax >= 28 ? .3 : 0;
  return Math.max(0, sky - wet - hot);
}

export function bestDay(days: DailyForecast[]) {
  return days.reduce<DailyForecast | null>((best, day) => !best || weatherScore(day) > weatherScore(best) ? day : best, null);
}

/** The person with the longer trip decides, so neither carries the other's convenience. */
export function travelScore(minutes: [number | null, number | null]) {
  const [first, second] = minutes;
  if (first === null || second === null) return 0;
  return Math.max(0, 1 - Math.max(first, second) / TRAVEL_LIMIT.maximum);
}

export function hikeScore(forecast: DailyForecast, travelMinutes: [number | null, number | null], benchesPerHour = 0) {
  return .6 * weatherScore(forecast) + .3 * travelScore(travelMinutes) + .1 * Math.min(1, benchesPerHour / 6);
}

/** Places benches on a small drawn trail; close neighbours share one picture. */
export function benchSlots(benches: RestStop[], hikeMinutes: number, slots: number): number[] {
  return [...new Set(benches.map((stop) => Math.min(slots - 1, Math.floor(stop.routeSeconds / (hikeMinutes * 60) * slots))))].sort((a, b) => a - b);
}

export function addDays(date: string, days: number) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function transferMinutes(legs: QuickLeg[]) {
  return legs.slice(1).map((leg, index) => Math.floor((Date.parse(leg.departure) - Date.parse(legs[index].arrival)) / 60_000));
}

/** When everyone has walked, eaten and rested. */
export function homewardTime(date: string, hikeMinutes: number) {
  return new Date(Date.parse(swissWallTimeToIso(`${date}T${MEETING_TIME}`)!) + (hikeMinutes + BREAK_MINUTES) * 60_000).toISOString();
}

export function hikeDuration(minutes: number) {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}
