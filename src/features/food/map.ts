import type { Map as MapLibreMap } from "maplibre-gl";
import { FOOD_KINDS, type FoodKind, type FoodPlace, type Opening } from "@/features/food/model";

export const FOOD_LAYER = "food-places";
const ICON_SIZE = 34;
/** Lucide outlines, drawn into map images because the map cannot render components. */
const OUTLINES: Record<FoodKind, string> = {
  restaurant: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2M7 2v20M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  cafe: '<path d="M10 2v2M14 2v2M6 2v2M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/>',
  hut: '<path d="M3 11 12 4l9 7M5 10v10h14V10M10 20v-6h4v6"/>',
};
/** Colour is never the only sign: closed is struck through and unknown has a dashed edge. */
const STATES: Record<Opening["state"], { fill: string; ink: string; edge: string; extra: string }> = {
  open: { fill: "#2c5d4b", ink: "#fffcf5", edge: 'stroke="#fffcf5"', extra: "" },
  closed: { fill: "#f1ece0", ink: "#8b8d80", edge: 'stroke="#a9aa9c"', extra: '<path d="M7 27 27 7" stroke="#8b8d80" stroke-width="2"/>' },
  unknown: { fill: "#fffcf5", ink: "#51655c", edge: 'stroke="#6e8375" stroke-dasharray="3 2.5"', extra: "" },
};

const iconName = (kind: FoodKind, state: Opening["state"]) => `food-${kind}-${state}`;

function iconSvg(kind: FoodKind, state: Opening["state"]) {
  const { fill, ink, edge, extra } = STATES[state];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE * 2}" height="${ICON_SIZE * 2}" viewBox="0 0 ${ICON_SIZE} ${ICON_SIZE}" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="17" cy="17" r="15" fill="${fill}" ${edge} stroke-width="1.5"/><g transform="translate(8.6 8.6) scale(.7)" stroke="${ink}" stroke-width="2.2">${OUTLINES[kind]}</g>${extra}</svg>`;
}

async function loadIcons(map: MapLibreMap) {
  await Promise.all(FOOD_KINDS.flatMap((kind) => (Object.keys(STATES) as Opening["state"][]).map(async (state) => {
    const name = iconName(kind, state);
    if (map.hasImage(name)) return;
    const image = new Image(ICON_SIZE * 2, ICON_SIZE * 2);
    image.src = `data:image/svg+xml,${encodeURIComponent(iconSvg(kind, state))}`;
    await image.decode();
    if (!map.hasImage(name)) map.addImage(name, image, { pixelRatio: 2 });
  })));
}

/** Paints the places; where they crowd, open ones win. */
export async function paintFood(map: MapLibreMap, places: FoodPlace[], signal: AbortSignal) {
  await loadIcons(map);
  if (signal.aborted) return;
  const data: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: places.map(({ id, kind, longitude, latitude, opening }) => ({
    type: "Feature", properties: { id, icon: iconName(kind, opening.state), order: ["open", "unknown", "closed"].indexOf(opening.state) }, geometry: { type: "Point", coordinates: [longitude, latitude] },
  })) };
  map.addSource(FOOD_LAYER, { type: "geojson", data });
  map.addLayer({ id: FOOD_LAYER, type: "symbol", source: FOOD_LAYER, layout: { "icon-image": ["get", "icon"], "symbol-sort-key": ["get", "order"], "icon-padding": 1 } }, map.getLayer("user-accuracy") ? "user-accuracy" : undefined);
}

export function clearFood(map: MapLibreMap) {
  if (map.getLayer(FOOD_LAYER)) map.removeLayer(FOOD_LAYER);
  if (map.getSource(FOOD_LAYER)) map.removeSource(FOOD_LAYER);
}
