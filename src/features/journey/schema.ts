import { z } from "zod";
import { TRANSFER_BUFFERS } from "@/features/journey/model";

export const originSchema = z.object({
  kind: z.enum(["location", "address", "station"]), label: z.string().min(1).max(180),
  labelKind: z.enum(["location", "station", "bench", "waypoint"]).optional(),
  latitude: z.number().min(45.7).max(47.9), longitude: z.number().min(5.9).max(10.6),
  stationId: z.string().regex(/^\d{1,12}$/).optional(),
});
export const transferBufferSchema = z.literal(TRANSFER_BUFFERS);
