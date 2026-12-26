"use client";

import { useEffect, useState } from "react";
import type { Map as MapLibreMap, MapLayerMouseEvent } from "maplibre-gl";
import { useTranslations } from "next-intl";
import { Coffee, X } from "lucide-react";
import { getFoodAlongRoute } from "@/app/actions/food";
import { clearFood, FOOD_LAYER, paintFood } from "@/features/food/map";
import type { FoodPlace, Opening } from "@/features/food/model";
import { weekdayKey } from "@/features/journey/model";
import { formatDate } from "@/i18n/date";
import type { Translator } from "@/i18n/types";
import { registerOverlayDismissal } from "@/lib/overlay-dismissal";
import styles from "./food-layer.module.css";

function openingText(opening: Opening, t: Translator) {
  if (opening.state !== "open") return t(`walks.food.${opening.state}`);
  if (opening.allDay) return t("walks.food.allDay");
  return t("walks.food.open", { times: opening.times.map(({ from, to }) => to ? `${from}–${to}` : t("walks.food.since", { time: from })).join(", ") });
}

/** Places for a break along the chosen route, with their opening hours on that day. */
export function FoodLayer({ getMap, geometry, date, shown, visible, onVisibleChange }: {
  getMap: () => MapLibreMap | null; geometry: [number, number][]; date: string;
  /** False while the sheet covers the map; the places stay loaded. */
  shown: boolean; visible: boolean; onVisibleChange: (visible: boolean) => void;
}) {
  const t = useTranslations();
  const [places, setPlaces] = useState<FoodPlace[] | null>(null);
  const [failed, setFailed] = useState(false);
  const onMap = shown && visible;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = onMap ? places?.find(({ id }) => id === selectedId) : undefined;

  useEffect(() => {
    if (!onMap || places) return;
    let active = true;
    getFoodAlongRoute({ geometry, date }).then((found) => { if (active) { setPlaces(found); setFailed(false); } }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [geometry, date, onMap, places]);

  useEffect(() => {
    const map = getMap();
    if (!map || !onMap || !places?.length) return;
    const painting = new AbortController();
    const select = (event: MapLayerMouseEvent) => setSelectedId(String(event.features?.[0]?.properties.id));
    void paintFood(map, places, painting.signal);
    map.on("click", FOOD_LAYER, select);
    return () => { painting.abort(); map.off("click", FOOD_LAYER, select); clearFood(map); };
  }, [getMap, places, onMap]);

  useEffect(() => selected ? registerOverlayDismissal(() => setSelectedId(null)) : undefined, [selected]);

  if (!shown) return null;
  const label = t(visible ? "walks.food.hide" : "walks.food.show");
  return <>
    <button type="button" className={styles.toggle} aria-label={label} title={label} aria-pressed={visible} onClick={() => onVisibleChange(!visible)}><Coffee size={23} aria-hidden="true" /></button>
    {visible && (failed || places?.length === 0) && <p className={styles.notice} role="status">{t(failed ? "walks.food.failed" : "walks.food.none")}</p>}
    {selected && <section className={styles.place} aria-live="polite">
      <div>
        <strong>{selected.name ?? t(`walks.food.kinds.${selected.kind}`)}</strong>
        {selected.name && <span>{t(`walks.food.kinds.${selected.kind}`)}</span>}
        <span data-state={selected.opening.state}>{t("walks.food.day", { weekday: t(weekdayKey(date)), date: formatDate(`${date}T12:00:00Z`, t, "dayMonth"), opening: openingText(selected.opening, t) })}</span>
        <small>{t("walks.food.note")}</small>
      </div>
      <button type="button" aria-label={t("common.actions.close")} onClick={() => setSelectedId(null)}><X size={20} aria-hidden="true" /></button>
    </section>}
  </>;
}
