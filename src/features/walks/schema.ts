import { z } from "zod";

export const walkSettingsSchema = z.object({
  minutes: z.union([z.literal(30), z.literal(50), z.literal(120)]), shape: z.enum(["loop", "one-way"]), light: z.enum(["any", "sun", "shade"]),
  maxRestMinutes: z.union([z.literal(5), z.literal(10), z.literal(15)]).optional(),
  speed: z.union([z.literal(3), z.literal(4.2), z.literal(5.4)]), difficulty: z.enum(["easy", "t2"]),
});
