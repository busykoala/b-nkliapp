import { createSerializedSaveQueue } from "@/lib/serialized-save-queue";

/** Walking alone and hiking together write the same draft, so their saves share one order. */
export const walkDraftSaves = createSerializedSaveQueue();
