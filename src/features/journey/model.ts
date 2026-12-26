import type { UiMessage } from "@/i18n/message";
/** Serializable journey model and pure calculations. No provider or database imports. */
export type JourneyPoint = { label: string; labelKind?: "location" | "station" | "bench" | "waypoint"; latitude: number; longitude: number; stationId?: string; platform?: string };
export type JourneyOrigin = JourneyPoint & { kind: "location" | "address" | "station" };
export type ReturnJourney = { origin: JourneyOrigin; destination: JourneyPoint; time: string; };
export type JourneyQuery = {
  benchId?: string; destination?: JourneyPoint; origin: JourneyOrigin; mode: "transit" | "walk";
  time: string; arriveBy: boolean; speedKmh: 3 | 4.2 | 5.4; bufferMinutes: (typeof TRANSFER_BUFFERS)[number];
};
export type TransferTone = "plenty" | "fits" | "tight" | "insufficient" | "unknown";
export type TransferAssessment = {
  availableSeconds: number; requiredSeconds: number | null; slackSeconds: number | null;
  walkingSeconds: number | null; officialMinimumSeconds: number | null;
  bufferMinutes: number; tone: TransferTone; evidence: "official" | "walk" | "unknown"; guaranteed: boolean; staySeated: boolean;
};
export type RouteAccessibility = {
  steps: "present" | "none" | "unknown";
  stepsDistanceMeters: number;
  maximumSlopePercent: number | null;
  surfaces: string[];
};
export type JourneyLeg = {
  id: string; mode: "walk" | "rail" | "bus" | "tram" | "metro" | "ferry" | "funicular" | "cable-car";
  from: JourneyPoint; to: JourneyPoint; departure: string; arrival: string;
  scheduledDeparture?: string; scheduledArrival?: string; predicted: boolean;
  line?: string; direction?: string; distanceMeters?: number; durationSeconds: number;
  geometry: [number, number][]; geometryQuality: "routed" | "schematic" | "missing";
  warnings: UiMessage[]; accessibility?: RouteAccessibility; platformChanges?: UiMessage[]; transfer?: TransferAssessment;
};
export type JourneyOption = {
  id: string; legs: JourneyLeg[]; departure: string; arrival: string; durationSeconds: number;
  walkingSeconds: number; changes: number; complete: boolean; feasible: boolean; warnings: UiMessage[];
};
export type JourneyResult = { options: JourneyOption[]; fetchedAt: string; feedUpdatedAt: string | null; message?: UiMessage; partial: boolean };
/** A timetable trip without checked walks, for comparing and showing at a glance. */
export type QuickLeg = { line: string; direction: string | null; from: JourneyPoint; to: JourneyPoint; departure: string; arrival: string };
export type QuickTrip = { departure: string; arrival: string; legs: QuickLeg[]; comfortable: boolean };
export type TransferRule = { type: number; minimumSeconds: number | null; source: "official" };
/** Extra minutes on top of the time a transfer needs. */
export const TRANSFER_BUFFERS = [0, 3, 6, 10] as const;
export const PACE_OPTIONS = [{ speed: 3, key: "leisurely" }, { speed: 4.2, key: "normal" }, { speed: 5.4, key: "brisk" }] as const;

export function walkingSeconds(meters: number, speedKmh: number) { return Math.ceil(meters * 3.6 / speedKmh - 1e-9); }
export function distanceMeters(a: JourneyPoint, b: JourneyPoint) {
  const rad = Math.PI / 180;
  const x = Math.sin((b.latitude - a.latitude) * rad / 2) ** 2
    + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((b.longitude - a.longitude) * rad / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, x)));
}
/** Paths are longer than the straight line between two places. */
export function estimatedWalkSeconds(from: JourneyPoint, to: JourneyPoint, speedKmh: number) { return walkingSeconds(distanceMeters(from, to) * 1.3, speedKmh); }
export function hasEnoughTime(transfer: TransferAssessment) { return transfer.tone === "fits" || transfer.tone === "plenty"; }
export function assessTransfer(availableSeconds: number, walkSeconds: number | null, rule: TransferRule | null, bufferMinutes: number): TransferAssessment {
  const staySeated = rule?.type === 4;
  const minimum = rule?.minimumSeconds ?? null;
  const requiredSeconds = staySeated ? 0 : walkSeconds === null && minimum === null ? null : Math.max(walkSeconds ?? 0, minimum ?? 0);
  const slackSeconds = requiredSeconds === null ? null : availableSeconds - requiredSeconds;
  const extra = (slackSeconds ?? 0) - (staySeated ? 0 : bufferMinutes * 60);
  const tone: TransferTone = rule?.type === 3 ? "insufficient" : slackSeconds === null ? "unknown" : slackSeconds < 0 ? "insufficient" : extra < 0 ? "tight" : extra >= 300 ? "plenty" : "fits";
  return { availableSeconds, requiredSeconds, slackSeconds, walkingSeconds: walkSeconds, officialMinimumSeconds: minimum, bufferMinutes, tone,
    evidence: rule?.source ?? (walkSeconds !== null ? "walk" : "unknown"),
    guaranteed: rule?.type === 1, staySeated };
}
export function summarizeJourney(id: string, legs: JourneyLeg[], warnings: UiMessage[] = []): JourneyOption {
  const departure = legs[0]?.departure ?? "";
  const arrival = legs.at(-1)?.arrival ?? "";
  const vehicles = legs.filter((leg) => leg.mode !== "walk");
  return { id, legs, departure, arrival, durationSeconds: Math.max(0, (Date.parse(arrival) - Date.parse(departure)) / 1000),
    walkingSeconds: legs.filter((leg) => leg.mode === "walk").reduce((sum, leg) => sum + leg.durationSeconds, 0),
    changes: Math.max(0, vehicles.length - 1 - vehicles.filter((leg) => leg.transfer?.staySeated).length),
    complete: legs.every((leg) => leg.geometryQuality !== "missing" && !leg.warnings.length),
    feasible: legs.every((leg) => !leg.transfer || hasEnoughTime(leg.transfer)), warnings };
}
export function journeyClock(iso: string) { return new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)); }
export function journeyMinutes(seconds: number) { return `${Math.ceil(seconds / 60)} min`; }
/** datetime-local inputs are Swiss wall time, independent of the browser's zone. */
export function swissWallTime(iso: string) {
  const parts = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  return parts.replace(" ", "T");
}
export function swissDay(iso: string) { return swissWallTime(iso).slice(0, 10); }
export function swissWallTimeToIso(wall: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wall)) return null;
  // Prefer the first occurrence during the autumn clock change; reject spring gaps.
  for (const offset of ["+02:00", "+01:00"]) {
    const date = new Date(`${wall}:00${offset}`);
    if (Number.isFinite(date.getTime()) && swissWallTime(date.toISOString()) === wall) return date.toISOString();
  }
  return null;
}

export function addDays(date: string, days: number) {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export function weekdayKey(date: string) {
  return `walks.hike.weekdays.${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}` as const;
}

/** Every half hour from the first to the last full hour. */
export function halfHours(first: number, last: number) {
  return Array.from({ length: (last - first) * 2 + 1 }, (_, index) => `${String(first + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`);
}
