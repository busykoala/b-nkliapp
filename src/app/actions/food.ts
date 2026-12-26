"use server";

import { z } from "zod";
import { foodAlongRoute } from "@/features/food/provider";
import type { FoodPlace } from "@/features/food/model";
import { routeBounds } from "@/features/routing/walking";
import { consumeRateLimit, getContributorIdentity } from "@/lib/security";

/** Wider than any outing the planners offer, and small enough to answer quickly. */
const MAXIMUM_SPAN_DEGREES = .6;
const schema = z.object({
  geometry: z.array(z.tuple([z.number().min(5.4).max(11), z.number().min(45.5).max(48.1)])).min(2).max(5_000).refine((geometry) => {
    const { south, north, west, east } = routeBounds(geometry, 0);
    return north - south <= MAXIMUM_SPAN_DEGREES && east - west <= MAXIMUM_SPAN_DEGREES;
  }),
  date: z.iso.date(),
});

export async function getFoodAlongRoute(input: unknown): Promise<FoodPlace[]> {
  const { geometry, date } = schema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "route-food", 30, 60);
  return foodAlongRoute(geometry, date);
}
