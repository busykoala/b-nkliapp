import { useState } from "react";
import { useTranslations } from "next-intl";
import { Footprints, TrainFront } from "lucide-react";
import { getHomewardTrips } from "@/app/actions/hikes";
import { hikeDuration, homewardTime, transferMinutes, type HikeQuery, type HikeSuggestion, type HikeTravel } from "@/features/hikes/model";
import { journeyClock, type JourneyOrigin, type JourneyPoint } from "@/features/journey/model";
import { pointLabel } from "@/i18n/point-label";
import styles from "./hike-planner.module.css";

/** One person's way to the meeting point, with both timetables a tap away. */
export function TripRow({ person, trip, hike, bufferMinutes }: { person: JourneyOrigin; trip: HikeTravel | null; hike: HikeSuggestion; bufferMinutes: HikeQuery["bufferMinutes"] }) {
  const t = useTranslations();
  const onFoot = trip?.legs.length === 0;
  return <li>
    <p className={styles.trip}>{onFoot ? <Footprints size={20} aria-hidden="true" /> : <TrainFront size={20} aria-hidden="true" />}<strong>{pointLabel(person, t)}</strong>{trip && <span>{journeyClock(trip.departure)} → {journeyClock(trip.arrival)}</span>}</p>
    <TripFacts trip={trip} />
    {trip && !onFoot && <details><summary>{t("walks.together.result.there")}</summary><Timetable trip={trip} walk="before" /></details>}
    <HomewardTrips person={person} hike={hike} bufferMinutes={bufferMinutes} />
  </li>;
}

function TripFacts({ trip }: { trip: HikeTravel | null }) {
  const t = useTranslations();
  return <>
    <p className={styles.tripFacts}>{!trip ? t("walks.together.result.noTrip")
      : !trip.legs.length ? t("walks.together.result.onFoot", { duration: hikeDuration(trip.minutes) })
      : t("walks.together.result.trip", { duration: hikeDuration(trip.minutes), changes: trip.legs.length - 1, transfer: Math.min(...transferMinutes(trip.legs)) })}</p>
    {trip && !trip.comfortable && <p className="journey-warning">{t("walks.together.result.tight")}</p>}
  </>;
}

function HomewardTrips({ person, hike, bufferMinutes }: { person: JourneyOrigin; hike: HikeSuggestion; bufferMinutes: HikeQuery["bufferMinutes"] }) {
  const t = useTranslations();
  const [trips, setTrips] = useState<HikeTravel[] | "loading" | "failed" | null>(null);
  const time = homewardTime(hike.forecast.date, hike.minutes);
  const load = async () => {
    setTrips("loading");
    try { setTrips(await getHomewardTrips({ end: hike.end, home: person, time, bufferMinutes })); }
    catch { setTrips("failed"); }
  };
  return <details onToggle={(event) => { if (event.currentTarget.open && (trips === null || trips === "failed")) void load(); }}>
    <summary>{t("walks.together.result.back")}</summary>
    <p className={styles.tripFacts}>{t("walks.together.result.backFrom", { time: journeyClock(time), place: hike.end.label })}</p>
    {trips === "loading" || trips === null ? <p role="status">{t("walks.together.result.timetableLoading")}</p>
      : trips === "failed" ? <p role="status">{t("walks.together.result.timetableFailed")}</p>
      : !trips.length ? <p role="status">{t("walks.together.result.noHomeward")}</p>
      : trips.map((trip) => <div key={trip.departure + trip.arrival} className={styles.homeward}><p className={styles.trip}><strong>{journeyClock(trip.departure)} → {journeyClock(trip.arrival)}</strong></p><TripFacts trip={trip} /><Timetable trip={trip} walk="after" /></div>)}
  </details>;
}

function Timetable({ trip, walk }: { trip: HikeTravel; walk: "before" | "after" }) {
  const t = useTranslations();
  if (!trip.legs.length) return null;
  const transfers = transferMinutes(trip.legs);
  const place = (point: JourneyPoint) => point.platform ? t(/^\d/.test(point.platform) ? "walks.together.result.track" : "walks.together.result.stand", { place: point.label, platform: point.platform }) : point.label;
  const walkNote = trip.walkMinutes > 1 && <li className={styles.change}>{t(walk === "before" ? "walks.together.result.walkToStop" : "walks.together.result.walkHome", { minutes: trip.walkMinutes })}</li>;
  return <ol className={styles.timetable}>
    {walk === "before" && walkNote}
    {trip.legs.map((leg, index) => <li key={leg.departure}>
      {index > 0 && <p className={styles.change}>{t("walks.together.result.change", { minutes: transfers[index - 1] })}</p>}
      <p><time>{journeyClock(leg.departure)}</time><span>{place(leg.from)}</span></p>
      <p className={styles.line}>{leg.direction ? t("walks.together.result.line", { line: leg.line, direction: leg.direction }) : leg.line}</p>
      <p><time>{journeyClock(leg.arrival)}</time><span>{place(leg.to)}</span></p>
    </li>)}
    {walk === "after" && walkNote}
  </ol>;
}
