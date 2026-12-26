"use client";
import { pointLabel } from "@/i18n/point-label";
import { useTranslations } from "next-intl";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { getWalkSuggestions } from "@/app/actions/walks";
import { summarizeJourney, swissDay, swissWallTime, swissWallTimeToIso, type JourneyLeg, type JourneyOrigin, type JourneyPoint } from "@/features/journey/model";
import { FULL_MAP_PADDING, paintJourney, paintWalkMarks } from "@/features/journey/map";
import { useRouteMap, type RoutePainter } from "@/features/journey/components/use-route-map";
import { parsePreferences, PREFERENCES_KEY } from "@/features/journey/planner";
import type { ReturnJourney } from "@/features/journey/model";
import { NEW_WALK_DRAFT, type OutingKind, type WalkDraftSnapshot, type WalkQuery, type WalkResult, type WalkSuggestion } from "@/features/walks/model";
import { pathTimes } from "@/features/routing/walking";
import { saveDraft, settleDraftSaves } from "@/features/walks/draft-saves";

export function walkLegs(s: WalkSuggestion, query: WalkQuery): JourneyLeg[] {
  const times = pathTimes(s.path, query.speed);
  const make = (id: string, start: number, end: number, from: JourneyPoint, to: JourneyPoint): JourneyLeg => ({
    id: `${s.id}-${id}`, from, to, mode: "walk", departure: new Date(Date.parse(query.time) + times[start] * 1000).toISOString(), arrival: new Date(Date.parse(query.time) + times[end] * 1000).toISOString(), predicted: false,
    durationSeconds: times[end] - times[start], geometry: s.path.geometry.slice(start, end + 1), geometryQuality: "routed", warnings: s.path.warnings, accessibility: s.path.accessibility,
  });
  const last = s.path.geometry.length - 1;
  return query.shape === "loop" ? [make("bench", 0, s.benchIndex, query.origin, s.bench), make("return", s.benchIndex, last, s.bench, query.origin)] : [make("bench", 0, last, query.origin, s.bench)];
}
export function useWalkPlanner(getMap: () => MapLibreMap | null, initial: WalkDraftSnapshot | null, onSnapshot: (draft: WalkDraftSnapshot) => void) {
  const t = useTranslations();
  const [origin, setOrigin] = useState<JourneyOrigin | null>(initial?.origin ?? null);
  const [settings, setSettings] = useState(() => {
    // A start time from an earlier day has passed: begin now instead.
    if (initial) return { ...initial.settings, time: initial.settings.time.slice(0, 10) >= swissDay(new Date().toISOString()) ? initial.settings.time : "" };
    let { speed } = NEW_WALK_DRAFT.settings;
    try { speed = parsePreferences(localStorage.getItem(PREFERENCES_KEY)).speed; } catch {}
    return { ...NEW_WALK_DRAFT.settings, speed };
  });
  const [result, setResult] = useState<WalkResult | null>(initial?.result ?? null); const [selected, setSelected] = useState(initial?.selected ?? "");
  const [error, setError] = useState(""); const [dirty, setDirty] = useState(initial?.dirty ?? false); const [pending, startTransition] = useTransition();
  const [active, setActive] = useState<string | null>(null), [extras, setExtras] = useState(initial?.extras ?? false);
  const hike = initial?.hike ?? NEW_WALK_DRAFT.hike;
  const sequence = useRef(0);
  const firstSnapshot = useRef(true);
  const chosen = result?.suggestions.find((s) => s.id === selected);
  useEffect(() => {
    const snapshot: WalkDraftSnapshot = { kind: "walk", origin, settings, result, selected, extras, dirty, hike };
    onSnapshot(snapshot);
    if (firstSnapshot.current) { firstSnapshot.current = false; return; }
    saveDraft(snapshot);
  }, [origin, settings, result, selected, extras, dirty, hike, onSnapshot]);
  const change = (patch: Partial<typeof settings>) => { sequence.current++; setSettings((s) => ({ ...s, ...patch })); setDirty(true); };
  const chooseOrigin = (p: JourneyOrigin | null) => { sequence.current++; setOrigin(p); setDirty(true); };
  const paint = useMemo<RoutePainter | null>(() => result && chosen ? (map, owner) => {
    const painted = paintJourney(map, result.suggestions.map((s) => summarizeJourney(s.id, walkLegs(s, result.query))), selected, active, owner);
    paintWalkMarks(map, extras || chosen.rest ? chosen.extraBenches : [], [
      { label: result.query.shape === "loop" ? t("routing.labels.startReturn") : t("routing.labels.start"), point: result.query.origin },
      { label: pointLabel(chosen.bench, t), point: chosen.bench },
    ]);
    return painted;
  } : null, [result, chosen, selected, active, extras, t]);
  const focus = useRouteMap(getMap, paint);
  useEffect(() => { const requests = sequence; return () => { requests.current++; }; }, []);
  const submit = () => {
    if (!origin) return;
    const time = settings.time ? swissWallTimeToIso(settings.time) : new Date().toISOString();
    if (!time) { setError(t("routing.errors.time")); return; }
    const token = ++sequence.current; setError("");
    try { const prefs = parsePreferences(localStorage.getItem(PREFERENCES_KEY)); localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ ...prefs, speed: settings.speed })); } catch {}
    startTransition(async () => {
      try { await settleDraftSaves(); const next = await getWalkSuggestions({ ...settings, origin, time }); if (sequence.current !== token) return; setResult(next); setSelected(next.suggestions[0]?.id ?? ""); setDirty(false); setExtras(false); setActive(null); if (next.suggestions[0]) focus(walkLegs(next.suggestions[0], next.query)); }
      catch { if (sequence.current === token) setError(t("walks.planner.failed")); }
    });
  };
  return { origin, chooseOrigin, settings, change, result, chosen, error, dirty, pending, submit, extras, toggleExtras: () => setExtras(!extras),
    chooseKind: (kind: OutingKind) => {
      sequence.current++;
      const snapshot: WalkDraftSnapshot = { kind, origin, settings, result, selected, extras, dirty, hike };
      onSnapshot(snapshot);
      saveDraft(snapshot);
    },
    showOnFullMap: (s: WalkSuggestion) => { setSelected(s.id); if (s.id !== selected) setExtras(false); setActive(null); if (result) focus(walkLegs(s, result.query), FULL_MAP_PADDING); },
    focusLeg: (leg: JourneyLeg) => { setActive(leg.id); focus([leg]); },
    returnJourney: (): ReturnJourney | null => chosen && result ? { origin: { ...chosen.bench, kind: "address" }, destination: result.query.origin, time: swissWallTime(new Date(Date.parse(result.query.time) + chosen.durationSeconds * 1000).toISOString()) } : null,
  };
}
