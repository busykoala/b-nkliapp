"use client";

import { useCallback, useEffect, useRef } from "react";
import type { Map as MapLibreMap, PaddingOptions } from "maplibre-gl";
import { claimJourneyMap, journeyMapPadding, releaseJourneyMap, type JourneyMapOwner } from "@/features/journey/map";
import type { JourneyLeg } from "@/features/journey/model";
import { journeyBounds } from "@/features/journey/planner";

export type RoutePainter = (map: MapLibreMap, owner: JourneyMapOwner) => boolean;

/** Owns the map while a walk planner is open: repaints after style changes and gives the camera back. */
export function useRouteMap(getMap: () => MapLibreMap | null, paint: RoutePainter | null) {
  const mapOwner = useRef<JourneyMapOwner | null>(null);
  useEffect(() => {
    const map = getMap();
    if (!map) return;
    const owner = claimJourneyMap(map);
    mapOwner.current = owner;
    const camera = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
    return () => { if (releaseJourneyMap(map, owner)) map.jumpTo(camera); };
  }, [getMap]);
  useEffect(() => {
    const map = getMap();
    if (!map || !paint) return;
    let painted = false;
    const draw = () => { if (!painted && mapOwner.current && map.isStyleLoaded()) painted = paint(map, mapOwner.current); };
    const redraw = () => { painted = false; draw(); };
    draw(); map.on("idle", draw); map.on("style.load", redraw);
    return () => { map.off("idle", draw); map.off("style.load", redraw); };
  }, [getMap, paint]);
  return useCallback((legs: JourneyLeg[], padding?: PaddingOptions) => {
    const bounds = journeyBounds(legs), map = getMap();
    if (bounds && map) map.fitBounds(bounds, { padding: padding ?? journeyMapPadding(map), maxZoom: 17, duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 400 });
  }, [getMap]);
}
