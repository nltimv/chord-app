import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import type { SessionInfo } from "../lib/types";
import { Logo, Spinner } from "./ui";

export default function Login({ onLogin }: { onLogin: (s: SessionInfo) => void }) {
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
