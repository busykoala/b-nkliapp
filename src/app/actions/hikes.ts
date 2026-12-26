"use server";

import { z } from "zod";
import { consumeRateLimit, getContributorIdentity } from "@/lib/security";
import { originSchema, transferBufferSchema } from "@/features/journey/schema";
import { hikeSettingsSchema } from "@/features/hikes/schema";
import { discoverHikes, foodAlongHike } from "@/features/hikes/provider";
import { travelHome } from "@/features/hikes/travel";
import type { FoodPlace } from "@/features/food/model";
import type { HikeResult, HikeTravel } from "@/features/hikes/model";

const querySchema = hikeSettingsSchema.extend({ origins: z.tuple([originSchema, originSchema]) });

export async function getHikeSuggestions(input: unknown): Promise<HikeResult> {
  const query = querySchema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "hike-plan", 6, 60);
  return discoverHikes(query);
}

const homewardSchema = z.object({ end: originSchema.omit({ kind: true }).required({ stationId: true }), home: originSchema, time: z.iso.datetime(), bufferMinutes: transferBufferSchema });

export async function getHomewardTrips(input: unknown): Promise<HikeTravel[]> {
  const { end, home, time, bufferMinutes } = homewardSchema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "hike-home", 20, 60);
  return travelHome(end, home, time, bufferMinutes, AbortSignal.timeout(15_000));
}

const foodSchema = z.object({ hikeId: z.string().min(1).max(80), date: z.iso.date() });

export async function getFoodAlongHike(input: unknown): Promise<FoodPlace[]> {
  const { hikeId, date } = foodSchema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "hike-food", 30, 60);
  return foodAlongHike(hikeId, date);
}
