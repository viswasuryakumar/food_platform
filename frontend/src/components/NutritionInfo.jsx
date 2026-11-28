import { useState } from "react";
import api from "../api/axiosInstance";

/**
 * On-demand nutrition estimate for a dish.
 *
 * Loaded only when asked for: the data comes from a rate-limited community API
 * (Open Food Facts), so fetching it for every menu item up front would be
 * wasteful and slow. The server caches each answer.
 */
export default function NutritionInfo({ dishName }) {
  const [state, setState] = useState({ status: "idle", nutrition: null });

  async function load() {
    setState({ status: "loading", nutrition: null });
    try {
      const res = await api.get("/api/restaurants/nutrition", { params: { q: dishName } });
      setState({ status: "done", nutrition: res.data?.nutrition || null });
    } catch {
      setState({ status: "error", nutrition: null });
    }
  }

  if (state.status === "idle") {
    return (
      <button
        type="button"
        onClick={load}
        className="mt-1 text-xs font-medium text-[#8a5a44] underline-offset-2 hover:underline"
      >
        Nutrition estimate
      </button>
    );
  }

  if (state.status === "loading") {
    return <p className="muted mt-1 text-xs">Looking up nutrition…</p>;
  }

  if (state.status === "error") {
    return (
      <p className="muted mt-1 text-xs">
        Nutrition data is unavailable right now.{" "}
        <button type="button" onClick={load} className="font-medium underline">
          Try again
        </button>
      </p>
    );
  }

  const n = state.nutrition;
  if (!n) return <p className="muted mt-1 text-xs">No nutrition data found for this dish.</p>;

  const macro = (label, value) => (value == null ? null : `${label} ${value} g`);
  const parts = [`${n.kcal} kcal`, macro("protein", n.proteinG), macro("carbs", n.carbsG), macro("fat", n.fatG)]
    .filter(Boolean)
    .join(" · ");

  return (
    <p className="muted mt-1 text-xs">
      <span className="font-medium text-[#5f5143]">Approx. per 100 g:</span> {parts}
      <span className="block">
        Estimate from a similar product{n.matchedProduct ? ` (“${n.matchedProduct}”)` : ""} on Open Food
        Facts, not this kitchen’s recipe.
      </span>
    </p>
  );
}
