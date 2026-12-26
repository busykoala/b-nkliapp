import { z } from "zod";
import { HIKE_DURATIONS, HIKE_STEEPNESS, type HikeSettings } from "@/features/hikes/model";

const choice = <T extends object>(choices: T) => z.enum(Object.keys(choices) as [Extract<keyof T, string>, ...Extract<keyof T, string>[]]);

export const hikeSettingsSchema = z.object({
  date: z.iso.date().nullable(), duration: choice(HIKE_DURATIONS), steepness: choice(HIKE_STEEPNESS), avoidDrops: z.boolean(),
} satisfies Record<keyof HikeSettings, z.ZodType>);
