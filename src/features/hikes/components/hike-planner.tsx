"use client";

import { useRef, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Binoculars, Dog, Footprints, MapPin, Mountain, User } from "lucide-react";
import { useSheetHeadingFocus } from "@/components/use-sheet-heading-focus";
import { BenchTrail } from "@/features/hikes/components/bench-trail";
import { TripRow } from "@/features/hikes/components/trip-row";
import { useHikePlanner } from "@/features/hikes/components/use-hike-planner";
import { addDays, FORECAST_DAYS, hikeDuration, HIKE_DURATIONS, HIKE_STEEPNESS, isLocalTrail, MEETING_TIMES, TRAVEL_LIMIT, type HikeDraft, type HikeQuery, type HikeSuggestion } from "@/features/hikes/model";
import { journeyClock, swissDay } from "@/features/journey/model";
import { TransferBuffer } from "@/features/journey/components/transfer-buffer";
import { RouteOpening } from "@/features/routing/components/route-opening";
import { StartPicker } from "@/features/routing/components/start-picker";
import type { WalkPlannerBodyProps } from "@/features/walks/components/walk-planner";
import type { WalkDraftSnapshot } from "@/features/walks/model";
import { WeatherConditionIcon } from "@/features/weather/components/weather-summary";
import { formatDate } from "@/i18n/date";
import { translateMessage } from "@/i18n/message";
import styles from "./hike-planner.module.css";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const options = <T extends object>(choices: T) => Object.keys(choices) as (keyof T)[];

export function HikePlanner({ getMap, onSnapshot, onEnd, draft, hike }: WalkPlannerBodyProps & { draft: WalkDraftSnapshot; hike: HikeDraft }) {
  const t = useTranslations();
  const title = useRef<HTMLHeadingElement>(null);
  const [ending, setEnding] = useState(false);
  const p = useHikePlanner(getMap, draft, hike, onSnapshot);
  const { origin } = draft;
  const { second, settings, result, dirty } = hike;
  useSheetHeadingFocus(title);
  const today = swissDay(new Date().toISOString());
  const weekday = (date: string) => date === today ? t("walks.together.today") : t(`walks.together.weekdays.${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}`);
  const days = Array.from({ length: FORECAST_DAYS + 1 }, (_, index) => addDays(today, index));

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
        </select></label>
        <label>{t("walks.together.meetingTime")}<select value={settings.meetingTime} onChange={(event) => p.change({ meetingTime: event.target.value })}>{MEETING_TIMES.map((time) => <option key={time}>{time}</option>)}</select></label></div>
        <fieldset className="walk-options"><legend>{t("walks.together.duration")}</legend><div>{options(HIKE_DURATIONS).map((duration) => <button type="button" key={duration} aria-pressed={settings.duration === duration} onClick={() => p.change({ duration })}>{t(`walks.together.durations.${duration}`)}</button>)}</div></fieldset>
        <fieldset className={`walk-options ${styles.steepness}`}><legend>{t("walks.together.steepness")}</legend><div>{options(HIKE_STEEPNESS).map((steepness) => <button type="button" key={steepness} aria-pressed={settings.steepness === steepness} onClick={() => p.change({ steepness })}>{t(`walks.together.steepnesses.${steepness}`)}<small>{t("walks.together.percent", { percent: HIKE_STEEPNESS[steepness] })}</small></button>)}</div></fieldset>
        <label className={styles.slider}><span><strong>{t("walks.together.travel")}</strong><span>{t("walks.together.travelLimit", { duration: hikeDuration(settings.maxTravelMinutes) })}</span></span>
          <input type="range" min={TRAVEL_LIMIT.minimum} max={TRAVEL_LIMIT.maximum} step={TRAVEL_LIMIT.step} value={settings.maxTravelMinutes} aria-valuetext={t("walks.together.travelLimit", { duration: hikeDuration(settings.maxTravelMinutes) })} onChange={(event) => p.change({ maxTravelMinutes: Number(event.target.value) })} /></label>
        <TransferBuffer value={settings.bufferMinutes} onChange={(bufferMinutes) => p.change({ bufferMinutes })} />
        <Toggle icon={<Mountain size={18} aria-hidden="true" />} label={t("walks.together.drops")} hint={t("walks.together.dropsHint")} checked={settings.avoidDrops} onChange={(avoidDrops) => p.change({ avoidDrops })} />
        <Toggle icon={<Dog size={18} aria-hidden="true" />} label={t("walks.together.dog")} hint={t("walks.together.dogHint")} checked={settings.withDog} onChange={(withDog) => p.change({ withDog })} />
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
        <HikeCard hike={suggestion} number={index + 1} weekday={weekday(suggestion.forecast.date)} query={result.query} selected={suggestion.id === p.chosen?.id} onSelect={() => p.select(suggestion)} />
      </li>)}</ol>
    </section>}
    <footer className="journey-sources"><details><summary>{t("routing.controls.goodToKnow")}</summary><p>{t("walks.together.information")}</p><p>{t("walks.information.privacy")}</p></details><p>{t("walks.together.source")}</p><button type="button" className="walk-end-action" disabled={ending} onClick={() => { setEnding(true); void p.settleSaves().then(onEnd); }}>{t("walks.planner.end")}</button></footer>
  </>;
}

function Toggle({ icon, label, hint, checked, onChange }: { icon: ReactNode; label: string; hint: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className={styles.toggle}>
    <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    <span><strong>{icon} {label}</strong><small>{hint}</small></span>
  </label>;
}

function HikeCard({ hike, number, weekday, query, selected, onSelect }: {
  hike: HikeSuggestion; number: number; weekday: string; query: HikeQuery; selected: boolean;
  onSelect: () => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const { condition, temperatureMax } = hike.forecast;
  const sights = [
    hike.lakeShare > 0 && t("walks.together.result.lake", { percent: hike.lakeShare }),
    hike.viewpoints > 0 && t("walks.together.result.viewpoints", { count: hike.viewpoints }),
    hike.waterfalls > 0 && t("walks.together.result.waterfalls", { count: hike.waterfalls }),
  ].filter(Boolean);
  return <article className={styles.card} data-selected={selected}>
    <h3>{number}. {hike.name}</h3>
    {hike.winter && <p className={styles.kind}>{t("walks.together.result.winter")}</p>}
    <p className={styles.weather}><span aria-hidden="true"><WeatherConditionIcon condition={condition} night={false} /></span><strong>{t("walks.together.result.weather", { weekday, date: formatDate(`${hike.forecast.date}T12:00:00Z`, t, "dayMonth"), condition: t(`bench.weather.conditions.${condition === "partly-cloudy" ? "partlyCloudy" : condition}`) })}{temperatureMax !== null && `, ${t("walks.together.result.temperature", { degrees: Math.round(temperatureMax) })}`}</strong></p>
    <p>{t("walks.together.result.facts", { distance: format.number(hike.distance / 1000, { maximumFractionDigits: 1 }), duration: hikeDuration(hike.minutes), ascent: hike.ascent, slope: hike.maxSlope })}</p>
    {sights.length > 0 && <p><Binoculars size={18} aria-hidden="true" /> {sights.join(" · ")}</p>}
    <BenchTrail benches={hike.benches} hikeMinutes={hike.minutes} />
    <p><MapPin size={18} aria-hidden="true" /> {t("walks.together.result.meeting", { time: journeyClock(hike.meeting), place: hike.start.label })}{hike.end.stationId !== hike.start.stationId && <><br />{t("walks.together.result.end", { place: hike.end.label })}</>}</p>
    <section className={styles.trips} aria-label={t("walks.together.result.trips")}><h4>{t("walks.together.result.trips")}</h4><ul>{query.origins.map((person, index) =>
      <TripRow key={[index, person.latitude, person.longitude, hike.meeting, query.bufferMinutes].join()} person={person} trip={hike.travel[index]} hike={hike} bufferMinutes={query.bufferMinutes} />)}</ul></section>
    {selected ? hike.url && <a href={hike.url} target="_blank" rel="noreferrer">{t(isLocalTrail(hike) ? "walks.together.result.localTrail" : "walks.together.result.official")}</a>
      : <button type="button" className={styles.show} onClick={onSelect}>{t("walks.together.result.show")}</button>}
  </article>;
}
