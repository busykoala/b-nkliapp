"use server";

import { z } from "zod";
import { originSchema } from "@/features/journey/schema";
import { hikeSettingsSchema } from "@/features/hikes/schema";
import { loadStoredWalkDraft, removeStoredWalkDraft, storeWalkDraftState } from "@/features/walks/draft-store";

const state = z.object({
  origin: originSchema.nullable(),
  settings: z.object({
    minutes: z.union([z.literal(30), z.literal(50), z.literal(120)]),
    shape: z.enum(["loop", "one-way"]), light: z.enum(["any", "sun", "shade"]),
    difficulty: z.enum(["easy", "t2"]), speed: z.union([z.literal(3), z.literal(4.2), z.literal(5.4)]),
    time: z.string().max(32), maxRestMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]).optional(),
  }),
  selected: z.string().max(128), extras: z.boolean(), dirty: z.boolean().optional(),
  together: z.object({ second: originSchema.nullable(), settings: hikeSettingsSchema }).nullish(),
});

export async function getWalkDraft() {
  return loadStoredWalkDraft();
}

export async function saveWalkDraft(input: unknown) {
  await storeWalkDraftState(state.parse(input));
}

export async function discardWalkDraft() {
  await removeStoredWalkDraft();
}
