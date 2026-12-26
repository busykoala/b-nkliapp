"use client";
import { pointLabel } from "@/i18n/point-label";
import { translateMessage, type UiMessage } from "@/i18n/message";
import { useTranslations } from "next-intl";
import { requestUserPosition } from "@/lib/geolocation";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { House, LocateFixed, MapPin, TrainFront } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { searchJourneyOrigins } from "@/app/actions/journey";
import type { JourneyOrigin } from "@/features/journey/model";

/** Shared routing UI: explicit origin selection, without journey or walk business logic. */
/** Without getMap, taps on the map are left to another picker. */
export function StartPicker({ origin, onChange, getMap, title }: { origin: JourneyOrigin | null; onChange: (origin: JourneyOrigin | null) => void; getMap?: () => MapLibreMap | null; title?: string }) {
  const t = useTranslations();
  const listboxId = useId();
  const [query, setQuery] = useState(""); const [editing, setEditing] = useState(false);
  const [results, setResults] = useState<JourneyOrigin[]>([]); const [highlighted, setHighlighted] = useState(-1);
  const [message, setMessage] = useState<UiMessage | null>(null); const [pending, startTransition] = useTransition();
  const sequence = useRef(0); const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  const choose = (p: JourneyOrigin) => { sequence.current++; setResults([]); setEditing(false); setMessage(null); onChangeRef.current(p); };
  useEffect(() => {
    const ref = sequence;
    const map = getMap?.();
    const click = (e: { point: { x: number; y: number } }) => {
      if (!map) return;
      const layers = ["benchly-local-transit", "benchly-major-transit"].filter((id) => map.getLayer(id));
      if (!layers.length) return;
      const p = map.queryRenderedFeatures([[e.point.x - 22, e.point.y - 22], [e.point.x + 22, e.point.y + 22]], { layers })[0];
      if (p?.geometry.type === "Point" && p.properties.station_id) choose({ kind: "station", stationId: String(p.properties.station_id), label: String(p.properties["name:latin"] ?? p.properties.name ?? "station"), ...(!p.properties["name:latin"] && !p.properties.name ? { labelKind: "station" as const } : {}), longitude: p.geometry.coordinates[0], latitude: p.geometry.coordinates[1] });
    };
    map?.on("click", click);
    return () => { ref.current++; map?.off("click", click); };
  }, [getMap]);
  // A server action can refresh the translation provider when setting its
  // anonymous cookie. That must not repeat a search or reset keyboard selection.
  useEffect(() => {
    const token = ++sequence.current;
    if (query.trim().length < 2) return;
    const timer = setTimeout(() => startTransition(async () => {
      try { const next = await searchJourneyOrigins(query); if (sequence.current === token) { setResults(next); setHighlighted(-1); } }
      catch { if (sequence.current === token) setMessage({ key: "routing.origin.searchFailed" }); }
    }), 350);
    return () => clearTimeout(timer);
  }, [query]);
  const locate = () => {
    const token = ++sequence.current; setMessage({ key: "routing.origin.locating" });
    if (!navigator.geolocation) { setMessage({ key: "routing.origin.choose" }); return; }
    void requestUserPosition().then((p) => {
      if (token !== sequence.current) return;
      choose({ kind: "location", label: "location", labelKind: "location", latitude: p.coords.latitude, longitude: p.coords.longitude });
      if (p.coords.accuracy > 100) setMessage({ key: "routing.origin.accuracy", values: {meters: Math.round(p.coords.accuracy)} });
    }).catch(() => { if (token === sequence.current) setMessage({ key: "routing.origin.unavailable" }); });
  };
  return <div className="journey-start-card" role="group" aria-label={title ?? t("routing.origin.title")}><h3>{title ?? t("routing.origin.title")}</h3>
    {origin && !editing ? <div className="journey-start-summary"><MapPin size={20} /><strong>{pointLabel(origin, t)}</strong><button onClick={() => { sequence.current++; setEditing(true); setQuery(""); setResults([]); setMessage(null); }}>{t("routing.origin.change")}</button></div> : <>
      <label className="journey-search-label"><MapPin size={18} /><span className="sr-only">{t("routing.origin.input")}</span><input role="combobox" aria-controls={listboxId} aria-expanded={results.length > 0} aria-autocomplete="list" aria-activedescendant={highlighted >= 0 ? `${listboxId}-option-${highlighted}` : undefined} placeholder={t("routing.origin.placeholder")} value={query} onChange={(e) => { sequence.current++; setResults([]); setHighlighted(-1); setQuery(e.target.value); }} onKeyDown={(e) => {
        if (e.key === "Escape" && results.length > 0) { e.preventDefault(); e.stopPropagation(); sequence.current++; setResults([]); setHighlighted(-1); }
        else if (e.key === "Escape" && editing && origin) { e.preventDefault(); e.stopPropagation(); sequence.current++; setEditing(false); setQuery(""); setMessage(null); }
        if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) { e.preventDefault(); setHighlighted((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length); }
        if (e.key === "Enter" && results[highlighted]) { e.preventDefault(); choose(results[highlighted]); }
      }} /></label>
      <ul id={listboxId} role="listbox" aria-label={t("routing.origin.results")} className="journey-origins">{results.map((p, i) => <li id={`${listboxId}-option-${i}`} key={`${p.kind}-${p.stationId ?? i}`} role="option" aria-selected={i === highlighted}><button tabIndex={-1} onClick={() => choose(p)}>{p.kind === "station" ? <TrainFront size={22} /> : <House size={22} />}<span>{pointLabel(p, t)}{" "}<small>{p.kind === "station" ? t("routing.origin.station") : t("routing.origin.address")}</small></span></button></li>)}</ul>
      <div className="journey-origin-actions"><button className="journey-location" onClick={locate}><LocateFixed size={18} /> {t("routing.origin.current")}</button>{editing && origin && <button type="button" className="journey-origin-cancel" onClick={() => { sequence.current++; setEditing(false); setQuery(""); setResults([]); setMessage(null); }}>{t("common.actions.cancel")}</button>}</div>{getMap && <small>{t("routing.origin.mapHint")}</small>}
    </>}
    {(message || pending) && <p role="status">{message ? translateMessage(t, message) : t("routing.origin.pending")}</p>}
  </div>;
}
