import "server-only";
import { message } from "@/i18n/message";
import { sqlite } from "@/db/client";
import { distanceMeters } from "@/features/journey/model";
import { routeWalk, type WalkRequest } from "@/features/routing/walking-provider";
import { nearestRoutePoint, pathSeconds, routeCells, routeOverlap, routePoint, type WalkPath } from "@/features/routing/walking";
import { restCoverage, restWaypoints } from "@/features/walks/rest-stops";
import { evaluateRoute } from "@/features/walks/evidence";
import { landscapeScore, verifiedExtras, type WalkBench, type WalkQuery, type WalkResult, type WalkSuggestion } from "@/features/walks/model";

type Bounds = { south: number; north: number; west: number; east: number };

/** Active benches inside the bounds, closest to their centre first. */
export function benchesWithin({ south, north, west, east }: Bounds, limit: number): WalkBench[] {
  const rows = sqlite.prepare(`SELECT b.id,b.name,b.latitude,b.longitude,e.waterfront,e.view_score,e.view_confidence
    FROM bench_spatial_index s JOIN benches b ON b.row_id=s.row_id LEFT JOIN bench_enrichments e ON e.bench_row_id=b.row_id
    WHERE s.min_latitude<=? AND s.max_latitude>=? AND s.min_longitude<=? AND s.max_longitude>=? AND b.active=1
    ORDER BY abs(b.latitude-?)+abs(b.longitude-?)*.68 LIMIT ?`).all(north, south, east, west, (south + north) / 2, (west + east) / 2, limit) as { id: string; name: string | null; latitude: number; longitude: number; waterfront: number | null; view_score: number | null; view_confidence: string | null }[];
  return rows.map((b) => ({ id: b.id, label: b.name || "bench", ...(!b.name ? { labelKind: "bench" as const } : {}), name: b.name, latitude: b.latitude, longitude: b.longitude, waterfront: b.waterfront === 1, quality: b.view_confidence && b.view_confidence !== "niedrig" && b.view_score !== null ? Math.max(0, Math.min(1, b.view_score / 100)) : null }));
}

function nearbyBenches({ origin, minutes, speed }: WalkQuery): WalkBench[] {
  const radius = minutes / 60 * speed * 1000;
  const lat = radius / 110000, lon = radius / 74000;
  return benchesWithin({ south: origin.latitude - lat, north: origin.latitude + lat, west: origin.longitude - lon, east: origin.longitude + lon }, 5000)
    .filter((bench) => distanceMeters(bench, origin) <= radius);
}

function bearingDegrees(origin: WalkQuery["origin"], bench: WalkBench) {
  const y = Math.sin((bench.longitude - origin.longitude) * Math.PI / 180) * Math.cos(bench.latitude * Math.PI / 180);
  const x = Math.cos(origin.latitude * Math.PI / 180) * Math.sin(bench.latitude * Math.PI / 180)
    - Math.sin(origin.latitude * Math.PI / 180) * Math.cos(bench.latitude * Math.PI / 180) * Math.cos((bench.longitude - origin.longitude) * Math.PI / 180);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function angleDifference(a: number, b: number) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

export async function discoverWalks(query: WalkQuery): Promise<WalkResult> {
  const signal = AbortSignal.timeout(15000);
  const result: WalkResult = { query, suggestions: [], fetchedAt: new Date().toISOString(), partial: false };
  let calls = 0;
  let callLimit = query.maxRestMinutes ? 18 : 24;
  const route = (request: WalkRequest) => {
    signal.throwIfAborted();
    if (calls >= callLimit) throw new Error("Search budget exhausted");
    calls++;
    return routeWalk({ ...request, difficulty: query.difficulty, scenic: true }, signal, true);
  };
  const benches = nearbyBenches(query);
  if (!benches.length) return { ...result, message: message("walks.result.noBenches") };
  const add = (path: WalkPath, bench: WalkBench) => {
    // Keep a visible gap at the user's origin (e.g. inside a building), without
    // drawing a made-up connecting line. The planned bench itself must be reached.
    const unverifiedBench = path.warnings.some((warning) => warning.key !== "routing.warnings.start" && !(query.shape === "loop" && warning.key === "routing.warnings.end"));
    if (unverifiedBench || path.distance < 100) return;
    const evidence = evaluateRoute(path, query), durationSeconds = pathSeconds(path, query.speed);
    const cells = routeCells(path), repeated = cells.size * 25 / Math.max(1, path.distance) < .6;
    const suggestion: WalkSuggestion = { id: `walk-${result.fetchedAt}-${result.suggestions.length}`, path, bench, extraBenches: [], durationSeconds, score: landscapeScore(evidence, bench, query.light) - (repeated ? .12 : 0), evidence, withinBudget: Math.abs(durationSeconds - query.minutes * 60) <= query.minutes * 12, repeated, benchIndex: nearestRoutePoint(path, bench).index };
    // Routes from the same doorstep naturally share their first and last
    // metres. Only collapse near-duplicates, not genuinely different outings.
    if (result.suggestions.some((s) => routeOverlap(routeCells(s.path), cells) > .92)) return;
    result.suggestions.push(suggestion);
  };
  try {
    const targetMeters = query.minutes / 60 * query.speed * 1000;
    if (query.shape === "one-way") {
      // Different radii matter in steep terrain; six neighbours on one hillside
      // are not six meaningful alternatives. Keep the query pool large enough
      // that city-centre bench density cannot truncate a two-hour walk to 15min.
      const candidates: WalkBench[] = [];
      for (const fraction of [.55, .75, .4, .65, .85, .3]) {
        const available = benches.filter((b) => !candidates.some((c) => c.id === b.id || distanceMeters(c, b) < targetMeters * .12));
        const candidate = available.sort((a, b) => Math.abs(distanceMeters(query.origin, a) - targetMeters * fraction) - Math.abs(distanceMeters(query.origin, b) - targetMeters * fraction))[0];
        if (candidate) candidates.push(candidate);
      }
      for (let i = 0; i < candidates.length; i += 2) await Promise.all(candidates.slice(i, i + 2).map(async (bench) => {
        try { for (const path of await route({ points: [query.origin, bench], alternatives: true })) add(path, bench); } catch { result.partial = true; }
      }));
    } else {
      for (let seed = 0; seed < 6; seed += 2) await Promise.all([seed, seed + 1].map(async (value) => {
        try {
          let loop = (await route({ points: [query.origin], roundTrip: { seed: value, meters: targetMeters } }))[0];
          const seconds = pathSeconds(loop, query.speed), requestedSeconds = query.minutes * 60;
          if (Math.abs(seconds - requestedSeconds) > requestedSeconds * .2) {
            loop = (await route({ points: [query.origin], roundTrip: { seed: value, meters: targetMeters * Math.max(.4, Math.min(1.6, requestedSeconds / seconds)) } }))[0];
          }
          const candidate = benches.map((bench) => ({ bench, ...nearestRoutePoint(loop, bench) })).filter((b) => b.distance < 300 && distanceMeters(query.origin, b.bench) > 100).sort((a, b) => a.distance - b.distance)[0];
          if (!candidate) return;
          // round_trip accepts one point, not a forced bench. Re-route through actual waypoints.
          const anchors = [.25, .5, .75].map((fraction) => { const index = Math.floor((loop.geometry.length - 1) * fraction); return { index, point: routePoint(loop.geometry[index]) }; });
          anchors.push({ index: candidate.index, point: candidate.bench });
          const points = [query.origin, ...anchors.sort((a, b) => a.index - b.index).map((a) => a.point), query.origin];
          add((await route({ points }))[0], candidate.bench);
        } catch { result.partial = true; }
      }));
      // A generated loop can miss all mapped benches, especially in sparse
      // areas. Keep the promise of a choice by adding honest out-and-back
      // alternatives to distinct benches; the UI labels these as such.
      if (result.suggestions.length < 3) {
        const used = new Set(result.suggestions.map(({ bench }) => bench.id));
        const chosenBearings = result.suggestions.map(({ bench }) => bearingDegrees(query.origin, bench));
        const fallback = benches
          .filter((bench) => !used.has(bench.id) && distanceMeters(query.origin, bench) > 100)
          .map((bench) => ({ bench, bearing: bearingDegrees(query.origin, bench), distance: distanceMeters(query.origin, bench) }))
          .sort((a, b) => Math.abs(a.distance * 2 - targetMeters) - Math.abs(b.distance * 2 - targetMeters));
        for (const candidate of fallback) {
          if (result.suggestions.length >= 3 || calls >= (query.maxRestMinutes ? 15 : 21)) break;
          if (chosenBearings.some((bearing) => angleDifference(bearing, candidate.bearing) < 35)) continue;
          try {
            add((await route({ points: [query.origin, candidate.bench, query.origin] }))[0], candidate.bench);
            if (result.suggestions.some(({ bench }) => bench.id === candidate.bench.id)) chosenBearings.push(candidate.bearing);
          } catch { result.partial = true; }
        }
      }
    }
    result.suggestions.sort((a, b) => Number(b.withinBudget) - Number(a.withinBudget) || (a.withinBudget ? b.score - a.score : Math.abs(a.durationSeconds - query.minutes * 60) - Math.abs(b.durationSeconds - query.minutes * 60)));
    if (query.maxRestMinutes) {
      callLimit = 24;
      const candidates = result.suggestions;
      result.suggestions = [];
      for (const suggestion of candidates) {
        if (signal.aborted || result.suggestions.length >= 3) break;
        let path = suggestion.path;
        let coverage = restCoverage(path, benches, query);
        for (let attempt = 0; !coverage && attempt < 2 && calls < callLimit; attempt++) {
          const points = restWaypoints(path, benches, suggestion.bench, query);
          if (!points) break;
          try {
            path = (await route({ points }))[0];
            coverage = restCoverage(path, benches, query);
          } catch { result.partial = true; break; }
        }
        if (!coverage || nearestRoutePoint(path, suggestion.bench).distance > 1) continue;
        if (query.shape === "one-way" && distanceMeters(routePoint(path.geometry.at(-1)!), suggestion.bench) > 1) continue;
        const durationSeconds = pathSeconds(path, query.speed), evidence = evaluateRoute(path, query);
        const cells = routeCells(path), repeated = cells.size * 25 / Math.max(1, path.distance) < .6;
        if (result.suggestions.some((other) => routeOverlap(routeCells(other.path), cells) > .92)) continue;
        result.suggestions.push({ ...suggestion, path, durationSeconds, evidence, repeated,
          withinBudget: Math.abs(durationSeconds - query.minutes * 60) <= query.minutes * 12,
          score: landscapeScore(evidence, suggestion.bench, query.light) - (repeated ? .12 : 0),
          benchIndex: nearestRoutePoint(path, suggestion.bench).index, rest: coverage,
          extraBenches: verifiedExtras(coverage.stops.map((stop) => stop.bench), [suggestion.bench]) });
      }
      result.suggestions.sort((a, b) => Number(b.withinBudget) - Number(a.withinBudget) || b.score - a.score);
    }
    result.suggestions = result.suggestions.slice(0, 3);
    // Only actual routed access is evidence; do not count a radius around the line.
    for (const suggestion of result.suggestions) {
      if (query.maxRestMinutes) continue;
      const candidates = benches.filter((b) => b.id !== suggestion.bench.id).map((bench) => ({ bench, ...nearestRoutePoint(suggestion.path, bench) })).filter((b) => b.distance <= 25).sort((a, b) => a.distance - b.distance);
      for (const candidate of candidates) {
        if (calls >= 24 || signal.aborted) break;
        try {
          const access = (await route({ points: [candidate.point, candidate.bench] }))[0];
          const end = routePoint(access.geometry.at(-1)!);
          if (!access.warnings.length && access.distance <= 25 && distanceMeters(end, candidate.bench) <= 1 && distanceMeters(routePoint(access.geometry[0]), candidate.point) <= 1) suggestion.extraBenches.push(candidate.bench);
        } catch { result.partial = true; }
      }
      suggestion.extraBenches = verifiedExtras(suggestion.extraBenches, [suggestion.bench]);
    }
  } catch { result.partial = true; }
  if (query.maxRestMinutes) result.suggestions = result.suggestions.filter((suggestion) => suggestion.rest && suggestion.rest.maxGapSeconds <= query.maxRestMinutes! * 60 + .001);
  if (query.maxRestMinutes && !result.suggestions.length) result.message = message("walks.result.noRestRoute", {minutes: query.maxRestMinutes});
  else if (!result.suggestions.length) result.message = message("walks.result.unavailable");
  else if (!result.suggestions[0].withinBudget) result.message = message("walks.result.nearest");
  return result;
}
