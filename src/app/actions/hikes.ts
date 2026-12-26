"use server";

import { z } from "zod";
import { consumeRateLimit, getContributorIdentity } from "@/lib/security";
import { originSchema, transferBufferSchema } from "@/features/journey/schema";
import { hikeSettingsSchema } from "@/features/hikes/schema";
import { discoverHikes } from "@/features/hikes/provider";
import { travelHome } from "@/features/hikes/travel";
import { storeOutingResults } from "@/features/walks/draft-store";
import type { HikeResult, HikeTravel } from "@/features/hikes/model";

const querySchema = hikeSettingsSchema.extend({ origins: z.array(originSchema).min(1).max(2) });

export async function getHikeSuggestions(input: unknown): Promise<HikeResult> {
  const query = querySchema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "hike-plan", 6, 60);
  const result = await discoverHikes(query);
  await storeOutingResults({ hike: result });
  return result;
}

const homewardSchema = z.object({ end: originSchema.omit({ kind: true }).required({ stationId: true }), home: originSchema, time: z.iso.datetime(), bufferMinutes: transferBufferSchema });

export async function getHomewardTrips(input: unknown): Promise<HikeTravel[]> {
  const { end, home, time, bufferMinutes } = homewardSchema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "hike-home", 20, 60);
  return travelHome(end, home, time, bufferMinutes, AbortSignal.timeout(15_000));
}
