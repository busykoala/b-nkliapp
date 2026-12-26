import { z } from "zod";
import { HIKE_DURATIONS, HIKE_STEEPNESS, MEETING_TIMES, TRAVEL_LIMIT, type HikeSettings } from "@/features/hikes/model";
import { transferBufferSchema } from "@/features/journey/schema";

const choice = <T extends object>(choices: T) => z.enum(Object.keys(choices) as [Extract<keyof T, string>, ...Extract<keyof T, string>[]]);

export const hikeSettingsSchema = z.object({
  date: z.iso.date().nullable(), meetingTime: z.enum(MEETING_TIMES), duration: choice(HIKE_DURATIONS), steepness: choice(HIKE_STEEPNESS), avoidDrops: z.boolean(), withDog: z.boolean(),
  maxTravelMinutes: z.number().int().min(TRAVEL_LIMIT.minimum).max(TRAVEL_LIMIT.maximum), bufferMinutes: transferBufferSchema,
} satisfies Record<keyof HikeSettings, z.ZodType>);
