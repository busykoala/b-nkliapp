"use server";
import { z } from "zod";
import { originSchema } from "@/features/journey/schema";
import { consumeRateLimit, getContributorIdentity } from "@/lib/security";
import { discoverWalks } from "@/features/walks/provider";
import type { WalkResult } from "@/features/walks/model";
import { walkSettingsSchema } from "@/features/walks/schema";
import { storeOutingResults } from "@/features/walks/draft-store";

const querySchema = walkSettingsSchema.extend({ origin: originSchema, time: z.iso.datetime({ offset: true }) });
export async function getWalkSuggestions(input: unknown): Promise<WalkResult> {
  const query = querySchema.parse(input);
  const { ipHash } = await getContributorIdentity(); consumeRateLimit(ipHash, "walk-plan", 6, 60);
  if (Math.abs(Date.parse(query.time) - Date.now()) > 366 * 86400000) throw new Error("Date must be within one year");
  const result = await discoverWalks(query);
  await storeOutingResults({ walk: result });
  return result;
}
