"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useTranslations } from "next-intl";
import { getHikeSuggestions } from "@/app/actions/hikes";
import { addMinutes, selectedHike, type HikeDraft, type HikeSettings, type HikeSuggestion } from "@/features/hikes/model";
import { FULL_MAP_PADDING, paintJourney, paintWalkMarks } from "@/features/journey/map";
import { useRouteMap, type RoutePainter } from "@/features/journey/components/use-route-map";
import { summarizeJourney, type JourneyLeg, type JourneyOrigin } from "@/features/journey/model";
import type { OutingKind, WalkDraftSnapshot } from "@/features/walks/model";
import { saveDraft, settleDraftSaves } from "@/features/walks/draft-saves";

function hikeLeg(hike: HikeSuggestion): JourneyLeg {
  return { id: hike.id, mode: "walk", from: hike.start, to: hike.end, departure: hike.meeting, arrival: addMinutes(hike.meeting, hike.minutes), predicted: false, durationSeconds: hike.minutes * 60, geometry: hike.geometry, geometryQuality: "routed", warnings: [] };
}

/** State lives in the shared walk draft, so benches and journeys can interrupt planning. */
export function useHikePlanner(getMap: () => MapLibreMap | null, draft: WalkDraftSnapshot, onSnapshot: (draft: WalkDraftSnapshot) => void) {
  const t = useTranslations();
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const sequence = useRef(0);
  const { origin, hike } = draft;
  const { second, settings, result } = hike;
  const chosen = selectedHike(hike);

  const publish = (patch: Partial<WalkDraftSnapshot>) => {
    const next = { ...draft, ...patch };
    onSnapshot(next);
    saveDraft(next);
  };
  const updateHike = (patch: Partial<HikeDraft>) => publish({ hike: { ...hike, ...patch } });
  /** A changed question makes a running search and the shown answer outdated. */
  const revise = (patch: Partial<HikeDraft>, origin = draft.origin) => {
    sequence.current++;
    publish({ origin, hike: { ...hike, ...patch, dirty: true } });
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
    if (!origin) return;
    const token = ++sequence.current;
    setError("");
    startTransition(async () => {
      try {
        await settleDraftSaves();
        const next = await getHikeSuggestions({ ...settings, origins: second ? [origin, second] : [origin] });
        if (sequence.current !== token) return;
        const best = next.suggestions[0];
        updateHike({ result: next, selected: best?.id ?? "", dirty: false });
        if (best) focus([hikeLeg(best)]);
      } catch { if (sequence.current === token) setError(t("walks.hike.failed")); }
    });
  };
  return {
    chosen, error, pending, submit,
    chooseFirst: (point: JourneyOrigin | null) => revise({}, point),
    chooseSecond: (point: JourneyOrigin | null) => revise({ second: point }),
    change: (patch: Partial<HikeSettings>) => revise({ settings: { ...settings, ...patch } }),
    showOnFullMap: (suggestion: HikeSuggestion) => { updateHike({ selected: suggestion.id }); focus([hikeLeg(suggestion)], FULL_MAP_PADDING); },
    chooseKind: (kind: OutingKind) => { sequence.current++; publish({ kind }); },
  };
}
