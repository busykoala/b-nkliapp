import OpeningHours from "opening_hours";
import type { Opening } from "@/features/food/model";

/** Evenings that run past midnight still belong to the day they began. */
const DAY_START_HOUR = 5;
/** "10:00+" names a start and leaves the end open. */
const OPEN_END = /\d\+/;

const clock = (time: Date) => `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;

/** Evaluates an OpenStreetMap opening_hours value for one Swiss calendar day. Anything unclear stays unknown. */
export function openingOn(value: string | null, date: string, { latitude, longitude }: { latitude: number; longitude: number }): Opening {
  if (!value) return { state: "unknown" };
  // The library reads local fields only, so these dates stand for Swiss wall time on any server.
  const [year, month, day] = date.split("-").map(Number);
  const from = new Date(year, month - 1, day, DAY_START_HOUR), to = new Date(year, month - 1, day + 1, DAY_START_HOUR);
  let intervals;
  try {
    intervals = new OpeningHours(value, { lat: String(latitude), lon: String(longitude), address: { country_code: "ch", state: "" } }).getOpenIntervals(from, to);
  } catch {
    // Volunteers also enter free text, which the library rejects.
    return { state: "unknown" };
  }
  if (!intervals.length) return { state: "closed" };
  const openEnd = OPEN_END.test(value);
  if (intervals.some(([, , unsure]) => unsure) && !openEnd) return { state: "unknown" };
  return {
    state: "open",
    allDay: intervals[0][0].getTime() === from.getTime() && intervals[0][1].getTime() === to.getTime(),
    times: intervals.map(([start, end, unsure]) => ({ from: clock(start), to: unsure ? null : clock(end) })),
  };
}
