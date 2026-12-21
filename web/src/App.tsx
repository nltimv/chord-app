import { useCallback, useEffect, useState } from "react";
import Backdrop from "./components/Backdrop";
import Library from "./components/Library";
import Login from "./components/Login";
import SongPage from "./components/SongPage";
import { Logo } from "./components/ui";
import { api, setUnauthorizedHandler } from "./lib/api";
import type { SessionInfo } from "./lib/types";
import { describeVersion } from "./lib/version";
import { Link, navigate, usePath } from "./router";

export default function App() {
  return (
    <>
      <Backdrop />
      <Page />
    </>
  );
}

function Page() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = usePath();

  const load = useCallback(() => {
    api.session().then(setSession).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
    setUnauthorizedHandler(() => setSession((s) => (s ? { ...s, authenticated: false } : s)));
  }, [load]);

  if (error)
    return (
      <Centered>
        <p className="text-stone-600 dark:text-stone-300">{error}</p>
        <button className="btn-outline mt-4" onClick={() => { setError(null); load(); }}>
          Try again
        </button>
      </Centered>
    );
  if (!session) return <Centered><Logo /></Centered>;
  if (!session.authenticated) return <Login session={session} onLogin={setSession} />;

  const songMatch = /^\/songs\/([^/]+)\/?$/.exec(path);
  return (
    <div className="min-h-dvh">
      <header className="no-print border-b border-stone-200 bg-white/80 backdrop-blur dark:border-stone-800 dark:bg-stone-950/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-2.5">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <Logo />
          </Link>
          {session.auth !== "none" && (
            <div className="flex min-w-0 items-center gap-2">
              {session.user && (
                <span className="truncate text-sm text-stone-600 dark:text-stone-300" title={session.user.email ?? undefined}
                  data-testid="signed-in-as">
                  {session.user.name || session.user.email}
                </span>
              )}
              <button
                className="btn-quiet shrink-0"
                onClick={async () => {
                  await api.logout().catch(() => undefined);
                  navigate("/", true);
                  setSession({ ...session, authenticated: false, user: null });
                }}
              >
                Log out
              </button>
            </div>
          )}
        </div>
      </header>
      <main className="page-surface mx-auto max-w-6xl px-4 pb-16 print:max-w-none print:px-0">
        {songMatch ? (
          <SongPage key={songMatch[1]} songId={decodeURIComponent(songMatch[1])} config={session.config!} />
        ) : (
          <Library config={session.config!} />
        )}
      </main>
      <Footer version={session.config?.version} />
    </div>
  );
}

/** Which version this is, so it's clear what's deployed. */
function Footer({ version }: { version: string | undefined }) {
  const text = describeVersion(version);
  if (!text) return null;
  return (
    <footer className="no-print mx-auto max-w-6xl px-4 py-5 text-center text-xs text-stone-500 dark:text-stone-400"
      data-testid="app-version">
      {text}
    </footer>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh flex-col items-center justify-center p-6 text-center">{children}</div>;
}
