import "server-only";
import { z } from "zod";
import { DATA_RUNTIME } from "@/data/runtime.generated";
import type { WeatherCondition } from "@/features/weather/conditions";

const COLLECTION = "ch.meteoschweiz.ogd-local-forecasting";
const PARAMETERS = { pictogram: "jp2000d0", precipitation: "rka150p0", temperature: "tre200px" } as const;
const REFRESH_MS = 60 * 60_000;
const MAXIMUM_BYTES = 8_000_000;
const itemSchema = z.object({ assets: z.record(z.string(), z.object({ href: z.url() })) });

export type DailyForecast = { date: string; condition: WeatherCondition; precipitationMm: number; temperatureMax: number | null };

/** MeteoSwiss daytime pictograms; thunderstorms count as rain. */
const PICTOGRAMS: [WeatherCondition, number[]][] = [
  ["clear", [1, 2]],
  ["partly-cloudy", [3, 26]],
  ["cloudy", [5]],
  ["overcast", [4, 27, 28, 35]],
  ["rain", [6, 9, 12, 13, 14, 17, 20, 23, 24, 25, 29, 32, 33, 36, 38, 40, 41]],
  ["mixed", [7, 10, 15, 18, 21, 31]],
  ["snow", [8, 11, 16, 19, 22, 30, 34, 37, 39, 42]],
];

function pictogramCondition(pictogram: number): WeatherCondition {
  return PICTOGRAMS.find(([, codes]) => codes.includes(pictogram))?.[0] ?? "unknown";
}

/** Forecast days by MeteoSwiss point, keyed `point_id;point_type_id`. */
export type LocalForecast = Map<string, DailyForecast[]>;
let cached: { forecast: Promise<LocalForecast>; expiry: number } | null = null;

export function parseDailyValues(csv: string): Map<string, number> {
  const values = new Map<string, number>();
  for (const line of csv.split("\n").slice(1)) {
    const [point, type, time, value] = line.trim().split(";");
    if (value) values.set(`${point};${type};${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}`, Number(value));
  }
  return values;
}

/** The newest run may still be uploading: use the latest one that has every parameter. */
export function latestCompleteRun(assets: Record<string, { href: string }>) {
  const names = Object.keys(assets);
  const runs = [...new Set(names.map((name) => name.split(".")[2]))].sort().reverse();
  for (const run of runs) {
    const hrefs = Object.values(PARAMETERS).map((parameter) => names.find((name) => name.endsWith(`.${run}.${parameter}.csv`)));
    if (hrefs.every((name) => name !== undefined)) return hrefs.map((name) => assets[name].href);
  }
  return null;
}

async function get(url: string) {
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Forecast unavailable: ${response.status}`);
  if (Number(response.headers.get("content-length")) > MAXIMUM_BYTES) throw new Error("Forecast too large");
  return response;
}

async function newestFiles() {
  // Shortly after midnight UTC the new day has no complete run yet.
  for (const daysAgo of [0, 1]) {
    const day = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
    try {
      const item = itemSchema.parse(await (await get(`${DATA_RUNTIME.geoAdminDataBaseUrl}/api/stac/v1/collections/${COLLECTION}/items/${day}-ch`)).json());
      const files = latestCompleteRun(item.assets);
      if (files) return files;
    } catch (error) {
      if (daysAgo) throw error;
    }
  }
  throw new Error("No complete forecast published");
}

async function load(): Promise<LocalForecast> {
  const [pictograms, precipitation, temperatures] = await Promise.all((await newestFiles()).map(async (href) => {
    if (new URL(href).origin !== DATA_RUNTIME.geoAdminDataBaseUrl) throw new Error("Unexpected forecast host");
    return parseDailyValues(await (await get(href)).text());
  }));
  const forecast: LocalForecast = new Map();
  for (const [key, pictogram] of pictograms) {
    const rain = precipitation.get(key);
    if (rain === undefined) continue;
    const separator = key.lastIndexOf(";"), point = key.slice(0, separator);
    const day = { date: key.slice(separator + 1), condition: pictogramCondition(pictogram), precipitationMm: rain, temperatureMax: temperatures.get(key) ?? null };
    forecast.set(point, [...forecast.get(point) ?? [], day]);
  }
  if (!forecast.size) throw new Error("Empty forecast");
  return forecast;
}

export function getLocalForecast(): Promise<LocalForecast> {
  if (!cached || cached.expiry <= Date.now()) {
    const entry = { forecast: load(), expiry: Date.now() + REFRESH_MS };
    cached = entry;
    entry.forecast.catch(() => { if (cached === entry) cached = null; });
  }
  return cached.forecast;
}
