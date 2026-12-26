/* Tiny precompressed map sprites are shared directly with MapLibre. */
/* eslint-disable @next/next/no-img-element */
import { useTranslations } from "next-intl";
import { benchSlots } from "@/features/hikes/model";
import type { RestStop } from "@/features/walks/model";
import styles from "./hike-planner.module.css";

const SLOTS = 9;

/** The hike as a little dotted path, with benches drawn roughly where they stand. */
export function BenchTrail({ benches, hikeMinutes }: { benches: RestStop[]; hikeMinutes: number }) {
  const t = useTranslations();
  const minutesBetween = Math.round(hikeMinutes / (benches.length + 1));
  return <div className={styles.benches}>
    <div className={styles.trail} aria-hidden="true">
      {benchSlots(benches, hikeMinutes, SLOTS).map((slot) => <img key={slot} src="/map-art/markers/bench.webp" width="34" height="34" alt="" style={{ gridColumn: slot + 1 }} />)}
    </div>
    <p><strong>{t("walks.together.result.benches", { count: benches.length })}</strong>{benches.length > 1 && minutesBetween > 0 && <> {t("walks.together.result.rhythm", { minutes: minutesBetween })}</>}</p>
  </div>;
}
