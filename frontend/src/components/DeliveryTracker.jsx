import { lazy, Suspense, useEffect, useState } from "react";
import { formatDistance, formatMinutes, pointAlongRoute, progressAt } from "../lib/geo";

// Leaflet is ~150 kB; only orders that actually have a map should pay for it.
const DeliveryMap = lazy(() => import("./DeliveryMap"));

const FRAME_MS = 250;

/**
 * Animates the courier between server updates.
 *
 * Position is derived from the stored plan and the clock. `clockOffsetMs` is
 * the difference between the server's clock and this device's, measured from
 * live WebSocket frames, so a phone with a wrong clock still shows the courier
 * in the right place.
 */
function useCourierProgress(delivery, inTransit, clockOffsetMs) {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!inTransit || !delivery?.startedAt || !delivery?.etaAt) return undefined;

    const update = () =>
      setProgress(progressAt(delivery.startedAt, delivery.etaAt, Date.now() + clockOffsetMs));

    update();
    const timer = setInterval(update, FRAME_MS);
    return () => clearInterval(timer);
  }, [delivery?.startedAt, delivery?.etaAt, inTransit, clockOffsetMs]);

  return progress;
}

function Stat({ label, value }) {
  return (
    <div className="surface-soft px-3 py-2">
      <p className="text-[11px] uppercase tracking-wide text-[#8a7c6d]">{label}</p>
      <p className="text-sm font-semibold text-[#2e2721]">{value}</p>
    </div>
  );
}

export default function DeliveryTracker({ order, status, clockOffsetMs = 0 }) {
  const delivery = order?.delivery;
  const inTransit = status === "on-the-way" && Boolean(delivery?.route?.length);
  const delivered = status === "delivered";

  const liveProgress = useCourierProgress(delivery, inTransit, clockOffsetMs);
  const progress = delivered ? 1 : inTransit ? liveProgress : 0;

  if (!order?.restaurantLocation || !order?.dropoff) return null;

  const showCourier = Boolean(delivery?.route?.length) && (inTransit || delivered);
  const courier = showCourier ? pointAlongRoute(delivery.route, progress) : null;

  const remainingS = delivery?.estimatedS ? delivery.estimatedS * (1 - progress) : null;
  const weather = delivery?.weather;
  const weatherDelay = weather?.delayFactor > 1 ? Math.round((weather.delayFactor - 1) * 100) : 0;

  let headline = "The courier will appear here once your order is on the way.";
  if (inTransit) headline = progress >= 1 ? "Your courier is arriving now." : "Your courier is on the way.";
  if (delivered) headline = "Delivered. Enjoy your meal!";

  return (
    <div className="surface p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">Delivery</h2>
        <p className="muted text-sm" aria-live="polite">
          {headline}
        </p>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="From" value={order.restaurantName || "Restaurant"} />
        <Stat label="To" value={order.dropoff.label || "Drop-off"} />
        {delivery?.distanceM != null && <Stat label="Distance" value={formatDistance(delivery.distanceM)} />}
        {inTransit && remainingS != null && (
          <Stat label="Arriving in" value={progress >= 1 ? "Now" : `about ${formatMinutes(remainingS)}`} />
        )}
        {delivered && delivery?.estimatedS != null && (
          <Stat label="Trip time" value={formatMinutes(delivery.estimatedS)} />
        )}
        {weather && (
          <Stat
            label="Weather"
            value={
              `${weather.label}` +
              (Number.isFinite(weather.temperatureC) ? `, ${Math.round(weather.temperatureC)}°C` : "") +
              (weatherDelay ? ` (+${weatherDelay}% time)` : "")
            }
          />
        )}
      </div>

      {inTransit && (
        <div
          className="mt-4 h-2 overflow-hidden rounded-full bg-[#efe4d6]"
          role="progressbar"
          aria-label="Delivery progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div className="h-full rounded-full bg-[#b4583c]" style={{ width: `${progress * 100}%` }} />
        </div>
      )}

      <div className="mt-4 overflow-hidden rounded-xl border border-[#eadfce]">
        <Suspense fallback={<div className="delivery-map animate-pulse bg-[#f3e9dc]" />}>
          <DeliveryMap
            restaurant={order.restaurantLocation}
            dropoff={order.dropoff}
            route={delivery?.route}
            courier={courier}
            restaurantName={order.restaurantName}
          />
        </Suspense>
      </div>

      <p className="muted mt-3 text-xs">
        Demo courier: the trip is simulated and played back faster than real time.
        {delivery?.routeSource === "straight-line" && " Road routing was unavailable, so the path is a straight line."}
      </p>
    </div>
  );
}
