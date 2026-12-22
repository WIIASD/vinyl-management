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
    <div className="listening-stage flex h-[100dvh] items-center justify-center overflow-y-auto px-4 py-6 text-ink">
      <div className="w-full max-w-sm rounded-[3px] border border-ink/[0.14] bg-surface p-7 shadow-[0_24px_60px_rgba(0,0,0,0.65)]">
        <div className="mb-6 flex items-center gap-3 border-b border-ink/[0.1] pb-5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[2px] border border-accent/40 bg-accent/10">
            <Disc3 className="h-5 w-5 text-accent" />
          </div>
          <div>
            <h1 className="font-serif text-xl font-medium tracking-tight text-ink">
              Vinyl Archive
            </h1>
            <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-dim">
              Authentication required
            </p>
          </div>
        </div>

        {passwordLoginEnabled ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="vinyl-username"
                className="block font-mono text-[10px] uppercase tracking-[0.08em] text-muted"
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
                className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-2 text-sm text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                placeholder="admin"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="vinyl-password"
                className="block font-mono text-[10px] uppercase tracking-[0.08em] text-muted"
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
                className="w-full rounded-[2px] border border-ink/[0.16] bg-canvas-deep px-3 py-2 text-sm text-ink placeholder:text-dim focus:border-accent focus:outline-none"
                placeholder="Enter password"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-[2px] border border-loss/40 border-l-2 border-l-loss bg-loss/10 px-3 py-2 text-xs text-[#f0b4ab]"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-[2px] bg-accent px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.08em] text-canvas transition hover:bg-[#e0ae66] disabled:opacity-50"
            >
              <Lock className="h-3.5 w-3.5" />
              {submitting ? "Signing in..." : "Sign in"}
            </button>
          </form>
        ) : (
          <div className="rounded-[2px] border border-accent/30 border-l-2 border-l-accent bg-canvas-deep p-3.5 text-xs leading-relaxed text-muted">
            Access is restricted by an upstream authentication proxy or API token. Password login is
            not enabled on this instance.
          </div>
        )}
      </div>
    </div>
  );
}
