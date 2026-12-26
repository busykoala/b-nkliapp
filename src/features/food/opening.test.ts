import { describe, expect, it } from "vitest";
import { openingOn } from "./opening";

const place = { latitude: 46.8, longitude: 8.2 };
const on = (value: string | null, date: string) => openingOn(value, date, place);
const sunday = "2026-12-27", monday = "2026-12-28";

describe("opening on the day of a hike", () => {
  it("lists the hours of that day only", () => {
    expect(on("Tu-Su 11:00-14:00,17:00-22:00", sunday)).toEqual({ state: "open", allDay: false, times: [{ from: "11:00", to: "14:00" }, { from: "17:00", to: "22:00" }] });
    expect(on("Tu-Su 11:00-14:00,17:00-22:00", monday)).toEqual({ state: "closed" });
  });

  it("respects the season and Swiss public holidays", () => {
    expect(on("Jun-Oct: 08:00-20:00", sunday)).toEqual({ state: "closed" });
    expect(on("Jun-Oct: 08:00-20:00", "2027-07-04")).toMatchObject({ state: "open" });
    expect(on("Mo-Su 08:00-17:00; PH off", "2027-08-01")).toEqual({ state: "closed" });
  });

  it("counts late hours to the evening they began", () => {
    expect(on("Sa 18:00-02:00", "2026-12-26")).toMatchObject({ times: [{ from: "18:00", to: "02:00" }] });
    expect(on("Sa 18:00-02:00", sunday)).toEqual({ state: "closed" });
  });

  it("knows open ends and places that never close", () => {
    expect(on("Mo-Su 10:00+", sunday)).toMatchObject({ state: "open", times: [{ from: "10:00", to: null }] });
    expect(on("24/7", sunday)).toMatchObject({ state: "open", allDay: true });
  });

  it.each([null, "nach Vereinbarung", '"nach Vereinbarung"', "täglich ab 9", 'Mo-Su 09:00-18:00 "nur bei schönem Wetter"'])("never guesses from %s", (value) => {
    expect(on(value, sunday)).toEqual({ state: "unknown" });
  });
});
