import { useEffect, useRef, useState } from "react";
import { shortOrderRef } from "../lib/orderFormat";

/**
 * Shows a short order reference instead of the raw 24-character database id.
 * Clicking it copies the full id, which is what support or an admin would need.
 */
export default function OrderIdButton({ id, className = "" }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(String(id));
      setCopied(true);
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard can be unavailable (insecure context, denied permission).
      window.prompt("Order ID", String(id));
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title="Copy full order ID"
      aria-label={`Order ${shortOrderRef(id)}. Copy full order ID`}
      className={`inline-flex items-center gap-1.5 rounded-full border border-[#eadfce] bg-white/70 px-2.5 py-1 text-xs font-medium text-[#6b5f52] transition hover:border-[#d9c9b2] hover:text-[#2e2721] ${className}`}
    >
      <span aria-live="polite">{copied ? "ID copied" : `Order ${shortOrderRef(id)}`}</span>
      {!copied && (
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="12" height="12" rx="2" />
          <path d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      )}
    </button>
  );
}
