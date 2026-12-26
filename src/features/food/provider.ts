import "server-only";
import type { FoodPlace } from "@/features/food/model";
import { openingOn } from "@/features/food/opening";
import { foodPlacesWithin } from "@/features/food/repository";
import { routeBounds } from "@/features/routing/walking";
import { benchVisits } from "@/features/walks/rest-stops";

const REACH_METERS = 200;

/** Places to eat within a short detour, evaluated for the day of the outing. */
export function foodAlongRoute(geometry: [number, number][], date: string): FoodPlace[] {
  const path = { geometry, referenceSeconds: 0, details: {} };
  const near = new Set(benchVisits(path, foodPlacesWithin(routeBounds(geometry, .003)), 5, REACH_METERS).map(({ bench }) => bench));
  return [...near].map(({ openingHours, ...place }) => ({ ...place, opening: openingOn(openingHours, date, place) }));
}
