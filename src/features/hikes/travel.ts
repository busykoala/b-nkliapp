import "server-only";
import { estimatedWalkSeconds, type JourneyPoint, type JourneyQuery, type QuickTrip } from "@/features/journey/model";
import { nearestStation, quickTrips } from "@/features/journey/provider";
import type { HikeStop, HikeTravel } from "@/features/hikes/model";

const LEISURELY_KMH = 3;
const WALKABLE_MINUTES = 20;
type Buffer = JourneyQuery["bufferMinutes"];

function walkMinutes(from: JourneyPoint, to: JourneyPoint) {
  return Math.ceil(estimatedWalkSeconds(from, to, LEISURELY_KMH) / 60);
}

function shift(iso: string, minutes: number) {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

function doorToDoor(trip: QuickTrip, departure: string, arrival: string, walk: number): HikeTravel {
  return { ...trip, departure, arrival, walkMinutes: walk, minutes: Math.ceil((Date.parse(arrival) - Date.parse(departure)) / 60_000) };
}

function onFoot(departure: string, arrival: string, walk: number): HikeTravel {
  return doorToDoor({ departure, arrival, legs: [], comfortable: true }, departure, arrival, walk);
}

export async function travelToHike(home: JourneyPoint, station: JourneyPoint, start: HikeStop, meeting: string, bufferMinutes: Buffer, signal: AbortSignal): Promise<HikeTravel | null> {
  // The timetable has no connection between neighbouring stops.
  const direct = walkMinutes(home, start);
  if (direct <= WALKABLE_MINUTES) return onFoot(shift(meeting, -direct), meeting, direct);
  const [trip] = await quickTrips({ from: station.stationId!, to: start.stationId, time: meeting, arriveBy: true, speedKmh: LEISURELY_KMH, bufferMinutes }, signal);
  const walk = walkMinutes(home, station);
  return trip ? doorToDoor(trip, shift(trip.departure, -walk), trip.arrival, walk) : null;
}

export async function travelHome(end: HikeStop, home: JourneyPoint, time: string, bufferMinutes: Buffer, signal: AbortSignal): Promise<HikeTravel[]> {
  const direct = walkMinutes(end, home);
  if (direct <= WALKABLE_MINUTES) return [onFoot(time, shift(time, direct), direct)];
  const station = await nearestStation(home, signal);
  if (!station) return [];
  const trips = await quickTrips({ from: end.stationId, to: station.stationId!, time, arriveBy: false, speedKmh: LEISURELY_KMH, bufferMinutes }, signal);
  const walk = walkMinutes(station, home);
  return trips.slice(0, 3).map((trip) => doorToDoor(trip, trip.departure, shift(trip.arrival, walk), walk));
}
