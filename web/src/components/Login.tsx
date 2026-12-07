import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import type { SessionInfo } from "../lib/types";
import { Logo, Spinner } from "./ui";

/** Why single sign-on sent the browser back without logging in (?signin=…). */
export const SIGN_IN_PROBLEMS: Record<string, string> = {
  denied: "You weren't let in: logging in was cancelled, or this account isn't allowed to use this Chordlark (ask the person who runs it).",
  expired: "Logging in took too long or was interrupted. Try again.",
  failed: "Logging in didn't work. Try again; if it keeps failing, the person who runs Chordlark can see why in its log.",
};

/** The reason in the address bar, if any, removed from it so a reload doesn't show it again. */
function takeSignInProblem(): string | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("signin");
  if (!code) return null;
  params.delete("signin");
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : ""));
  return SIGN_IN_PROBLEMS[code] ?? SIGN_IN_PROBLEMS.failed;
}

export default function Login({ session, onLogin }: { session: SessionInfo; onLogin: (s: SessionInfo) => void }) {
  return session.auth === "oidc" ? <SingleSignOn provider={session.provider_name ?? null} /> : <PasswordLogin onLogin={onLogin} />;
}

function SingleSignOn({ provider }: { provider: string | null }) {
  const [problem] = useState(takeSignInProblem);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <div className="card w-full max-w-sm space-y-4 p-6">
        <Logo />
        <p className="text-sm text-stone-600 dark:text-stone-300">Log in to open your songs.</p>
        {problem && <p className="text-sm text-red-700 dark:text-red-400" role="alert">{problem}</p>}
        {/* A page navigation, not an API call: the server sends the browser on to the provider. */}
        <a href="/api/auth/login" className="btn-primary w-full" onClick={() => setBusy(true)} aria-disabled={busy}>
          {busy && <Spinner />} {provider ? `Log in with ${provider}` : "Log in"}
        </a>
      </div>
    </div>
  );
}

function PasswordLogin({ onLogin }: { onLogin: (s: SessionInfo) => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogin(await api.login(password));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4 p-6">
        <Logo />
        <p className="text-sm text-stone-600 dark:text-stone-300">Enter the password to open your songs.</p>
        <div>
          <label htmlFor="password" className="mb-1 block text-sm font-medium">Password</label>
          <input id="password" type="password" className="input" autoComplete="current-password" autoFocus
            value={password} onChange={(e) => setPassword(e.target.value)} required />
        </div>
        {error && <p className="text-sm text-red-700 dark:text-red-400" role="alert">{error}</p>}
        <button className="btn-primary w-full" disabled={busy || !password}>
          {busy && <Spinner />} Log in
        </button>
      </form>
    </div>
  );
}
