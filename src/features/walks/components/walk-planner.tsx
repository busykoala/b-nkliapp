"use client";

import { formatDate } from "@/i18n/date";
import { pointLabel } from "@/i18n/point-label";
import { useFormatter, useTranslations } from "next-intl";

/* eslint-disable @next/next/no-img-element */
import { translateMessage } from "@/i18n/message";
import { routeInstruction } from "@/i18n/route-instructions";
import { useRef, type ReactNode } from "react";
import { Footprints, Sun, Trees, MapPin } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { halfHours, journeyMinutes, PACE_OPTIONS, swissDay } from "@/features/journey/model";
import { walkCopy, type WalkQuery, type WalkSuggestion } from "@/features/walks/model";
import { OutingCard, OutingList } from "@/features/walks/components/outing-card";
import { OutingFooter } from "@/features/walks/components/outing-footer";
import { Choice, DayAndTime, OutingKindChoice } from "@/features/walks/components/outing-options";
import { useRevealedResults } from "@/features/walks/components/use-revealed-results";
import { RouteOpening } from "@/features/routing/components/route-opening";
import { StartPicker } from "@/features/routing/components/start-picker";
import { HikePlanner } from "@/features/hikes/components/hike-planner";
import { useWalkPlanner, walkLegs } from "@/features/walks/components/use-walk-planner";
import type { ReturnJourney } from "@/features/journey/model";
import type { WalkDraftSnapshot } from "@/features/walks/model";
import { RouteAccessibilitySummary } from "@/features/routing/components/route-accessibility";
import { useSheetHeadingFocus } from "@/components/use-sheet-heading-focus";

const PLANNING_DAYS = 7;
const START_TIMES = halfHours(6, 21);
const DEFAULT_START = "10:30";

export type WalkPlannerBodyProps = {
  getMap: () => MapLibreMap | null;
  initial: WalkDraftSnapshot | null;
  onSnapshot: (draft: WalkDraftSnapshot) => void;
  onEnd: () => Promise<void>;
  onReturn: (journey: ReturnJourney) => void;
  onInspectBench: (benchId: string) => void;
  /** Minimizes the sheet so that the route fills the screen. */
  onShowMap: () => void;
};

export function WalkPlannerBody(props: WalkPlannerBodyProps) {
  const { initial } = props;
  return initial?.kind === "hike" ? <HikePlanner {...props} draft={initial} /> : <DoorstepWalkPlanner {...props} />;
}

function DoorstepWalkPlanner({ getMap, initial, onSnapshot, onEnd, onReturn, onInspectBench, onShowMap }: WalkPlannerBodyProps) {
  const t = useTranslations();
  const format = useFormatter();
  const title = useRef<HTMLHeadingElement>(null);
  const results = useRevealedResults(Boolean(initial?.result));
  const p = useWalkPlanner(getMap, initial, onSnapshot), s = p.settings;
  const today = swissDay(new Date().toISOString());
  const [day, clock = null] = s.time ? s.time.split("T") : [today];
  useSheetHeadingFocus(title);
  const { chosen, result } = p;
  const copy = chosen && result ? walkCopy([chosen.bench], result.query.shape, chosen.extraBenches.length, t) : null;
  return <>
    <RouteOpening eyebrow={t("walks.planner.eyebrow")} title={t("walks.planner.title")} titleRef={title}><p>{t("walks.planner.intro")}</p></RouteOpening>
      <details className={`journey-plan-controls${result ? " has-result" : ""}`} open={!result}>
      <summary>{t("routing.controls.editPlan")}</summary>
      <section className="journey-controls" aria-label={t("walks.planner.label")}>
        <OutingKindChoice value="walk" onChange={p.chooseKind} />
        <StartPicker origin={p.origin} onChange={p.chooseOrigin} getMap={getMap} />
        <DayAndTime days={PLANNING_DAYS} day={day} onDay={(next) => p.change({ time: next === today || !next ? "" : `${next}T${clock ?? DEFAULT_START}` })} time={clock} openTime={day === today ? t("walks.planner.now") : undefined} times={START_TIMES} onTime={(next) => p.change({ time: next ? `${day}T${next}` : "" })} />
        <Choice legend={t("walks.planner.duration")} value={s.minutes} onChange={(minutes) => p.change({ minutes })} options={([30, 50, 120] as const).map((value) => ({ value, label: t("routing.controls.minutes", { minutes: value }) }))} />
        <Choice legend={t("walks.planner.route")} value={s.shape} onChange={(shape) => p.change({ shape })} options={[{ value: "loop", label: t("walks.planner.loop") }, { value: "one-way", label: t("walks.planner.oneWay") }]} />
        <details className="journey-adjust"><summary>{t("routing.controls.options")} <small>{format.number(s.speed)} km/h{s.maxRestMinutes ? t("walks.rest.option", {minutes: s.maxRestMinutes}) : ""}</small></summary>
          <Choice legend={t("routing.controls.difficulty")} value={s.difficulty} onChange={(difficulty) => p.change({ difficulty })} options={[{ value: "easy", label: t("routing.controls.easy") }, { value: "t2", label: t("routing.controls.t2") }]} />
          <Choice legend={t("walks.planner.light")} value={s.light} onChange={(light) => p.change({ light })} options={[{ value: "any", label: t("routing.controls.any") }, { value: "sun", label: <><Sun size={18} aria-hidden="true" /> {t("walks.planner.sun")}</> }, { value: "shade", label: <><Trees size={18} aria-hidden="true" /> {t("walks.planner.shade")}</> }]} />
          <Choice legend={t("routing.controls.pace")} value={s.speed} onChange={(speed) => p.change({ speed })} options={PACE_OPTIONS.map(({ speed, key }) => ({ value: speed, label: t(`routing.pace.${key}`), hint: `${format.number(speed)} km/h` }))} />
          <Choice className="rest-options" legend={t("walks.rest.legend")} value={s.maxRestMinutes} onChange={(maxRestMinutes) => p.change({ maxRestMinutes })} options={([undefined, 5, 10, 15] as const).map((value) => ({ value, label: value ? t("walks.rest.minutes", { minutes: value }) : t("routing.controls.any") }))}><p>{t("walks.rest.explanation")}</p></Choice>
        </details>
        <button className="journey-submit" disabled={!p.origin || p.pending} onClick={p.submit}><Footprints size={20} />{p.pending ? t("walks.planner.pending") : result ? t("walks.planner.update") : t("walks.planner.submit")}</button>
        {p.pending && <p role="status">{t("walks.planner.loading")}</p>}
        {p.dirty && result && <p role="status">{t("walks.planner.dirty")}</p>}
        {p.error && <p role="status">{p.error}</p>}
      </section>
      </details>
      {result?.message && <p role="status">{translateMessage(t, result.message)}</p>}
      {chosen && result && copy && <section ref={results} className="journey-results" aria-label={t("walks.results.title")}>
        <OutingList title={t("walks.results.title")}>{result.suggestions.map((suggestion, index) =>
          <WalkCard key={suggestion.id} walk={suggestion} number={index + 1} query={result.query} selected={suggestion.id === chosen.id} onShowMap={() => { p.showOnFullMap(suggestion); onShowMap(); }} details={<>
        {copy.discover && <button className="walk-discover" aria-pressed={p.extras} onClick={p.toggleExtras}>{copy.discover}</button>}
        {chosen.rest && <section className="walk-rest-summary" aria-label={t("walks.rest.title")}><h3>{t("walks.rest.title")}</h3><p>{t("walks.rest.maximum", {minutes: Math.ceil(chosen.rest.maxGapSeconds / 60)})}</p><ol>{chosen.rest.stops.map((stop, index) => <li key={`${stop.bench.id}-${index}`}><button type="button" onClick={() => onInspectBench(stop.bench.id)}>{pointLabel(stop.bench, t)}</button><span>{t("walks.rest.after", {minutes: Math.round(stop.routeSeconds / 60)})}</span></li>)}</ol></section>}
        {result.query.difficulty === "t2" && <p className="journey-warning">{t("walks.results.t2")}</p>}
        {chosen.path.warnings.map((warning, index) => <p className="journey-warning" key={`${warning.key}-${index}`}>{translateMessage(t, warning)}</p>)}
        <RouteAccessibilitySummary values={[chosen.path.accessibility]} />
        <ol className="journey-thread"><li><MapPin size={20} /><strong>{pointLabel(result.query.origin, t)}</strong><small>{t("walks.results.start")}</small></li>{walkLegs(chosen, result.query).map((leg, i) => <li key={leg.id}><button className="journey-leg" onClick={() => i === 0 ? onInspectBench(chosen.bench.id) : p.focusLeg(leg)}><span className="journey-stamp">{i === 0 ? <img src="/map-art/markers/bench.webp" width="44" height="44" alt="" /> : <Footprints size={24} />}</span><span><strong>{i === 0 ? copy.pause : t("walks.results.return")}</strong><span>{pointLabel(leg.to, t)}</span></span></button></li>)}</ol>
        <details><summary>{t("routing.controls.directions")}</summary><ol className="walk-instructions">{chosen.path.instructions.map((step, i) => <li key={i}>{routeInstruction(step, t)}{step.distance > 0 && <small>{Math.round(step.distance)} m</small>}</li>)}</ol></details>
        <details><summary>{t("walks.results.why")}</summary><p>{t("walks.results.explanation")}</p>{chosen.evidence.warnings.map((warning, index) => <p key={`${warning.key}-${index}`}>{translateMessage(t, warning)}</p>)}{chosen.evidence.noise?.map((layer) => <p key={`${layer.mode}-${layer.period}`}>{layer.meanDb != null ? t("walks.evidence.noiseCoverage", {mode: t(`knowledge.noise.${layer.mode}`), period: t(`knowledge.noise.${layer.period}`), coverage: Math.round(layer.coverage * 100), value: Math.round(layer.meanDb)}) : `${t(`knowledge.noise.${layer.mode}`)} · ${t(`knowledge.noise.${layer.period}`)}: ${t("knowledge.noise.empty")}`}</p>)}<p>{chosen.evidence.updatedAt ? t("walks.results.updated", {date: formatDate(chosen.evidence.updatedAt, t)}) : t("walks.results.noData")}  {t("walks.results.extrasNote")}</p></details>
        {result.query.shape === "one-way" && <button className="journey-submit" onClick={() => { const journey = p.returnJourney(); if (journey) onReturn(journey); }}>{t("walks.results.planReturn")}</button>}
          </>} />)}</OutingList>
      </section>}
      <OutingFooter onEnd={onEnd}><p>{t("walks.information.estimates")}</p></OutingFooter>
  </>;
}

function WalkCard({ walk, number, query, selected, onShowMap, details }: { walk: WalkSuggestion; number: number; query: WalkQuery; selected: boolean; onShowMap: () => void; details: ReactNode }) {
  const t = useTranslations();
  const format = useFormatter();
  const copy = walkCopy([walk.bench], query.shape, 0, t);
  const shape = query.shape === "one-way" ? "oneWay" : walk.repeated ? "outAndBack" : "loop";
  return <OutingCard number={number} name={copy.title} selected={selected} onShowMap={onShowMap} details={details}>
    <p>{t("walks.results.routeSummary", { distance: format.number(walk.path.distance / 1000, { maximumFractionDigits: 1 }), duration: journeyMinutes(walk.durationSeconds), shape: t(`walks.planner.${shape}`), ascent: Math.round(walk.path.ascent) })}</p>
    {walk.evidence.reasons.length > 0 && <p>{walk.evidence.reasons.map((reason) => translateMessage(t, reason)).join(" · ")}</p>}
    <p className="walk-pause">{copy.pause}</p>
  </OutingCard>;
}
