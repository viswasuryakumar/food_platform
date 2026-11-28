import { Link } from "react-router-dom";
import { formatAway } from "../lib/location";

export default function RestaurantCard({ rest }) {
  return (
    <article className="surface flex h-full flex-col overflow-hidden">
      {rest.image ? (
        <div className="relative h-36">
          <img src={rest.image} alt="" loading="lazy" className="h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#1f1a15]/80 via-[#1f1a15]/20 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#f1e6d8]">
              {rest.cuisine || "Campus Kitchen"}
            </p>
            <h3 className="mt-0.5 text-xl font-semibold text-white">{rest.name}</h3>
          </div>
        </div>
      ) : (
        <div className="m-5 mb-0 rounded-xl border border-[#e8dccf] bg-gradient-to-r from-[#f5ece2] via-[#f3e8db] to-[#efe2d4] p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#7c6f62]">{rest.cuisine || "Campus Kitchen"}</p>
          <h3 className="mt-1 text-xl font-semibold text-[#2f2922]">{rest.name}</h3>
        </div>
      )}

      <div className="flex flex-1 flex-col p-5">
        <p className="muted text-sm">{rest.address}</p>

        <div className="mt-auto flex items-center justify-between pt-4">
          <span className="text-xs uppercase tracking-wide text-[#8a7d6f]">
            {Number.isFinite(rest.distanceM)
              ? formatAway(rest.distanceM)
              : rest.location?.coordinates?.length === 2
                ? "Live tracking"
                : "Open now"}
          </span>
          <Link to={`/order/${rest._id}`} className="btn-primary">
            Order
          </Link>
        </div>
      </div>
    </article>
  );
}
