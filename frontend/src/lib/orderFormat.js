/**
 * Human-readable timestamp for an order, e.g. "Fri, Nov 13 · 8:30 PM".
 * The year is only shown when it differs from the current one.
 */
export function formatOrderDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const sameYear = date.getFullYear() === new Date().getFullYear();
  const day = date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day} · ${time}`;
}

/** Short reference customers can read out, e.g. "#96C519". */
export function shortOrderRef(id) {
  return `#${String(id || "").slice(-6).toUpperCase()}`;
}
