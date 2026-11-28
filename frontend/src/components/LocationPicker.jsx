import { useState } from "react";
import api from "../api/axiosInstance";
import { CAMPUS_CENTER } from "../lib/campus";

const CAMPUS_PLACE = { label: "San José State University", ...CAMPUS_CENTER };

/**
 * Lets a customer say where they are ordering from: a typed address or area,
 * their device location, or the campus. Calls `onSelect({label, lat, lng})`.
 *
 * Lookups run only when the form is submitted, never per keystroke — the free
 * OpenStreetMap geocoder behind it allows about one request per second.
 */
export default function LocationPicker({ onSelect, onShowAll, compact = false, initialQuery = "" }) {
  const [query, setQuery] = useState(initialQuery);
  const [matches, setMatches] = useState([]);
  const [status, setStatus] = useState({ busy: false, message: "" });

  async function search(event) {
    event.preventDefault();
    const text = query.trim();
    if (text.length < 2) {
      setStatus({ busy: false, message: "Type an address, neighbourhood or city." });
      return;
    }

    setStatus({ busy: true, message: "" });
    setMatches([]);
    try {
      const res = await api.get("/api/restaurants/geocode", { params: { q: text } });
      const places = res.data?.places || [];
      if (places.length === 0) {
        setStatus({ busy: false, message: `Couldn't find "${text}". Try adding a city, e.g. "Downtown, San Jose".` });
      } else if (places.length === 1) {
        setStatus({ busy: false, message: "" });
        onSelect(places[0]);
      } else {
        setStatus({ busy: false, message: "" });
        setMatches(places);
      }
    } catch (err) {
      setStatus({ busy: false, message: err.apiMessage || "Address lookup is unavailable right now." });
    }
  }

  function useDeviceLocation() {
    if (!navigator.geolocation) {
      setStatus({ busy: false, message: "This browser can't share your location. Type an address instead." });
      return;
    }
    setStatus({ busy: true, message: "Finding you…" });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setStatus({ busy: false, message: "" });
        onSelect({ label: "Your current location", lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => setStatus({ busy: false, message: "Location permission was denied. Type an address instead." }),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 }
    );
  }

  return (
    <div className={compact ? "" : "surface p-6 md:p-7"}>
      {!compact && (
        <>
          <h2 className="text-xl font-semibold text-[#2e2721]">Where are you ordering from?</h2>
          <p className="muted mt-1 text-sm">
            We'll show the restaurants that can deliver to you, nearest first.
          </p>
        </>
      )}

      <form onSubmit={search} className={`${compact ? "" : "mt-4"} flex flex-col gap-2 sm:flex-row`}>
        <label htmlFor="location-query" className="sr-only">
          Address or area
        </label>
        <input
          id="location-query"
          type="text"
          className="input-field sm:max-w-md"
          placeholder="Address, neighbourhood or city — e.g. Downtown San Jose"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={status.busy}
          autoComplete="street-address"
        />
        <button type="submit" className="btn-primary" disabled={status.busy}>
          {status.busy ? "Searching…" : "Find restaurants"}
        </button>
      </form>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={useDeviceLocation} className="btn-soft px-3 py-1.5" disabled={status.busy}>
          Use my current location
        </button>
        <button type="button" onClick={() => onSelect(CAMPUS_PLACE)} className="btn-soft px-3 py-1.5" disabled={status.busy}>
          {CAMPUS_PLACE.label}
        </button>
        {onShowAll && (
          <button type="button" onClick={onShowAll} className="px-3 py-1.5 text-sm font-medium text-[#8a5a44] hover:underline">
            Browse all restaurants
          </button>
        )}
      </div>

      {status.message && (
        <p role="status" className="mt-3 text-sm text-[#8a4330]">
          {status.message}
        </p>
      )}

      {matches.length > 0 && (
        <div className="mt-3">
          <p className="muted text-sm">Did you mean:</p>
          <ul className="mt-2 space-y-1.5">
            {matches.map((place) => (
              <li key={`${place.lat},${place.lng}`}>
                <button
                  type="button"
                  onClick={() => {
                    setMatches([]);
                    onSelect(place);
                  }}
                  className="surface-soft w-full px-3 py-2 text-left text-sm hover:bg-[#f6eee4]"
                >
                  {place.label}
                  {place.type && <span className="muted ml-2 text-xs capitalize">{place.type}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
