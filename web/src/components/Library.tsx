import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { api, ApiError, uploadSong } from "../lib/api";
import { soundingKey } from "../lib/display";
import { formatDate, formatSize, formatTime } from "../lib/format";
import { forgetPrefs } from "../lib/prefs";
import { formatTuning, offStandard } from "../lib/theory";
import type { ImportJob, SessionInfo, Song } from "../lib/types";
import { Link, navigate } from "../router";
import { Banner, ProgressBar, Spinner } from "./ui";

type Config = NonNullable<SessionInfo["config"]>;

interface UploadItem {
  id: number;
  name: string;
  size: number;
  progress: number;
  state: "uploading" | "processing" | "done" | "failed";
  error?: string;
}

const ACCEPT = "audio/*,video/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.opus,.mp4,.mov,.webm,.mkv";

export default function Library({ config }: { config: Config }) {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const queryRef = useRef(query);
  queryRef.current = query;

  const load = useCallback(async (q: string) => {
    try {
      const r = await api.listSongs(q);
      if (queryRef.current !== q) return; // a newer search is on its way
      setSongs(r.songs);
      setCursor(r.next_cursor);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(query), query ? 250 : 0);
    return () => clearTimeout(t);
  }, [query, load]);

  // Refresh while chords are being found, so the state shown stays current.
  const busy = songs?.some((s) => s.analysis && ["queued", "running"].includes(s.analysis.state));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => load(queryRef.current), 4000);
    return () => clearInterval(t);
  }, [busy, load]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const r = await api.listSongs(query, cursor);
      setSongs((s) => [...(s ?? []), ...r.songs]);
      setCursor(r.next_cursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const upload = async (files: File[]) => {
    const maxBytes = config.max_upload_mb * 1024 * 1024;
    let opened = false;
    for (const file of files) {
      const id = Math.random();
      const item: UploadItem = { id, name: file.name, size: file.size, progress: 0, state: "uploading" };
      const update = (p: Partial<UploadItem>) =>
        setUploads((us) => us.map((u) => (u.id === id ? { ...u, ...p } : u)));
      setUploads((us) => [...us, item]);
      if (file.size > maxBytes) {
        update({ state: "failed", error: `This file is too big. The limit is ${config.max_upload_mb} MB.` });
        continue;
      }
      try {
        const song = await uploadSong(file, (p) => update({ progress: p, state: p >= 1 ? "processing" : "uploading" }));
        update({ state: "done", progress: 1 });
        setTimeout(() => setUploads((us) => us.filter((u) => u.id !== id)), 1500);
        if (files.length === 1 && !opened) {
          opened = true;
          navigate(`/songs/${encodeURIComponent(song.id)}`);
          return;
        }
        load(queryRef.current);
      } catch (e) {
        update({ state: "failed", error: (e as Error).message });
      }
    }
  };

  return (
    <div className="space-y-6 py-6">
      <DropZone onFiles={upload} maxMb={config.max_upload_mb} maxMinutes={config.max_song_minutes} />

      {uploads.length > 0 && (
        <ul className="space-y-2" aria-label="Uploads">
          {uploads.map((u) => (
            <li key={u.id} className="card p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate font-medium">{u.name}</span>
                <span className="shrink-0 text-stone-500">
                  {u.state === "uploading" && `${Math.round(u.progress * 100)}% of ${formatSize(u.size)}`}
                  {u.state === "processing" && "Preparing the song…"}
                  {u.state === "done" && "Added"}
                  {u.state === "failed" && (
                    <button className="btn-quiet px-2 py-0.5" onClick={() => setUploads((us) => us.filter((x) => x.id !== u.id))}>
                      Dismiss
                    </button>
                  )}
                </span>
              </div>
              {u.state === "failed" ? (
                <p className="text-sm text-red-700 dark:text-red-400" role="alert">{u.error}</p>
              ) : (
                <ProgressBar value={u.state === "uploading" ? u.progress : 1} label={`Uploading ${u.name}`} />
              )}
            </li>
          ))}
        </ul>
      )}

      {config.youtube_import && <YouTubeImport />}

      <section aria-labelledby="songs-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 id="songs-heading" className="text-xl font-semibold tracking-tight">Your songs</h1>
          <input type="search" className="input max-w-xs" placeholder="Search songs" aria-label="Search songs"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {error && <Banner tone="error" action={<button className="btn-outline" onClick={() => load(query)}>Try again</button>}>{error}</Banner>}
        {songs === null && !error && <div className="flex justify-center py-10"><Spinner className="h-6 w-6 text-lark-600" /></div>}
        {songs?.length === 0 && (
          <p className="py-8 text-center text-stone-500">
            {query ? "No songs match your search." : "No songs yet. Add one above to find its chords."}
          </p>
        )}
        {songs && songs.length > 0 && (
          <ul className="divide-y divide-stone-200 overflow-hidden rounded-2xl border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
            {songs.map((s) => (
              <SongRow key={s.id} song={s}
                onChange={(n) => setSongs((all) => all?.map((x) => (x.id === n.id ? n : x)) ?? null)}
                onDelete={() => setSongs((all) => all?.filter((x) => x.id !== s.id) ?? null)} />
            ))}
          </ul>
        )}
        {cursor && (
          <div className="flex justify-center">
            <button className="btn-outline" onClick={loadMore} disabled={loadingMore}>
              {loadingMore && <Spinner />} Show more
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

function DropZone({ onFiles, maxMb, maxMinutes }: { onFiles: (f: File[]) => void; maxMb: number; maxMinutes: number }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) onFiles(files);
  };
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={`rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors ${over
        ? "border-lark-500 bg-lark-50 dark:bg-lark-950/30"
        : "border-stone-300 bg-white dark:border-stone-700 dark:bg-stone-900"}`}
    >
      <p className="text-base font-medium">Drop a song here</p>
      <p className="mt-1 text-sm text-stone-500 dark:text-stone-400">
        Audio or video, up to {maxMb} MB and {maxMinutes} minutes.
      </p>
      <button className="btn-primary mt-4" onClick={() => input.current?.click()}>Choose a file</button>
      <input ref={input} type="file" accept={ACCEPT} multiple className="sr-only" data-testid="file-input"
        aria-label="Choose a song file"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) onFiles(files);
        }} />
    </div>
  );
}

function stateChip(s: Song) {
  const a = s.analysis;
  if (a?.state === "queued") return <span className="chip">Waiting…</span>;
  if (a?.state === "running") return <span className="chip bg-lark-100 text-lark-800 dark:bg-lark-900 dark:text-lark-100">Finding chords {Math.round(a.progress * 100)}%</span>;
  if (s.has_chords) return <span className="chip bg-lark-50 text-lark-800 dark:bg-lark-950 dark:text-lark-200">Chords ready</span>;
  if (a?.state === "failed") return <span className="chip bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300">Couldn't find chords</span>;
  return <span className="chip">No chords yet</span>;
}

function SongRow({ song, onChange, onDelete }: { song: Song; onChange: (s: Song) => void; onDelete: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(song.title);
  const [error, setError] = useState<string | null>(null);
  const key = soundingKey(song.key, 0);

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const s = await api.renameSong(song.id, title);
      onChange({ ...song, title: s.title });
      setRenaming(false);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete "${song.title}"? Its file and chords are removed for good.`)) return;
    try {
      await api.deleteSong(song.id);
      forgetPrefs(song.id);
      onDelete();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        forgetPrefs(song.id);
        onDelete();
      }
      else setError((err as Error).message);
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        {renaming ? (
          <form onSubmit={rename} className="flex gap-2">
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus
              aria-label="Song title" maxLength={200} required />
            <button className="btn-primary">Save</button>
            <button type="button" className="btn-quiet" onClick={() => { setRenaming(false); setTitle(song.title); }}>Cancel</button>
          </form>
        ) : (
          <Link href={`/songs/${encodeURIComponent(song.id)}`} className="block truncate font-medium hover:text-lark-700 dark:hover:text-lark-300">
            {song.title}
          </Link>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
          <span>{formatTime(song.duration_s)}</span>
          {key && <span>Key {key}</span>}
          {song.tempo_bpm && <span>{Math.round(song.tempo_bpm)} BPM</span>}
          {offStandard(song.tuning_hz) && <span title="Not tuned to A = 440 Hz">{formatTuning(song.tuning_hz)}</span>}
          {song.kind === "video" && <span>Video</span>}
          <span>{formatDate(song.created_at)}</span>
          {stateChip(song)}
        </div>
        {error && <p className="mt-1 text-sm text-red-700 dark:text-red-400" role="alert">{error}</p>}
      </div>
      {!renaming && (
        <div className="flex gap-1">
          <button className="btn-quiet" onClick={() => setRenaming(true)} aria-label={`Rename ${song.title}`}>Rename</button>
          <button className="btn-danger" onClick={remove} aria-label={`Delete ${song.title}`}>Delete</button>
        </div>
      )}
    </li>
  );
}

function YouTubeImport() {
  const [url, setUrl] = useState("");
  const [keepVideo, setKeepVideo] = useState(false);
  const [job, setJob] = useState<ImportJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!job || job.state === "done" || job.state === "failed") return;
    const t = setInterval(async () => {
      try {
        const j = await api.getImport(job.id);
        setJob(j);
        if (j.state === "done" && j.song_id) navigate(`/songs/${encodeURIComponent(j.song_id)}`);
      } catch (e) {
        setError((e as Error).message);
        setJob(null);
      }
    }, 1000);
    return () => clearInterval(t);
  }, [job]);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      setJob(await api.startImport(url.trim(), keepVideo));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const active = job && (job.state === "queued" || job.state === "running");
  return (
    <details className="card group p-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium">
        <span>Import from YouTube <span className="chip ml-1 bg-glow-200/60 text-amber-900 dark:bg-amber-900/50 dark:text-amber-100">Experimental</span></span>
        <span className="text-stone-400 transition-transform group-open:rotate-180" aria-hidden="true">▾</span>
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-sm text-stone-600 dark:text-stone-300">
          Only import videos you have the right to use. This downloads from YouTube with yt-dlp, so it
          needs internet access and may stop working when YouTube changes something.
        </p>
        <form onSubmit={start} className="flex flex-wrap gap-2">
          <input className="input min-w-0 flex-1 basis-64" type="url" inputMode="url" placeholder="https://www.youtube.com/watch?v=…"
            aria-label="YouTube link" value={url} onChange={(e) => setUrl(e.target.value)} required disabled={!!active} />
          <button className="btn-primary" disabled={!!active || !url.trim()}>{active && <Spinner />} Import</button>
        </form>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={keepVideo} onChange={(e) => setKeepVideo(e.target.checked)} disabled={!!active} />
          Keep the video (otherwise only the sound is kept)
        </label>
        {active && (
          <div className="space-y-1">
            <p className="text-sm text-stone-600 dark:text-stone-300">{job.state === "queued" ? "Waiting to start…" : "Downloading…"}</p>
            <ProgressBar value={job.progress} label="Import progress" />
          </div>
        )}
        {job?.state === "failed" && <Banner tone="error">{job.error ?? "The import failed."}</Banner>}
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </details>
  );
}
