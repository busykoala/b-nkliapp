"use client";

import { useRef, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Binoculars, Dog, Footprints, MapPin, Mountain, User, Users } from "lucide-react";
import { useSheetHeadingFocus } from "@/components/use-sheet-heading-focus";
import { BenchTrail } from "@/features/hikes/components/bench-trail";
import { TripRow } from "@/features/hikes/components/trip-row";
import { useHikePlanner } from "@/features/hikes/components/use-hike-planner";
import { FORECAST_DAYS, hikeDuration, HIKE_DURATIONS, HIKE_STEEPNESS, isLocalTrail, MEETING_TIMES, TRAVEL_LIMIT, type HikeQuery, type HikeSuggestion } from "@/features/hikes/model";
import { journeyClock, swissDay, weekdayKey } from "@/features/journey/model";
import { TransferBuffer } from "@/features/journey/components/transfer-buffer";
import { RouteOpening } from "@/features/routing/components/route-opening";
import { StartPicker } from "@/features/routing/components/start-picker";
import { OutingCard, OutingList } from "@/features/walks/components/outing-card";
import { OutingFooter } from "@/features/walks/components/outing-footer";
import { Choice, DayAndTime, OutingKindChoice } from "@/features/walks/components/outing-options";
import { useRevealedResults } from "@/features/walks/components/use-revealed-results";
import type { WalkPlannerBodyProps } from "@/features/walks/components/walk-planner";
import type { WalkDraftSnapshot } from "@/features/walks/model";
import { WeatherConditionIcon } from "@/features/weather/components/weather-summary";
import { formatDate } from "@/i18n/date";
import { translateMessage } from "@/i18n/message";
import styles from "./hike-planner.module.css";

const keys = <T extends object>(choices: T) => Object.keys(choices) as (keyof T)[];

export function HikePlanner({ getMap, onSnapshot, onEnd, onShowMap, draft }: WalkPlannerBodyProps & { draft: WalkDraftSnapshot }) {
  const t = useTranslations();
  const title = useRef<HTMLHeadingElement>(null);
  const results = useRevealedResults(Boolean(draft.hike.result));
  const { origin, hike: { second, settings, result, dirty } } = draft;
  const [forTwo, setForTwo] = useState(Boolean(second));
  const p = useHikePlanner(getMap, draft, onSnapshot);
  useSheetHeadingFocus(title);
  const travelLimit = t("walks.hike.travelLimit", { duration: hikeDuration(settings.maxTravelMinutes) });

  return <>
    <RouteOpening eyebrow={t("walks.planner.eyebrow")} title={t("walks.planner.title")} titleRef={title}><p>{t("walks.hike.intro")}</p></RouteOpening>
    <details className={`journey-plan-controls${result ? " has-result" : ""}`} open={!result}>
      <summary>{t("routing.controls.editPlan")}</summary>
      <section className="journey-controls" aria-label={t("walks.planner.label")}>
        <OutingKindChoice value="hike" onChange={p.chooseKind} />
        <StartPicker title={forTwo ? t("walks.hike.first") : undefined} origin={origin} onChange={p.chooseFirst} getMap={origin ? undefined : getMap} />
        {forTwo ? <>
          <StartPicker title={t("walks.hike.second")} origin={second} onChange={p.chooseSecond} getMap={origin && !second ? getMap : undefined} />
          <button type="button" className="walk-together" onClick={() => { setForTwo(false); if (second) p.chooseSecond(null); }}><User size={20} aria-hidden="true" />{t("walks.hike.alone")}</button>
        </> : <button type="button" className="walk-together" onClick={() => setForTwo(true)}><Users size={20} aria-hidden="true" />{t("walks.hike.start")}</button>}
        <DayAndTime days={FORECAST_DAYS} day={settings.date} openDay={t("walks.hike.bestDay")} onDay={(date) => p.change({ date })} time={settings.meetingTime} times={MEETING_TIMES} onTime={(time) => { if (time) p.change({ meetingTime: time }); }} />
        <Choice legend={t("walks.planner.duration")} value={settings.duration} onChange={(duration) => p.change({ duration })}
          options={keys(HIKE_DURATIONS).map((value) => ({ value, label: t(`walks.hike.durations.${value}`) }))} />
        <Choice legend={t("walks.hike.steepness")} value={settings.steepness} onChange={(steepness) => p.change({ steepness })}
          options={keys(HIKE_STEEPNESS).map((value) => ({ value, label: t(`walks.hike.steepnesses.${value}`), hint: t("walks.hike.percent", { percent: HIKE_STEEPNESS[value] }) }))} />
        <details className="journey-adjust"><summary>{t("routing.controls.options")} <small>{[`${t("walks.hike.travel")}: ${travelLimit}`, settings.avoidDrops && t("walks.hike.drops"), settings.withDog && t("walks.hike.dog")].filter(Boolean).join(" · ")}</small></summary>
          <label className={styles.slider}><span><strong>{t("walks.hike.travel")}</strong><span>{travelLimit}</span></span>
            <input type="range" min={TRAVEL_LIMIT.minimum} max={TRAVEL_LIMIT.maximum} step={TRAVEL_LIMIT.step} value={settings.maxTravelMinutes} aria-valuetext={travelLimit} onChange={(event) => p.change({ maxTravelMinutes: Number(event.target.value) })} /></label>
          <TransferBuffer value={settings.bufferMinutes} onChange={(bufferMinutes) => p.change({ bufferMinutes })} />
          <Toggle icon={<Mountain size={18} aria-hidden="true" />} label={t("walks.hike.drops")} hint={t("walks.hike.dropsHint")} checked={settings.avoidDrops} onChange={(avoidDrops) => p.change({ avoidDrops })} />
          <Toggle icon={<Dog size={18} aria-hidden="true" />} label={t("walks.hike.dog")} hint={t("walks.hike.dogHint")} checked={settings.withDog} onChange={(withDog) => p.change({ withDog })} />
        </details>
        <button type="button" className="journey-submit" disabled={!origin || (forTwo && !second) || p.pending} onClick={p.submit}><Footprints size={20} aria-hidden="true" />{result ? t("walks.hike.update") : t("walks.hike.submit")}</button>
        {p.pending && <p role="status">{t("walks.hike.pending")}</p>}
        {dirty && result && <p role="status">{t("walks.hike.dirty")}</p>}
        {p.error && <p role="status">{p.error}</p>}
      </section>
    </details>
    {result?.message && <p role="status">{translateMessage(t, result.message)}</p>}
    {result && result.suggestions.length > 0 && <section ref={results} className="journey-results" aria-label={t("walks.hike.result.title")}>
      <OutingList title={t("walks.hike.result.title")}>{result.suggestions.map((suggestion, index) =>
        <HikeCard key={suggestion.id} hike={suggestion} number={index + 1} query={result.query} selected={suggestion.id === p.chosen?.id} onShowMap={() => { p.showOnFullMap(suggestion); onShowMap(); }} />)}</OutingList>
      <p>{t("walks.hike.result.order")} {t("walks.hike.result.asOf", { time: formatDate(result.fetchedAt, t, "dateTime") })}</p>
    </section>}
    <OutingFooter onEnd={onEnd}><p>{t("walks.hike.information")}</p><p>{t("walks.hike.source")}</p></OutingFooter>
  </>;
}

function Toggle({ icon, label, hint, checked, onChange }: { icon: ReactNode; label: string; hint: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className={styles.toggle}>
    <input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    <span><strong>{icon} {label}</strong><small>{hint}</small></span>
  </label>;
}

function HikeCard({ hike, number, query, selected, onShowMap }: { hike: HikeSuggestion; number: number; query: HikeQuery; selected: boolean; onShowMap: () => void }) {
  const t = useTranslations();
  const format = useFormatter();
  const { condition, temperatureMax } = hike.forecast;
  const sights = [
    hike.lakeShare > 0 && t("walks.hike.result.lake", { percent: hike.lakeShare }),
    hike.viewpoints > 0 && t("walks.hike.result.viewpoints", { count: hike.viewpoints }),
    hike.waterfalls > 0 && t("walks.hike.result.waterfalls", { count: hike.waterfalls }),
  ].filter(Boolean);
  const weekday = hike.forecast.date === swissDay(new Date().toISOString()) ? t("walks.hike.today") : t(weekdayKey(hike.forecast.date));
  return <OutingCard number={number} name={hike.name} selected={selected} onShowMap={onShowMap}
    details={hike.url && <a href={hike.url} target="_blank" rel="noreferrer">{t(isLocalTrail(hike) ? "walks.hike.result.localTrail" : "walks.hike.result.official")}</a>}>
    {hike.winter && <p className={styles.kind}>{t("walks.hike.result.winter")}</p>}
    <p className={styles.weather}><span aria-hidden="true"><WeatherConditionIcon condition={condition} night={false} /></span><strong>{t("walks.hike.result.weather", { weekday, date: formatDate(`${hike.forecast.date}T12:00:00Z`, t, "dayMonth"), condition: t(`bench.weather.conditions.${condition === "partly-cloudy" ? "partlyCloudy" : condition}`) })}{temperatureMax !== null && `, ${t("walks.hike.result.temperature", { degrees: Math.round(temperatureMax) })}`}</strong></p>
    <p>{t("walks.hike.result.facts", { distance: format.number(hike.distance / 1000, { maximumFractionDigits: 1 }), duration: hikeDuration(hike.minutes), ascent: hike.ascent, slope: hike.maxSlope })}</p>
    {sights.length > 0 && <p><Binoculars size={18} aria-hidden="true" /> {sights.join(" · ")}</p>}
    <BenchTrail benches={hike.benches} hikeMinutes={hike.minutes} />
    <p><MapPin size={18} aria-hidden="true" /> {t("walks.hike.result.meeting", { time: journeyClock(hike.meeting), place: hike.start.label })}{hike.end.stationId !== hike.start.stationId && <><br />{t("walks.hike.result.end", { place: hike.end.label })}</>}</p>
    <section className={styles.trips} aria-label={t("walks.hike.result.trips")}><h4>{t("walks.hike.result.trips")}</h4><ul>{query.origins.map((person, index) =>
      <TripRow key={[index, person.latitude, person.longitude, hike.meeting, query.bufferMinutes].join()} person={person} trip={hike.travel[index]} hike={hike} bufferMinutes={query.bufferMinutes} />)}</ul></section>
  </OutingCard>;
}
