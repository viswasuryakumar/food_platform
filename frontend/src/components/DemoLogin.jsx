import { useState } from "react";
import { useDispatch } from "react-redux";
import { useNavigate } from "react-router-dom";
import api from "../api/axiosInstance";
import { login } from "../redux/authSlice";
import { DEMO_ACCOUNTS, DEMO_ENABLED } from "../lib/demo";

/**
 * One-click sign-in to the public demo accounts, with the credentials shown
 * so visitors can also type them on the sign-in form.
 */
export default function DemoLogin({ onFill, className = "" }) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  if (!DEMO_ENABLED) return null;

  async function signIn(account) {
    setBusy(account.id);
    setError("");
    try {
      const res = await api.post("/api/auth/login", { email: account.email, password: account.password });
      dispatch(login({ token: res.data.token, user: res.data.user }));
      navigate(account.landing);
    } catch (err) {
      setError(err.apiMessage || "The demo account isn't available right now. Please try again shortly.");
      setBusy("");
    }
  }

  return (
    <div className={`rounded-2xl border border-[#e4d6c6] bg-white/80 p-5 shadow-sm ${className}`}>
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#9e4d35]">Try the live demo</p>
      <p className="muted mt-1 text-sm">No sign-up needed. Pick a role:</p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {DEMO_ACCOUNTS.map((account) => (
          <div key={account.id} className="surface-soft flex flex-col p-3">
            <p className="font-semibold text-[#2f2922]">{account.label}</p>
            <p className="muted mt-1 flex-1 text-xs leading-5">{account.description}</p>
            <button
              type="button"
              onClick={() => signIn(account)}
              className="btn-primary mt-3 w-full"
              disabled={Boolean(busy)}
            >
              {busy === account.id ? "Signing in…" : `Enter as ${account.label.toLowerCase()}`}
            </button>
            <dl className="mt-3 space-y-0.5 text-xs text-[#5f5143]">
              <div className="flex gap-1.5">
                <dt className="muted">Email</dt>
                <dd className="select-all font-mono">{account.email}</dd>
              </div>
              <div className="flex gap-1.5">
                <dt className="muted">Password</dt>
                <dd className="select-all font-mono">{account.password}</dd>
              </div>
            </dl>
            {onFill && (
              <button
                type="button"
                onClick={() => onFill(account)}
                className="mt-2 self-start text-xs font-medium text-[#8a5a44] hover:underline"
              >
                Fill the sign-in form
              </button>
            )}
          </div>
        ))}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-[#8a4330]">
          {error}
        </p>
      )}
    </div>
  );
}
