export const FOOD_KINDS = ["restaurant", "cafe", "hut"] as const;
export type FoodKind = (typeof FOOD_KINDS)[number];

/** Swiss wall times. A missing end means the place closes when the last guests leave. */
export type OpeningTime = { from: string; to: string | null };
export type Opening = { state: "open"; times: OpeningTime[]; allDay: boolean } | { state: "closed" } | { state: "unknown" };
export type FoodPlace = { id: string; kind: FoodKind; name: string | null; latitude: number; longitude: number; opening: Opening };
