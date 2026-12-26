import "server-only";
import { sqlite } from "@/db/client";
import type { FoodPlace } from "@/features/food/model";
import type { Bounds } from "@/lib/types";

export function foodPlacesWithin(bounds: Bounds) {
  return sqlite.prepare(`SELECT source_id id,kind,name,latitude,longitude,opening_hours openingHours FROM food_places
    WHERE latitude BETWEEN @south AND @north AND longitude BETWEEN @west AND @east`)
    .all(bounds) as (Omit<FoodPlace, "opening"> & { openingHours: string | null })[];
}
