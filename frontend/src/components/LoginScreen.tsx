import { Disc3, Lock } from "lucide-react";
import { FormEvent, useState } from "react";
import { api } from "../lib/api";
import type { AuthStatusResponse } from "../types";

interface LoginScreenProps {
  passwordLoginEnabled: boolean;
  onSuccess: (status: AuthStatusResponse) => void;
}

export function LoginScreen({ passwordLoginEnabled, onSuccess }: LoginScreenProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError("Enter both username and password.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const status = await api.login(username.trim(), password);
      onSuccess(status);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-[100dvh] items-center justify-center overflow-y-auto bg-[#0b0d12] px-4 py-6 text-slate-100">
      <div className="w-full max-w-sm rounded-2xl border border-[#222938] bg-[#131720] p-6 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 ring-1 ring-amber-500/30">
            <Disc3 className="h-5 w-5 text-amber-400" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-white">Vinyl Dashboard</h1>
            <p className="text-xs text-slate-400">Authentication required</p>
          </div>
        </div>

        {passwordLoginEnabled ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="vinyl-username"
                className="block text-xs font-medium text-slate-300"
              >
                Username
              </label>
              <input
                id="vinyl-username"
                name="username"
                type="text"
                autoComplete="username"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl border border-[#2a3347] bg-[#0b0d12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                placeholder="admin"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="vinyl-password"
                className="block text-xs font-medium text-slate-300"
              >
                Password
              </label>
              <input
                id="vinyl-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-[#2a3347] bg-[#0b0d12] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                placeholder="Enter password"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
            >
              <Lock className="h-4 w-4" />
              {submitting ? "Signing in..." : "Sign in"}
            </button>
          </form>
        ) : (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            Access is restricted by an upstream authentication proxy or API token. Password login is
            not enabled on this instance.
          </div>
        )}
      </div>
    </div>
  );
}
