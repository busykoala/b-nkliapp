import "server-only";
import { estimatedWalkSeconds, type JourneyPoint, type JourneyQuery, type QuickTrip } from "@/features/journey/model";
import { nearestStation, quickTrips } from "@/features/journey/provider";
import { addMinutes } from "@/features/hikes/model";
import type { HikeSettings, HikeStop, HikeTravel, TravelTiming } from "@/features/hikes/model";

const LEISURELY_KMH = 3;
const WALKABLE_MINUTES = 20;
/** A relaxed change is not worth standing around longer than this. */
const LONGEST_WAIT_MINUTES = 60;
type Buffer = JourneyQuery["bufferMinutes"];

function walkMinutes(from: JourneyPoint, to: JourneyPoint) {
  return Math.ceil(estimatedWalkSeconds(from, to, LEISURELY_KMH) / 60);
}

function doorToDoor(trip: QuickTrip, departure: string, arrival: string, walk: number): HikeTravel {
  return { ...trip, departure, arrival, walkMinutes: walk, minutes: Math.ceil((Date.parse(arrival) - Date.parse(departure)) / 60_000) };
}

function onFoot(departure: string, arrival: string, walk: number): HikeTravel {
  return doorToDoor({ departure, arrival, legs: [], comfortable: true }, departure, arrival, walk);
}

type TravelQuery = Pick<HikeSettings, "maxTravelMinutes" | "bufferMinutes"> & TravelTiming;

/**
 * Trips within the limits, the most comfortable first: a tight change beats no hike, and is marked as such.
 * Nobody should arrive long before the meeting, or leave long after the first possible trip.
 */
export async function tripsToHike(home: JourneyPoint, station: JourneyPoint, start: HikeStop, { time, arriveBy, leaveAfter, maxTravelMinutes, bufferMinutes }: TravelQuery, signal: AbortSignal): Promise<HikeTravel[]> {
  // The timetable has no connection between neighbouring stops.
  const direct = walkMinutes(home, start);
  if (direct <= WALKABLE_MINUTES) return [arriveBy ? onFoot(addMinutes(time, -direct), time, direct) : onFoot(time, addMinutes(time, direct), direct)];
  const walk = walkMinutes(home, station);
  const trips = await quickTrips({ from: station.stationId!, to: start.stationId, time: arriveBy ? time : addMinutes(time, walk), arriveBy, speedKmh: LEISURELY_KMH, bufferMinutes }, signal);
  const possible = trips.map((trip) => doorToDoor(trip, addMinutes(trip.departure, -walk), trip.arrival, walk))
    .filter(({ minutes, departure }) => minutes <= maxTravelMinutes && departure >= leaveAfter);
  if (arriveBy) return possible.filter(({ arrival }) => arrival >= addMinutes(time, -LONGEST_WAIT_MINUTES));
  const earliest = possible.map(({ arrival }) => arrival).sort()[0];
  return possible.filter(({ arrival }) => arrival <= addMinutes(earliest, LONGEST_WAIT_MINUTES));
}

export async function travelHome(end: HikeStop, home: JourneyPoint, time: string, bufferMinutes: Buffer, signal: AbortSignal): Promise<HikeTravel[]> {
  const direct = walkMinutes(end, home);
  if (direct <= WALKABLE_MINUTES) return [onFoot(time, addMinutes(time, direct), direct)];
  const station = await nearestStation(home, signal);
  if (!station) return [];
  const trips = await quickTrips({ from: end.stationId, to: station.stationId!, time, arriveBy: false, speedKmh: LEISURELY_KMH, bufferMinutes }, signal);
  const walk = walkMinutes(station, home);
  return trips.slice(0, 3).map((trip) => doorToDoor(trip, trip.departure, addMinutes(trip.arrival, walk), walk));
}
