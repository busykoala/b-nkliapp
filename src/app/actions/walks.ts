"use server";
import { z } from "zod";
import { originSchema } from "@/features/journey/schema";
import { consumeRateLimit, getContributorIdentity } from "@/lib/security";
import { discoverWalks } from "@/features/walks/provider";
import type { WalkResult } from "@/features/walks/model";
import { storeWalkResult } from "@/features/walks/draft-store";

const querySchema = z.object({
  origin: originSchema,
  minutes: z.union([z.literal(30), z.literal(50), z.literal(120)]), shape: z.enum(["loop", "one-way"]), light: z.enum(["any", "sun", "shade"]),
  maxRestMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]).optional(),
  speed: z.union([z.literal(3), z.literal(4.2), z.literal(5.4)]), difficulty: z.enum(["easy", "t2"]), time: z.iso.datetime({ offset: true }),
});
export async function getWalkSuggestions(input: unknown): Promise<WalkResult> {
  const query = querySchema.parse(input);
  const { ipHash } = await getContributorIdentity(); consumeRateLimit(ipHash, "walk-plan", 6, 60);
  if (Math.abs(Date.parse(query.time) - Date.now()) > 366 * 86400000) throw new Error("Date must be within one year");
  const result = await discoverWalks(query);
  await storeWalkResult(result);
  return result;
}
