import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = "https://data.geo.admin.ch";
const name = (run: string, parameter: string) => `vnut12.lssw.${run}.${parameter}.csv`;
const files = (run: string, parameters: string[]) => Object.fromEntries(parameters.map((parameter) => [name(run, parameter), { href: `${host}/${name(run, parameter)}` }]));
const all = ["jp2000d0", "rka150p0", "tre200px"];

describe("local forecast", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("skips a run that is still being uploaded", async () => {
    const { latestCompleteRun } = await import("./forecast");
    const assets = { ...files("202612261300", all), ...files("202612261400", ["jp2000d0"]) };
    expect(latestCompleteRun(assets)).toEqual(all.map((parameter) => `${host}/${name("202612261300", parameter)}`));
    expect(latestCompleteRun(files("202612261400", ["jp2000d0"]))).toBeNull();
  });

  it("combines sky, rain and temperature per point, and leaves out days without rain data", async () => {
    const rows: Record<string, string> = {
      jp2000d0: "1;1;202612270000;1\n1;1;202612280000;17\n1;1;202612290000;1\n",
      rka150p0: "1;1;202612270000;0.0\n1;1;202612280000;4.2\n1;1;202612290000;\n",
      tre200px: "1;1;202612270000;5.5\n",
    };
    vi.stubGlobal("fetch", vi.fn(async (input: string) => input.endsWith("-ch")
      ? Response.json({ assets: files("202612261300", all) })
      : new Response(`point_id;point_type_id;Date;value\n${rows[input.split(".").at(-2)!]}`)));
    const { getLocalForecast } = await import("./forecast");
    expect((await getLocalForecast()).get("1;1")).toEqual([
      { date: "2026-12-27", condition: "clear", precipitationMm: 0, temperatureMax: 5.5 },
      { date: "2026-12-28", condition: "rain", precipitationMm: 4.2, temperatureMax: null },
    ]);
  });

  it("asks again after a failure instead of remembering it", async () => {
    const fetcher = vi.fn(async () => new Response("", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const { getLocalForecast } = await import("./forecast");
    await expect(getLocalForecast()).rejects.toThrow("Forecast unavailable");
    const calls = fetcher.mock.calls.length;
    await expect(getLocalForecast()).rejects.toThrow();
    expect(fetcher.mock.calls.length).toBeGreaterThan(calls);
  });
});
