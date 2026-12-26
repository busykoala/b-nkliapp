"use server";

import { z } from "zod";
import { consumeRateLimit, getContributorIdentity } from "@/lib/security";
import { originSchema } from "@/features/journey/schema";
import { hikeSettingsSchema } from "@/features/hikes/schema";
import { discoverHikes } from "@/features/hikes/provider";
import type { HikeResult } from "@/features/hikes/model";

const querySchema = hikeSettingsSchema.extend({ origins: z.tuple([originSchema, originSchema]) });

export async function getHikeSuggestions(input: unknown): Promise<HikeResult> {
  const query = querySchema.parse(input);
  const { ipHash } = await getContributorIdentity();
  consumeRateLimit(ipHash, "hike-plan", 6, 60);
  return discoverHikes(query);
}
