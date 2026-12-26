"use client";

import { useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Footprints, MapPin, Mountain, TrainFront, User } from "lucide-react";
import { useSheetHeadingFocus } from "@/components/use-sheet-heading-focus";
import { BenchTrail } from "@/features/hikes/components/bench-trail";
import { useHikePlanner } from "@/features/hikes/components/use-hike-planner";
import { addDays, BREAK_MINUTES, FORECAST_DAYS, HIKE_DURATIONS, HIKE_STEEPNESS, MEETING_TIME, type HikeDraft, type HikeSettings, type HikeSuggestion } from "@/features/hikes/model";
import { journeyClock, swissWallTime, swissWallTimeToIso, type JourneyOrigin, type ReturnJourney } from "@/features/journey/model";
import { RouteOpening } from "@/features/routing/components/route-opening";
import { StartPicker } from "@/features/routing/components/start-picker";
import type { WalkPlannerBodyProps } from "@/features/walks/components/walk-planner";
import type { WalkDraftSnapshot } from "@/features/walks/model";
import { WeatherConditionIcon } from "@/features/weather/components/weather-summary";
import { formatDate } from "@/i18n/date";
import { translateMessage } from "@/i18n/message";
import { pointLabel } from "@/i18n/point-label";
import styles from "./hike-planner.module.css";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const options = <T extends object>(choices: T) => Object.keys(choices) as (keyof T)[];

export function HikePlanner({ getMap, onSnapshot, onEnd, onReturn, draft, hike }: WalkPlannerBodyProps & { draft: WalkDraftSnapshot; hike: HikeDraft }) {
  const t = useTranslations();
  const title = useRef<HTMLHeadingElement>(null);
  const [ending, setEnding] = useState(false);
  const p = useHikePlanner(getMap, draft, hike, onSnapshot);
  const { origin } = draft;
  const { second, settings, result, dirty } = hike;
  useSheetHeadingFocus(title);
  const weekday = (date: string) => t(`walks.together.weekdays.${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}`);
  const today = swissWallTime(new Date().toISOString()).slice(0, 10);
  const days = Array.from({ length: FORECAST_DAYS }, (_, index) => addDays(today, index + 1));

  return <>
    <RouteOpening eyebrow={t("walks.planner.eyebrow")} title={t("walks.planner.title")} titleRef={title}><p>{t("walks.together.intro")}</p></RouteOpening>
    <details className={`journey-plan-controls${result ? " has-result" : ""}`} open={!result}>
      <summary>{t("routing.controls.editPlan")}</summary>
      <section className="journey-controls" aria-label={t("walks.planner.label")}>
        <StartPicker title={t("walks.together.first")} origin={origin} onChange={p.chooseFirst} getMap={origin ? undefined : getMap} />
        <StartPicker title={t("walks.together.second")} origin={second} onChange={p.chooseSecond} getMap={origin && !second ? getMap : undefined} />
        <button type="button" className="walk-together" onClick={p.leave}><User size={20} aria-hidden="true" />{t("walks.together.alone")}</button>
        <div className="journey-time"><label>{t("walks.together.day")}<select value={settings.date && days.includes(settings.date) ? settings.date : ""} onChange={(event) => p.change({ date: event.target.value || null })}>
          <option value="">{t("walks.together.bestDay")}</option>
          {days.map((date) => <option key={date} value={date}>{weekday(date)}, {formatDate(`${date}T12:00:00Z`, t, "dayMonth")}</option>)}
        </select></label></div>
        <fieldset className="walk-options"><legend>{t("walks.together.duration")}</legend><div>{options(HIKE_DURATIONS).map((duration) => <button type="button" key={duration} aria-pressed={settings.duration === duration} onClick={() => p.change({ duration })}>{t(`walks.together.durations.${duration}`)}</button>)}</div></fieldset>
        <fieldset className={`walk-options ${styles.steepness}`}><legend>{t("walks.together.steepness")}</legend><div>{options(HIKE_STEEPNESS).map((steepness) => <button type="button" key={steepness} aria-pressed={settings.steepness === steepness} onClick={() => p.change({ steepness })}>{t(`walks.together.steepnesses.${steepness}`)}<small>{t("walks.together.percent", { percent: HIKE_STEEPNESS[steepness] })}</small></button>)}</div></fieldset>
        <DropsToggle settings={settings} onChange={p.change} />
        <button type="button" className="journey-submit" disabled={!origin || !second || p.pending} onClick={p.submit}><Footprints size={20} aria-hidden="true" />{result ? t("walks.together.update") : t("walks.together.submit")}</button>
        {p.pending && <p role="status">{t("walks.together.pending")}</p>}
        {dirty && result && <p role="status">{t("walks.together.dirty")}</p>}
        {p.error && <p role="status">{p.error}</p>}
      </section>
    </details>
    {result?.message && <p role="status">{translateMessage(t, result.message)}</p>}
    {result && result.suggestions.length > 0 && <section className="journey-results" aria-label={t("walks.together.result.title")}>
      <h2 className={styles.title}>{t("walks.together.result.title")}</h2>
      <p>{t("walks.together.result.order")}</p>
      <ol className={styles.list}>{result.suggestions.map((suggestion, index) => <li key={suggestion.id}>
        <HikeCard hike={suggestion} number={index + 1} weekday={weekday(suggestion.forecast.date)} origins={result.query.origins} selected={suggestion.id === p.chosen?.id} onSelect={() => p.select(suggestion)} onJourney={onReturn} />
      </li>)}</ol>
    </section>}
    <footer className="journey-sources"><details><summary>{t("routing.controls.goodToKnow")}</summary><p>{t("walks.together.information")}</p><p>{t("walks.information.privacy")}</p></details><p>{t("walks.together.source")}</p><button type="button" className="walk-end-action" disabled={ending} onClick={() => { setEnding(true); void p.settleSaves().then(onEnd); }}>{t("walks.planner.end")}</button></footer>
  </>;
}

function DropsToggle({ settings, onChange }: { settings: HikeSettings; onChange: (patch: Partial<HikeSettings>) => void }) {
  const t = useTranslations();
  return <label className={styles.toggle}>
    <input type="checkbox" role="switch" checked={settings.avoidDrops} onChange={(event) => onChange({ avoidDrops: event.target.checked })} />
    <span><strong><Mountain size={18} aria-hidden="true" /> {t("walks.together.drops")}</strong><small>{t("walks.together.dropsHint")}</small></span>
  </label>;
}

function HikeCard({ hike, number, weekday, origins, selected, onSelect, onJourney }: {
  hike: HikeSuggestion; number: number; weekday: string; origins: [JourneyOrigin, JourneyOrigin]; selected: boolean;
  onSelect: () => void; onJourney: (journey: ReturnJourney) => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const { condition, temperatureMax } = hike.forecast;
  const meeting = `${hike.forecast.date}T${MEETING_TIME}`;
  const homeward = swissWallTime(new Date(Date.parse(swissWallTimeToIso(meeting)!) + (hike.minutes + BREAK_MINUTES) * 60_000).toISOString());
  const duration = (minutes: number) => minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
  return <article className={styles.card} data-selected={selected}>
    <h3>{number}. {hike.name}</h3>
    {hike.winter && <p className={styles.kind}>{t("walks.together.result.winter")}</p>}
    <p className={styles.weather}><span aria-hidden="true"><WeatherConditionIcon condition={condition} night={false} /></span><strong>{t("walks.together.result.weather", { weekday, date: formatDate(`${hike.forecast.date}T12:00:00Z`, t, "dayMonth"), condition: t(`bench.weather.conditions.${condition === "partly-cloudy" ? "partlyCloudy" : condition}`) })}{temperatureMax !== null && `, ${t("walks.together.result.temperature", { degrees: Math.round(temperatureMax) })}`}</strong></p>
    <p>{t("walks.together.result.facts", { distance: format.number(hike.distance / 1000, { maximumFractionDigits: 1 }), duration: duration(hike.minutes), ascent: hike.ascent, slope: hike.maxSlope })}</p>
    <BenchTrail benches={hike.benches} hikeMinutes={hike.minutes} />
    <p><MapPin size={18} aria-hidden="true" /> {t("walks.together.result.meeting", { time: MEETING_TIME, place: hike.start.label })}{hike.end.stationId !== hike.start.stationId && <><br />{t("walks.together.result.end", { place: hike.end.label })}</>}</p>
    <ul className={styles.trips}>{origins.map((person, index) => {
      const trip = hike.travel[index], from = pointLabel(person, t);
      return <li key={index}>
        <p>{trip?.changes === null ? <Footprints size={18} aria-hidden="true" /> : <TrainFront size={18} aria-hidden="true" />} {trip ? trip.changes === null ? t("walks.together.result.onFoot", { origin: from, duration: duration(trip.minutes) }) : t("walks.together.result.trip", { origin: from, departure: journeyClock(trip.departure), arrival: journeyClock(trip.arrival), duration: duration(trip.minutes), changes: trip.changes }) : t("walks.together.result.noTrip", { origin: from, time: MEETING_TIME })}</p>
        {selected && <div>
          <button type="button" aria-label={t("walks.together.result.thereFrom", { origin: from })} onClick={() => onJourney({ origin: person, destination: hike.start, time: meeting, arriveBy: true })}>{t("walks.together.result.there")}</button>
          <button type="button" aria-label={t("walks.together.result.backTo", { origin: from })} onClick={() => onJourney({ origin: { ...hike.end, kind: "station" }, destination: person, time: homeward })}>{t("walks.together.result.back")}</button>
        </div>}
      </li>;
    })}</ul>
    {selected ? hike.url && <a href={hike.url} target="_blank" rel="noreferrer">{t("walks.together.result.official")}</a>
      : <button type="button" className={styles.show} onClick={onSelect}>{t("walks.together.result.show")}</button>}
  </article>;
}
