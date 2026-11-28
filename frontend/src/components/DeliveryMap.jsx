import { useEffect, useMemo } from "react";
import { MapContainer, Marker, Polyline, TileLayer, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

/**
 * Leaflet's default marker images do not survive bundling, so markers are
 * drawn as styled HTML instead. That also lets them match the app's palette.
 */
function pin(className, glyph) {
  return L.divIcon({
    className: "",
    html: `<span class="map-pin ${className}" aria-hidden="true">${glyph}</span>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });
}

const ICONS = {
  restaurant: pin("map-pin-restaurant", "R"),
  dropoff: pin("map-pin-dropoff", "You"),
  courier: pin("map-pin-courier", "\u{1F6F5}"),
};

/** Keeps the whole trip in view; refits only when the trip itself changes. */
function FitToTrip({ points }) {
  const map = useMap();
  const key = points.map((p) => p.join(",")).join("|");

  useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView(points[0], 16);
      return;
    }
    map.fitBounds(points, { padding: [36, 36], maxZoom: 17 });
    // `key` captures the content of `points`; the array identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key]);

  return null;
}

/**
 * Map of one delivery: restaurant, drop-off, the road route once dispatched,
 * and the courier while in transit.
 *
 * Map tiles and data © OpenStreetMap contributors.
 */
export default function DeliveryMap({ restaurant, dropoff, route, courier, restaurantName }) {
  const framing = useMemo(() => {
    const points = [];
    if (restaurant) points.push([restaurant.lat, restaurant.lng]);
    if (dropoff) points.push([dropoff.lat, dropoff.lng]);
    return points;
  }, [restaurant, dropoff]);

  if (framing.length === 0) return null;

  return (
    <MapContainer
      center={framing[0]}
      zoom={15}
      scrollWheelZoom={false}
      className="delivery-map"
      aria-label="Delivery map"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitToTrip points={framing} />

      {route?.length > 1 && (
        <Polyline positions={route} pathOptions={{ color: "#b4583c", weight: 5, opacity: 0.75 }} />
      )}

      {restaurant && (
        <Marker position={[restaurant.lat, restaurant.lng]} icon={ICONS.restaurant}>
          <Tooltip direction="top" offset={[0, -14]}>
            {restaurantName || "Restaurant"}
          </Tooltip>
        </Marker>
      )}

      {dropoff && (
        <Marker position={[dropoff.lat, dropoff.lng]} icon={ICONS.dropoff}>
          <Tooltip direction="top" offset={[0, -14]}>
            {dropoff.label || "Drop-off"}
          </Tooltip>
        </Marker>
      )}

      {courier && (
        <Marker position={[courier.lat, courier.lng]} icon={ICONS.courier} zIndexOffset={1000}>
          <Tooltip direction="top" offset={[0, -14]}>
            Courier
          </Tooltip>
        </Marker>
      )}
    </MapContainer>
  );
}
