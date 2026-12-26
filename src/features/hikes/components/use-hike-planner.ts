"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useTranslations } from "next-intl";
import { getHikeSuggestions } from "@/app/actions/hikes";
import { saveWalkDraft } from "@/app/actions/walk-draft";
import { MEETING_TIME, type HikeDraft, type HikeSettings, type HikeSuggestion } from "@/features/hikes/model";
import { paintJourney, paintWalkMarks } from "@/features/journey/map";
import { useRouteMap, type RoutePainter } from "@/features/journey/components/use-route-map";
import { summarizeJourney, swissWallTimeToIso, type JourneyLeg, type JourneyOrigin } from "@/features/journey/model";
import type { WalkDraftSnapshot } from "@/features/walks/model";
import { walkDraftSaves } from "@/features/walks/draft-saves";

function hikeLeg(hike: HikeSuggestion): JourneyLeg {
  const departure = swissWallTimeToIso(`${hike.forecast.date}T${MEETING_TIME}`)!;
  return { id: hike.id, mode: "walk", from: hike.start, to: hike.end, departure, arrival: new Date(Date.parse(departure) + hike.minutes * 60_000).toISOString(), predicted: false, durationSeconds: hike.minutes * 60, geometry: hike.geometry, geometryQuality: "routed", warnings: [] };
}

/** State lives in the shared walk draft, so benches and journeys can interrupt planning. */
export function useHikePlanner(getMap: () => MapLibreMap | null, draft: WalkDraftSnapshot, hike: HikeDraft, onSnapshot: (draft: WalkDraftSnapshot) => void) {
  const t = useTranslations();
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const sequence = useRef(0);
  const { origin } = draft;
  const { second, settings, result, selected } = hike;
  const chosen = result?.suggestions.find(({ id }) => id === selected);

  const save = ({ origin, settings, selected, extras, dirty, together }: WalkDraftSnapshot) => walkDraftSaves.enqueue(() => saveWalkDraft({
    origin, settings, selected, extras, dirty, together: together ? { second: together.second, settings: together.settings } : null,
  }));
  const update = (patch: Partial<WalkDraftSnapshot>) => {
    const next = { ...draft, ...patch };
    sequence.current++;
    onSnapshot(next);
    save(next);
  };
  const paint = useMemo<RoutePainter | null>(() => result && chosen ? (map, owner) => {
    const painted = paintJourney(map, result.suggestions.map((suggestion) => summarizeJourney(suggestion.id, [hikeLeg(suggestion)])), chosen.id, null, owner);
    const loop = chosen.start.stationId === chosen.end.stationId;
    paintWalkMarks(map, chosen.benches.map(({ bench }) => bench), [
      { label: loop ? t("routing.labels.startReturn") : chosen.start.label, point: chosen.start },
      ...(loop ? [] : [{ label: chosen.end.label, point: chosen.end }]),
    ]);
    return painted;
  } : null, [result, chosen, t]);
  const focus = useRouteMap(getMap, paint);
  useEffect(() => { const requests = sequence; return () => { requests.current++; }; }, []);

  const submit = () => {
    if (!origin || !second) return;
    const token = ++sequence.current;
    setError("");
    startTransition(async () => {
      try {
        const next = await getHikeSuggestions({ ...settings, origins: [origin, second] });
        if (sequence.current !== token) return;
        const best = next.suggestions[0];
        onSnapshot({ ...draft, together: { ...hike, result: next, selected: best?.id ?? "", dirty: false } });
        if (best) focus([hikeLeg(best)]);
      } catch { if (sequence.current === token) setError(t("walks.together.failed")); }
    });
  };
  return {
    chosen, error, pending, submit,
    chooseFirst: (point: JourneyOrigin | null) => update({ origin: point, together: { ...hike, dirty: true } }),
    chooseSecond: (point: JourneyOrigin | null) => update({ together: { ...hike, second: point, dirty: true } }),
    change: (patch: Partial<HikeSettings>) => update({ together: { ...hike, settings: { ...settings, ...patch }, dirty: true } }),
    select: (suggestion: HikeSuggestion) => { onSnapshot({ ...draft, together: { ...hike, selected: suggestion.id } }); focus([hikeLeg(suggestion)]); },
    leave: () => update({ together: null }),
    settleSaves: () => walkDraftSaves.settle(),
  };
}
