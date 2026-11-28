import { useEffect, useRef, useState } from "react";
import api from "../api/axiosInstance";
import { useNavigate, useSearchParams } from "react-router-dom";
import RestaurantCard from "../components/RestaurantCard";
import LocationPicker from "../components/LocationPicker";
import {
  MAX_RADIUS,
  RADIUS_OPTIONS,
  radiusLabel,
  loadSavedLocation,
  locationParams,
  readLocationParams,
  saveLocation,
} from "../lib/location";

const PAGE_SIZE = 10;
const AREA_REFRESH_MS = 4000;
const MAX_AREA_REFRESHES = 30;

const NUMBER_WORDS = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseQuantity(token) {
  const normalized = normalizeText(token);
  if (!normalized) return 1;
  if (NUMBER_WORDS[normalized]) return NUMBER_WORDS[normalized];
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function quantityForItem(prompt, itemName) {
  const normalizedPrompt = normalizeText(prompt);
  const normalizedItem = normalizeText(itemName);
  if (!normalizedPrompt || !normalizedItem) return 1;

  const qtyPattern = "\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten";
  const itemPattern = escapeRegExp(normalizedItem).replace(/\\ /g, "\\s+");
  const beforeItem = new RegExp(`(?:^|\\b)(${qtyPattern})\\s+${itemPattern}(?:\\b|$)`, "i");
  const afterItem = new RegExp(`(?:^|\\b)${itemPattern}\\s*(?:x|times)?\\s*(${qtyPattern})(?:\\b|$)`, "i");

  const beforeMatch = normalizedPrompt.match(beforeItem);
  if (beforeMatch?.[1]) return parseQuantity(beforeMatch[1]);

  const afterMatch = normalizedPrompt.match(afterItem);
  if (afterMatch?.[1]) return parseQuantity(afterMatch[1]);

  return 1;
}

function includesPhrase(text, phrase) {
  const normalizedText = normalizeText(text);
  const normalizedPhrase = normalizeText(phrase);
  if (!normalizedText || !normalizedPhrase) return false;

  const phrasePattern = escapeRegExp(normalizedPhrase).replace(/\\ /g, "\\s+");
  return new RegExp(`(?:^|\\b)${phrasePattern}(?:\\b|$)`, "i").test(normalizedText);
}

function getItemMatches(prompt, restaurant) {
  const menu = Array.isArray(restaurant?.menu) ? restaurant.menu : [];

  return menu
    .filter((item) => includesPhrase(prompt, item?.name))
    .map((item) => ({
      name: item.name,
      price: Number(item.price) || 0,
      quantity: quantityForItem(prompt, item.name),
    }));
}

function buildDraft(prompt, restaurants) {
  const text = prompt.trim();
  if (!text) {
    return { error: "Tell me what you'd like to eat and from which restaurant." };
  }

  if (!restaurants.length) {
    return { error: "Restaurants are still loading. Try again in a second." };
  }

  const namedRestaurants = restaurants.filter((restaurant) => includesPhrase(text, restaurant.name));

  if (namedRestaurants.length > 1) {
    return {
      error: `I found multiple restaurants in your request: ${namedRestaurants
        .map((r) => r.name)
        .join(", ")}. Please choose one.`,
    };
  }

  const perRestaurantMatches = restaurants
    .map((restaurant) => ({
      restaurant,
      items: getItemMatches(text, restaurant),
    }))
    .filter((entry) => entry.items.length > 0);

  let selection = null;
  if (namedRestaurants.length === 1) {
    const chosen = namedRestaurants[0];
    const itemMatch = perRestaurantMatches.find((entry) => entry.restaurant._id === chosen._id);
    if (!itemMatch) {
      const menuHint = (chosen.menu || []).slice(0, 3).map((item) => item.name).join(", ");
      return {
        error: `I found ${chosen.name}, but couldn't match menu items. Try names like: ${menuHint || "menu item names"}.`,
      };
    }
    selection = itemMatch;
  } else {
    if (!perRestaurantMatches.length) {
      return {
        error: "I couldn't match your request to a restaurant menu item. Try: '2 Masala Dosa from Campus Bites'.",
      };
    }

    const sorted = [...perRestaurantMatches].sort((a, b) => b.items.length - a.items.length);
    const top = sorted[0];
    const runnerUp = sorted[1];

    if (runnerUp && top.items.length === runnerUp.items.length) {
      return {
        error: `I found matching items in multiple restaurants (${top.restaurant.name}, ${runnerUp.restaurant.name}). Please mention the restaurant name.`,
      };
    }

    selection = top;
  }

  const total = selection.items.reduce(
    (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0),
    0
  );

  return {
    draft: {
      restaurant: selection.restaurant,
      items: selection.items,
      total,
      prompt: text,
    },
  };
}

export default function Restaurants() {
  const navigate = useNavigate();

  // ---------- Normal search state ----------
  const [restaurants, setRestaurants] = useState([]);
  const [searchInput, setSearchInput] = useState(""); // bound directly to input
  const [search, setSearch] = useState("");           // debounced value
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [totalCount, setTotalCount] = useState(0);
  /** Server's status for the chosen area: "ready", "importing" or "failed". */
  const [areaStatus, setAreaStatus] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  // ---------- Smart Order / assistant state ----------
  const [assistantEnabled, setAssistantEnabled] = useState(false);
  const [assistantPrompt, setAssistantPrompt] = useState("");
  const [assistantMessages, setAssistantMessages] = useState([]);
  const [assistantLoading, setAssistantLoading] = useState(false);
  const [draftOrder, setDraftOrder] = useState(null);
  // Full catalog kept separately for Smart Order; never displayed in the grid.
  const [catalog, setCatalog] = useState([]);

  // Debounce: update `search` 300 ms after the user stops typing
  const debounceRef = useRef(null);
  function handleSearchInput(e) {
    const value = e.target.value;
    setSearchInput(value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setSearch(value);
      setPage(1); // reset to first page on new query
    }, 300);
  }

  // ---------- Location ----------
  const [searchParams, setSearchParams] = useSearchParams();
  const location = readLocationParams(searchParams);
  const { point, radius, pendingQuery, showAll } = location;
  const [changingLocation, setChangingLocation] = useState(false);
  const [locationError, setLocationError] = useState("");
  // Primitives, so the fetch effect re-runs only when the coordinates change,
  // not every render (`point` is a new object each time the URL is parsed).
  const pointLat = point?.lat;
  const pointLng = point?.lng;
  /** No location chosen yet: ask before listing anything. */
  const needsLocation = !point && !pendingQuery && !showAll;

  function chooseLocation(place, nextRadius = radius) {
    const chosen = { label: place.label, lat: place.lat, lng: place.lng, radius: nextRadius };
    saveLocation(chosen);
    setSearchParams(locationParams(chosen));
    setChangingLocation(false);
    setLocationError("");
    setPage(1);
  }

  function browseAll() {
    setSearchParams({ all: "1" });
    setChangingLocation(false);
    setPage(1);
  }

  function changeRadius(value) {
    if (!point) return;
    chooseLocation({ label: location.label, ...point }, Number(value));
  }

  // First visit with a clean URL: reuse the location chosen last time.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    if (searchParams.toString()) return;
    const saved = loadSavedLocation();
    if (saved) setSearchParams(locationParams(saved), { replace: true });
  }, [searchParams, setSearchParams]);

  // A place name without coordinates — typically set by the AI assistant
  // ("show restaurants in San Jose") — is looked up, then replaced by its point.
  useEffect(() => {
    if (!pendingQuery) return undefined;
    let cancelled = false;

    api
      .get("/api/restaurants/geocode", { params: { q: pendingQuery } })
      .then((res) => {
        if (cancelled) return;
        const place = res.data?.places?.[0];
        if (!place) {
          setLocationError(`Couldn't find "${pendingQuery}". Try another address or area.`);
          setSearchParams({}, { replace: true });
          return;
        }
        const chosen = { label: place.label, lat: place.lat, lng: place.lng, radius };
        saveLocation(chosen);
        setSearchParams(locationParams(chosen), { replace: true });
        setPage(1);
      })
      .catch((err) => {
        if (cancelled) return;
        setLocationError(err.apiMessage || "Address lookup is unavailable right now.");
        setSearchParams({}, { replace: true });
      });

    return () => {
      cancelled = true;
    };
  }, [pendingQuery, radius, setSearchParams]);

  // Server-side search: fires whenever the query, page or location changes
  useEffect(() => {
    if (needsLocation || pendingQuery) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    async function fetchRestaurants() {
      // Background refreshes while an area loads keep the current cards on
      // screen instead of flashing the skeleton every few seconds.
      if (refreshTick === 0) setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ page, limit: PAGE_SIZE });
        if (search.trim()) params.set("q", search.trim());
        if (pointLat !== undefined && pointLng !== undefined) {
          params.set("lat", String(pointLat));
          params.set("lng", String(pointLng));
          params.set("radius", String(radius));
        }
        const res = await api.get(`/api/restaurants/search?${params}`);
        if (cancelled) return;
        const data = res.data || {};
        setRestaurants(data.restaurants || []);
        setTotalPages(data.pages || 1);
        setTotalCount(data.total ?? (data.restaurants || []).length);
        setAreaStatus(data.coverage?.status || "");
      } catch (err) {
        if (cancelled) return;
        console.error("Error fetching restaurants:", err);
        setError("Could not load restaurants right now.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchRestaurants();
    return () => { cancelled = true; };
  }, [search, page, pointLat, pointLng, radius, needsLocation, pendingQuery, refreshTick]);

  // A new area is being fetched from OpenStreetMap on the server. Ask again
  // every few seconds until it is ready, giving up after about two minutes.
  useEffect(() => {
    if (areaStatus !== "importing") return undefined;
    if (refreshTick >= MAX_AREA_REFRESHES) {
      setAreaStatus("failed");
      return undefined;
    }
    const timer = setTimeout(() => setRefreshTick((n) => n + 1), AREA_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [areaStatus, refreshTick]);

  // A new location starts its own wait.
  useEffect(() => {
    setRefreshTick(0);
  }, [pointLat, pointLng]);

  // Fetch the full catalog (with menus) lazily when Smart Order is opened
  const catalogFetchedRef = useRef(false);
  useEffect(() => {
    if (!assistantEnabled || catalogFetchedRef.current) return;
    catalogFetchedRef.current = true;
    async function fetchCatalog() {
      try {
        const res = await api.get("/api/restaurants");
        setCatalog(res.data || []);
      } catch (err) {
        console.error("Error fetching catalog for Smart Order:", err);
      }
    }
    fetchCatalog();
  }, [assistantEnabled]);

  function pushAssistantMessages(userText, assistantText) {
    setAssistantMessages((prev) =>
      [
        ...prev,
        { role: "user", text: userText },
        { role: "assistant", text: assistantText },
      ].slice(-8)
    );
  }

  function applyLocalDraft(prompt, prefix = "") {
    // Use the full catalog (with menus) for local draft building in Smart Order
    const result = buildDraft(prompt, catalog);
    if (result.error) {
      setDraftOrder(null);
      pushAssistantMessages(prompt, `${prefix}${result.error}`.trim());
      return;
    }

    const draft = result.draft;
    const summary = draft.items.map((item) => `${item.quantity} x ${item.name}`).join(", ");
    pushAssistantMessages(
      prompt,
      `${prefix}Draft ready from ${draft.restaurant.name}: ${summary}. Estimated total $${draft.total.toFixed(2)}.`.trim()
    );
    setDraftOrder(draft);
  }

  /**
   * Smart Order runs entirely in the browser against the fetched catalog.
   *
   * This previously round-tripped to a gateway endpoint that did the same
   * string matching server-side, duplicating the `buildDraft` logic already
   * here, with worse quantity handling and no ambiguity detection. Removing
   * that call deleted ~100 lines of gateway code and one network hop.
   * The conversational AI assistant (Chatbot) is a separate, genuinely
   * model-backed feature.
   */
  async function handleAssistantSubmit(e) {
    e.preventDefault();
    const prompt = assistantPrompt.trim();
    if (!prompt || assistantLoading) return;

    setAssistantLoading(true);
    try {
      applyLocalDraft(prompt);
    } finally {
      setAssistantPrompt("");
      setAssistantLoading(false);
    }
  }

  function openDraftOrder() {
    if (!draftOrder) return;
    navigate(`/order/${draftOrder.restaurant._id}`, {
      state: {
        source: "assistant",
        prompt: draftOrder.prompt,
        draftItems: draftOrder.items,
      },
    });
  }

  return (
    <section className="view-shell space-y-6">
      <header className="surface p-6 md:p-7">
        <p className="text-xs uppercase tracking-[0.2em] text-[#8a7c6d]">Browse</p>
        <h1 className="title-display mt-2">Restaurants</h1>
        <p className="muted mt-2 max-w-2xl text-sm">
          Discover available kitchens and start an order in a few clicks.
        </p>

        <div className="mt-5 space-y-3">
          <label className="block text-sm font-medium text-[#554a3f]">
            {assistantEnabled ? "Describe your order" : "Search restaurants"}
          </label>

          {assistantEnabled ? (
            <form onSubmit={handleAssistantSubmit} className="space-y-2">
              <div className="flex flex-col gap-2 md:flex-row">
                <div className="relative w-full max-w-2xl">
                  <button
                    type="button"
                    className={`absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                      assistantEnabled
                        ? "border-[#c06749] bg-[#f9e2d8] text-[#8a4330]"
                        : "border-[#dccfbe] bg-[#f7f1e8] text-[#75685c]"
                    }`}
                    onClick={() => setAssistantEnabled((state) => !state)}
                  >
                    Smart Order
                  </button>
                  <input
                    type="text"
                    placeholder="Example: 2 Masala Dosa and 1 Filter Coffee from Campus Bites"
                    className="input-field pl-32"
                    value={assistantPrompt}
                    onChange={(e) => setAssistantPrompt(e.target.value)}
                    disabled={assistantLoading}
                  />
                </div>
                <button type="submit" className="btn-primary md:w-auto" disabled={assistantLoading}>
                  {assistantLoading ? "Building..." : "Build Draft"}
                </button>
              </div>
              <p className="muted text-xs">
                Mention both items and restaurant. I will build an order draft you can review and place.
              </p>
            </form>
          ) : (
            <div className="relative max-w-xl">
              <button
                type="button"
                className={`absolute left-2 top-1/2 z-10 -translate-y-1/2 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                  assistantEnabled
                    ? "border-[#c06749] bg-[#f9e2d8] text-[#8a4330]"
                    : "border-[#dccfbe] bg-[#f7f1e8] text-[#75685c]"
                }`}
                onClick={() => setAssistantEnabled((state) => !state)}
              >
                Smart Order
              </button>
              <input
                id="restaurant-search"
                type="text"
                placeholder="Type a restaurant name or cuisine..."
                className="input-field pl-32"
                value={searchInput}
                onChange={handleSearchInput}
              />
            </div>
          )}
        </div>

        {!needsLocation && (
          <div className="mt-5 border-t border-[#eadfce] pt-4">
            {changingLocation ? (
              <div className="space-y-2">
                <p className="text-sm font-medium text-[#554a3f]">Change location</p>
                <LocationPicker compact onSelect={(place) => chooseLocation(place)} onShowAll={browseAll} />
                <button
                  type="button"
                  onClick={() => setChangingLocation(false)}
                  className="text-sm font-medium text-[#8a5a44] hover:underline"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
                <span className="text-[#554a3f]" aria-hidden="true">📍</span>
                {pendingQuery ? (
                  <span className="text-[#554a3f]">Finding “{pendingQuery}”…</span>
                ) : point ? (
                  <>
                    <span className="text-[#554a3f]">
                      Near <strong className="font-semibold text-[#2e2721]">{location.label || "your location"}</strong>
                    </span>
                    <label className="flex items-center gap-1.5 text-[#554a3f]">
                      within
                      <select
                        value={radius}
                        onChange={(e) => changeRadius(e.target.value)}
                        className="rounded-lg border border-[#e4d9cb] bg-white px-2 py-1 text-sm"
                        aria-label="Search radius"
                      >
                        {RADIUS_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                        {!RADIUS_OPTIONS.some((o) => o.value === radius) && (
                          <option value={radius}>{radiusLabel(radius)}</option>
                        )}
                      </select>
                    </label>
                  </>
                ) : (
                  <span className="text-[#554a3f]">Showing all restaurants</span>
                )}
                {!pendingQuery && (
                  <button
                    type="button"
                    onClick={() => setChangingLocation(true)}
                    className="font-medium text-[#8a5a44] hover:underline"
                  >
                    {point ? "Change" : "Choose a location"}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      {locationError && (
        <p role="alert" className="rounded-xl border border-[#e8c9bc] bg-[#f9e7df] px-4 py-3 text-sm text-[#8a4330]">
          {locationError}
        </p>
      )}

      {needsLocation && <LocationPicker onSelect={(place) => chooseLocation(place)} onShowAll={browseAll} />}

      {assistantEnabled && (
        <section className="surface space-y-4 p-5 md:p-6">
          <h2 className="text-lg font-semibold">Order Assistant</h2>

          {assistantMessages.length === 0 ? (
            <p className="muted text-sm">
              Ask naturally, for example: "I want 2 Veggie Roll from Sushi Lab".
            </p>
          ) : (
            <div className="space-y-2">
              {assistantMessages.map((message, index) => (
                <div
                  key={`${message.role}-${index}`}
                  className={`rounded-xl px-3 py-2 text-sm ${
                    message.role === "user"
                      ? "ml-auto max-w-[95%] bg-[#f6ebe0] text-[#4a3f34]"
                      : "max-w-[95%] border border-[#e8dccf] bg-[#fffaf4] text-[#51463a]"
                  }`}
                >
                  {message.text}
                </div>
              ))}
            </div>
          )}

          {draftOrder && (
            <div className="surface-soft space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-[#3d3329]">
                  Draft from {draftOrder.restaurant.name}
                </p>
                <p className="text-sm font-semibold text-[#8a4330]">
                  ${draftOrder.total.toFixed(2)}
                </p>
              </div>
              <ul className="space-y-1 text-sm text-[#5a4e42]">
                {draftOrder.items.map((item, index) => (
                  <li key={`${item.name}-${index}`}>
                    {item.quantity} x {item.name}
                  </li>
                ))}
              </ul>
              <button onClick={openDraftOrder} className="btn-primary">
                Review And Place
              </button>
            </div>
          )}
        </section>
      )}

      {error && (
        <p className="rounded-xl border border-[#e8c9bc] bg-[#f9e7df] px-4 py-3 text-sm text-[#8a4330]">
          {error}
        </p>
      )}

      {!needsLocation && point && areaStatus === "importing" && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-xl border border-[#e4d6c6] bg-[#f8efe5] px-4 py-3 text-sm text-[#5f5143]"
        >
          <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-[#c8a993] border-t-transparent" aria-hidden="true" />
          <span>
            First time anyone has looked here — loading this area's restaurants from OpenStreetMap.
            This can take up to a minute; the list updates by itself.
          </span>
        </div>
      )}

      {!needsLocation && point && areaStatus === "failed" && restaurants.length === 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-[#e8c9bc] bg-[#f9e7df] px-4 py-3 text-sm text-[#8a4330]">
          <span>OpenStreetMap didn't respond, so this area couldn't be loaded yet.</span>
          <button type="button" className="font-semibold underline" onClick={() => setRefreshTick((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}

      {needsLocation ? null : loading || pendingQuery || (areaStatus === "importing" && restaurants.length === 0) ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="surface h-44 animate-pulse" />
          ))}
        </div>
      ) : restaurants.length === 0 ? (
        <div className="surface p-8 text-center">
          {point ? (
            <>
              <p className="text-lg font-semibold">
                No restaurants within {radiusLabel(radius)} of {location.label || "this location"}
              </p>
              <p className="muted mt-1 text-sm">
                {search.trim()
                  ? "Try another search term or a wider radius."
                  : "OpenStreetMap doesn't list any restaurants this close. Try a wider radius."}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {radius < MAX_RADIUS && (
                  <button type="button" className="btn-soft" onClick={() => changeRadius(MAX_RADIUS)}>
                    Search within {radiusLabel(MAX_RADIUS)}
                  </button>
                )}
                <button type="button" className="btn-soft" onClick={() => setChangingLocation(true)}>
                  Change location
                </button>
                <button type="button" className="btn-soft" onClick={browseAll}>
                  Browse all
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-lg font-semibold">No restaurants found</p>
              <p className="muted mt-1 text-sm">Try another search term.</p>
            </>
          )}
        </div>
      ) : (
        <>
          <p className="muted text-sm">
            {totalCount} restaurant{totalCount === 1 ? "" : "s"}
            {point ? ` within ${radiusLabel(radius)}, nearest first` : ""}
            {totalPages > 1 ? ` · showing ${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, totalCount)}` : ""}
          </p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {restaurants.map((rest) => (
              <RestaurantCard key={rest._id} rest={rest} />
            ))}
          </div>
        </>
      )}

      {/* Pagination controls */}
      {!loading && !needsLocation && totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            id="search-prev-page"
            className="btn-soft"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            ← Previous
          </button>
          <span className="text-sm text-[#75685c]">
            Page {page} of {totalPages}
          </span>
          <button
            id="search-next-page"
            className="btn-soft"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Next →
          </button>
        </div>
      )}
    </section>
  );
}
