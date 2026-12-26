import type { UiMessage } from "@/i18n/message";
import { distanceMeters, type JourneyPoint, type RouteAccessibility } from "@/features/journey/model";

export type WalkPath = {
  geometry: [number, number][]; distance: number; ascent: number;
  /** GraphHopper's slope-aware time at the profile's reference pace of 5 km/h. */
  referenceSeconds: number; warnings: UiMessage[];
  instructions: {
    sign?: number; street_name?: string; street_ref?: string; street_destination?: string;
    street_destination_ref?: string; exit_number?: number; ferry?: string;
    distance: number; interval: [number, number];
  }[];
  details: Record<string, [number, number, string | number | null][]>;
  accessibility?: RouteAccessibility;
};

function detailDistance(path: Pick<WalkPath, "geometry">, from: number, to: number) {
  let distance = 0;
  for (let index = Math.max(1, from + 1); index <= Math.min(to, path.geometry.length - 1); index++) {
    distance += distanceMeters(routePoint(path.geometry[index - 1]), routePoint(path.geometry[index]));
  }
  return distance;
}

export function routeAccessibility(path: Pick<WalkPath, "geometry" | "details">): RouteAccessibility {
  const roadClass = path.details.road_class;
  const stepsSegments = roadClass?.filter(([, , value]) => String(value).toLowerCase() === "steps") ?? [];
  const slopes = (path.details.average_slope ?? []).flatMap(([, , value]) => typeof value === "number" && Number.isFinite(value) ? [Math.abs(value)] : []);
  const surfaces = [...new Set((path.details.surface ?? []).flatMap(([, , value]) => typeof value === "string" && value && value !== "missing" ? value.split(";").map((part) => part.trim()).filter(Boolean) : []))].slice(0, 3);
  return {
    steps: !roadClass?.length ? "unknown" : stepsSegments.length ? "present" : "none",
    stepsDistanceMeters: Math.round(stepsSegments.reduce((sum, [from, to]) => sum + detailDistance(path, from, to), 0)),
    maximumSlopePercent: slopes.length ? Math.round(Math.max(...slopes) * 10) / 10 : null,
    surfaces,
  };
}
/** What the timing of a route depends on. */
export type TimedPath = Pick<WalkPath, "geometry" | "referenceSeconds" | "details">;
export function pathSeconds(path: Pick<TimedPath, "referenceSeconds">, speed: number) { return Math.ceil(path.referenceSeconds * 5 / speed - 1e-9); }
/** Cumulative slope-aware times, using path-detail intervals rather than vertex count. */
export function pathTimes(path: TimedPath, speed: number): number[] {
  const distances = [0];
  for (let i = 1; i < path.geometry.length; i++) distances.push(distances[i - 1] + distanceMeters(routePoint(path.geometry[i - 1]), routePoint(path.geometry[i])));
  const total = distances.at(-1) ?? 0;
  const seconds = distances.map((d, i) => i ? pathSeconds(path, speed) * (d - distances[i - 1]) / Math.max(1, total) : 0);
  for (const [from, to, time] of path.details.time ?? []) {
    if (typeof time !== "number" || time < 0 || to >= distances.length || from >= to) continue;
    const length = distances[to] - distances[from];
    if (!length) continue;
    for (let i = from + 1; i <= to; i++) seconds[i] = time / 1000 * 5 / speed * (distances[i] - distances[i - 1]) / length;
  }
  const sum = seconds.reduce((a, b) => a + b, 0), scale = sum > 0 ? pathSeconds(path, speed) / sum : 1;
  const cumulative = [0];
  for (let i = 1; i < seconds.length; i++) cumulative.push(cumulative[i - 1] + seconds[i] * scale);
  return cumulative;
}
export function routePoint(coordinate: number[]): JourneyPoint {
  return { label: "waypoint", labelKind: "waypoint", longitude: coordinate[0], latitude: coordinate[1] };
}
export function nearestRoutePoint(path: WalkPath, point: JourneyPoint) {
  let index = 0, distance = Infinity;
  path.geometry.forEach((p, i) => { const d = distanceMeters(routePoint(p), point); if (d < distance) { index = i; distance = d; } });
  return { index, distance, point: routePoint(path.geometry[index]) };
}
export function routeBounds(geometry: [number, number][], margin: number) {
  const longitudes = geometry.map(([longitude]) => longitude), latitudes = geometry.map(([, latitude]) => latitude);
  return { south: Math.min(...latitudes) - margin, north: Math.max(...latitudes) + margin, west: Math.min(...longitudes) - margin, east: Math.max(...longitudes) + margin };
}
/** Undirected segment cells: repeated return sections must not count as variety. */
export function routeCells(path: WalkPath): Set<string> {
  const cells = new Set<string>();
  for (let i = 1; i < path.geometry.length; i++) {
    const a = path.geometry[i - 1], b = path.geometry[i];
    const n = Math.max(1, Math.ceil(distanceMeters(routePoint(a), routePoint(b)) / 25));
    for (let j = 0; j < n; j++) cells.add(`${Math.round((a[0] + (b[0] - a[0]) * j / n) * 2500)},${Math.round((a[1] + (b[1] - a[1]) * j / n) * 4000)}`);
  }
  return cells;
}
export function routeOverlap(a: Set<string>, b: Set<string>) {
  return [...a].filter((cell) => b.has(cell)).length / Math.max(1, Math.min(a.size, b.size));
}
