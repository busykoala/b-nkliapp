"use server";

import { z } from "zod";
import { originSchema } from "@/features/journey/schema";
import { hikeSettingsSchema } from "@/features/hikes/schema";
import { walkSettingsSchema } from "@/features/walks/schema";
import { loadStoredWalkDraft, removeStoredWalkDraft, storeWalkDraftState } from "@/features/walks/draft-store";

const state = z.object({
  kind: z.enum(["walk", "hike"]),
  origin: originSchema.nullable(),
  settings: walkSettingsSchema.extend({ time: z.string().max(32) }),
  selected: z.string().max(128), extras: z.boolean(), dirty: z.boolean().optional(),
  hike: z.object({ second: originSchema.nullable(), settings: hikeSettingsSchema, selected: z.string().max(128), dirty: z.boolean() }),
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
