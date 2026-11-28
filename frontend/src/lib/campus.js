/**
 * Campus-specific settings, kept in one place so the app can be pointed at a
 * different campus by editing this file alone.
 *
 * Coordinates are approximate building positions for San José State University.
 */
export const CAMPUS_CENTER = { lat: 37.3352, lng: -121.8811 };

/** Places a customer can have an order delivered to. */
export const DROPOFF_POINTS = [
  { id: "student-union", label: "Student Union", lat: 37.3366, lng: -121.8813 },
  { id: "mlk-library", label: "MLK Library", lat: 37.3355, lng: -121.885 },
  { id: "engineering", label: "Engineering Building", lat: 37.337, lng: -121.8819 },
  { id: "event-center", label: "Event Center", lat: 37.3353, lng: -121.88 },
  { id: "campus-village", label: "Campus Village", lat: 37.3348, lng: -121.8775 },
];

export const DEFAULT_DROPOFF_ID = DROPOFF_POINTS[0].id;

export function dropoffById(id) {
  return DROPOFF_POINTS.find((point) => point.id === id) || DROPOFF_POINTS[0];
}
