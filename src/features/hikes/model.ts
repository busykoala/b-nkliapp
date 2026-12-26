import { swissWallTimeToIso } from "@/features/journey/model";
import type { JourneyOrigin, JourneyPoint, JourneyQuery, QuickLeg, QuickTrip } from "@/features/journey/model";
import type { RestStop } from "@/features/walks/model";
import type { DailyForecast } from "@/integrations/weather/forecast";
import type { UiMessage } from "@/i18n/message";

/** Longest walking time in minutes; each choice starts where the previous one ends. Regenerate the hikes after changing these limits. */
export const HIKE_DURATIONS = { short: [45, 120], medium: [120, 180], long: [180, 240] } as const;
/** Steepest 100 m of the route, in percent. */
export const HIKE_STEEPNESS = { gentle: 12, moderate: 20, steep: 35 } as const;
export const FORECAST_DAYS = 7;
/** Every half hour from 08:00 to 16:00, Swiss time. */
export const MEETING_TIMES = Array.from({ length: 17 }, (_, index) => `${String(8 + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);
/** Time to pack before leaving the house today. */
const PREPARATION_MINUTES = 15;
/** Time for lunch and benches before anyone travels home. */
const BREAK_MINUTES = 60;
const WINTER_MONTHS = [12, 1, 2, 3];
/** Longest trip either person accepts, door to meeting point. */
export const TRAVEL_LIMIT = { minimum: 30, maximum: 180, step: 15 } as const;

export type HikeStop = JourneyPoint & { stationId: string };
export type Hike = {
  id: string; name: string; winter: boolean; easy: boolean; dogs: boolean; distance: number; minutes: number; ascent: number;
  maxSlope: number; dropMeters: number; maxElevation: number; lakeShare: number; viewpoints: number; waterfalls: number;
  /** From 0 to 1: a long lake shore, viewpoints and waterfalls make a hike beautiful. */
  scenery: number; start: HikeStop; end: HikeStop; forecastPoint: string; url: string; line: string;
};
export type HikeSettings = {
  /** Swiss calendar day, or null for the day with the best weather. */
  date: string | null;
  meetingTime: string;
  duration: keyof typeof HIKE_DURATIONS;
  steepness: keyof typeof HIKE_STEEPNESS;
  avoidDrops: boolean;
  withDog: boolean;
  maxTravelMinutes: number;
  bufferMinutes: JourneyQuery["bufferMinutes"];
};
export type HikeQuery = HikeSettings & { origins: [JourneyOrigin, JourneyOrigin] };
/** Door to door, including the walk to or from the stop. Without legs it is close enough to walk. */
export type HikeTravel = QuickTrip & { minutes: number; walkMinutes: number };
export type HikeSuggestion = Pick<Hike, "id" | "name" | "winter" | "distance" | "minutes" | "ascent" | "maxSlope" | "lakeShare" | "viewpoints" | "waterfalls" | "start" | "end" | "url"> & {
  geometry: [number, number][]; meeting: string; forecast: DailyForecast; travel: [HikeTravel | null, HikeTravel | null]; benches: RestStop[];
};
export type HikeResult = { query: HikeQuery; suggestions: HikeSuggestion[]; message?: UiMessage };
export type HikeDraft = { second: JourneyOrigin | null; settings: HikeSettings; result: HikeResult | null; selected: string; dirty: boolean };

export const NEW_HIKE_DRAFT: HikeDraft = {
  second: null, settings: { date: null, meetingTime: "10:30", duration: "short", steepness: "moderate", avoidDrops: false, withDog: false, maxTravelMinutes: 120, bufferMinutes: 6 }, result: null, selected: "", dirty: false,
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
    && (!settings.avoidDrops || (hike.easy && hike.dropMeters === 0))
    && (!settings.withDog || hike.dogs);
}

/** Winter trails are only prepared in winter; other routes need a path without snow. */
export function inSeason(hike: Hike, date: string, snowFree: boolean) {
  return hike.winter ? WINTER_MONTHS.includes(Number(date.slice(5, 7))) : snowFree;
}

/** Pleasant between 10 and 22 °C. Heat weighs more than cold, which clothes can fix. */
function temperaturePenalty(degrees: number | null) {
  if (degrees === null) return 0;
  return degrees < 10 ? Math.min(.3, (10 - degrees) * .02) : Math.min(.5, Math.max(0, degrees - 22) * .05);
}

export function weatherScore(forecast: DailyForecast) {
  const sky = { clear: 1, "partly-cloudy": .8, cloudy: .5, overcast: .4, rain: .1, mixed: .05, snow: .1, unknown: 0 }[forecast.condition];
  const wet = Math.min(.4, forecast.precipitationMm / 10);
  return Math.max(0, sky - wet - temperaturePenalty(forecast.temperatureMax));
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

export function hikeScore(forecast: DailyForecast, travelMinutes: [number | null, number | null], scenery = 0, benchesPerHour = 0, comfortable = true) {
  // Rushing for a train spoils a short trip as much as a long one.
  return .5 * weatherScore(forecast) + (comfortable ? .25 : .125) * travelScore(travelMinutes) + .15 * scenery + .1 * Math.min(1, benchesPerHour / 6);
}

/** Places benches on a small drawn trail; close neighbours share one picture. */
export function benchSlots(benches: RestStop[], hikeMinutes: number, slots: number): number[] {
  return [...new Set(benches.map((stop) => Math.min(slots - 1, Math.floor(stop.routeSeconds / (hikeMinutes * 60) * slots))))].sort((a, b) => a - b);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export function weekdayKey(date: string) {
  return `walks.together.weekdays.${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}` as const;
}

/** The hike shown on the map, if two people are planning one. */
export function selectedHike(draft: { together?: HikeDraft | null } | null): HikeSuggestion | null {
  const hike = draft?.together;
  return hike?.result?.suggestions.find(({ id }) => id === hike.selected) ?? null;
}

export function addDays(date: string, days: number) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function transferMinutes(legs: QuickLeg[]) {
  return legs.slice(1).map((leg, index) => Math.floor((Date.parse(leg.departure) - Date.parse(legs[index].arrival)) / 60_000));
}

export function addMinutes(iso: string, minutes: number) {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

/** When everyone has walked, eaten and rested. */
export function homewardTime(hike: Pick<HikeSuggestion, "meeting" | "minutes">) {
  return addMinutes(hike.meeting, hike.minutes + BREAK_MINUTES);
}

export type TravelTiming = { time: string; arriveBy: boolean; leaveAfter: string };
/** Arrive for the chosen meeting time, or leave as soon as possible when it is too late for that today. */
export function travelTiming(date: string, now: string, { meetingTime, maxTravelMinutes }: Pick<HikeSettings, "meetingTime" | "maxTravelMinutes">): TravelTiming {
  const wanted = swissWallTimeToIso(`${date}T${meetingTime}`)!, ready = addMinutes(now, PREPARATION_MINUTES);
  return addMinutes(ready, maxTravelMinutes) <= wanted ? { time: wanted, arriveBy: true, leaveAfter: ready } : { time: ready, arriveBy: false, leaveAfter: ready };
}

/** The first round five minutes at which everyone has arrived. */
export function meetingAfter(arrivals: string[]) {
  const step = 5 * 60_000;
  return new Date(Math.ceil(Math.max(...arrivals.map((arrival) => Date.parse(arrival))) / step) * step).toISOString();
}

/** The most comfortable trip in time for the meeting, without waiting there longer than needed. */
export function tripInTime(trips: HikeTravel[], meeting: string): HikeTravel | null {
  const [trip] = trips.filter(({ arrival }) => arrival <= meeting)
    .sort((a, b) => Number(b.comfortable) - Number(a.comfortable) || Date.parse(b.departure) - Date.parse(a.departure));
  if (!trip) return null;
  return trip.legs.length ? trip : { ...trip, departure: addMinutes(meeting, -trip.minutes), arrival: meeting };
}

/** Trails from OpenStreetMap have no page at SchweizMobil. */
export function isLocalTrail({ id }: Pick<Hike, "id">) {
  return id.startsWith("osm-");
}

export function hikeDuration(minutes: number) {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}
