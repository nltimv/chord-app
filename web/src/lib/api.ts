// A small client for the JSON API under /api. Errors carry the server's plain message.
import type {
  Analysis, ChordSheet, ChordsView, ImportJob, SessionInfo, Song, SongDetail,
} from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let csrfToken = "";
let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

async function request<T>(method: string, url: string, body?: unknown,
  headers: Record<string, string> = {}): Promise<T> {
  const h: Record<string, string> = { ...headers };
  if (method !== "GET") h["X-CSRF-Token"] = csrfToken;
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(url, { method, headers: h, body: payload, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  if (res.status === 401 && onUnauthorized && !url.endsWith("/login")) onUnauthorized();
  if (!res.ok) {
    let msg = `Request failed (${res.status}).`;
    try {
      const j = await res.json();
      if (typeof j.detail === "string") msg = j.detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  async session(): Promise<SessionInfo> {
    const s = await request<SessionInfo>("GET", "/api/session");
    csrfToken = s.csrf_token;
    return s;
  },
  async login(password: string): Promise<SessionInfo> {
    await request("POST", "/api/login", { password });
    return api.session();
  },
  logout: () => request("POST", "/api/logout"),

  listSongs: (q = "", cursor: string | null = null) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (cursor) p.set("cursor", cursor);
    return request<{ songs: Song[]; next_cursor: string | null }>("GET", `/api/songs?${p}`);
  },
  getSong: (id: string) => request<SongDetail>("GET", `/api/songs/${encodeURIComponent(id)}`),
  renameSong: (id: string, title: string) =>
    request<SongDetail>("PATCH", `/api/songs/${encodeURIComponent(id)}`, { title }),
  deleteSong: (id: string) => request<void>("DELETE", `/api/songs/${encodeURIComponent(id)}`),

  /** Find the chords (again). "edited": on the beats of the saved edited chords. */
  startAnalysis: (songId: string, beats: "found" | "edited" = "found") =>
    request<Analysis>("POST", `/api/songs/${encodeURIComponent(songId)}/analyses`, beats === "edited" ? { beats } : {}),
  getAnalysis: (id: string) => request<Analysis>("GET", `/api/analyses/${encodeURIComponent(id)}`),
  getAnalysisSheet: (id: string) =>
    request<ChordSheet>("GET", `/api/analyses/${encodeURIComponent(id)}/sheet`),
  cancelAnalysis: (id: string) =>
    request<Analysis>("DELETE", `/api/analyses/${encodeURIComponent(id)}`),

  getChords: (songId: string) =>
    request<ChordsView>("GET", `/api/songs/${encodeURIComponent(songId)}/chords`),
  saveChords: (songId: string, sheet: ChordSheet, version: number) =>
    request<ChordsView>("PUT", `/api/songs/${encodeURIComponent(songId)}/chords`, sheet,
      { "If-Match": String(version) }),
  setChecked: (songId: string, checked: boolean, version: number) =>
    request<ChordsView>("PUT", `/api/songs/${encodeURIComponent(songId)}/chords/checked`, { checked },
      { "If-Match": String(version) }),
  resetChords: (songId: string, version: number) =>
    request<ChordsView>("DELETE", `/api/songs/${encodeURIComponent(songId)}/chords/edits`,
      undefined, { "If-Match": String(version) }),

  startImport: (url: string, keepVideo: boolean) =>
    request<ImportJob>("POST", "/api/imports", { url, keep_video: keepVideo }),
  getImport: (id: string) => request<ImportJob>("GET", `/api/imports/${encodeURIComponent(id)}`),
};

export function mediaUrl(songId: string): string {
  return `/api/songs/${encodeURIComponent(songId)}/media`;
}

/** Upload with progress (fetch can't report upload progress, XHR can). */
export function uploadSong(file: File, onProgress: (fraction: number) => void,
  signal?: AbortSignal): Promise<SongDetail> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/songs");
    xhr.setRequestHeader("X-CSRF-Token", csrfToken);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: { detail?: string } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status === 201) resolve(body as SongDetail);
      else {
        if (xhr.status === 401 && onUnauthorized) onUnauthorized();
        reject(new ApiError(xhr.status, body?.detail ?? `Upload failed (${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "The upload was interrupted. Try again."));
    xhr.onabort = () => reject(new ApiError(0, "Upload cancelled."));
    signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    form.append("file", file, file.name);
    xhr.send(form);
  });
}

export interface ProgressEvent {
  event: "stage" | "done" | "failed" | "cancelled";
  stage?: string;
  text?: string;
  progress?: number;
  error?: string;
  queue_position?: number | null;
}

/** Follow an analysis with server-sent events. Returns a function that stops listening. */
export function followAnalysis(id: string, onEvent: (e: ProgressEvent) => void): () => void {
  const es = new EventSource(`/api/analyses/${encodeURIComponent(id)}/events`);
  const handle = (name: ProgressEvent["event"]) => (ev: MessageEvent) => {
    let data = {};
    try {
      data = JSON.parse(ev.data);
    } catch {
      /* ignore */
    }
    onEvent({ event: name, ...data });
    if (name !== "stage") es.close();
  };
  for (const n of ["stage", "done", "failed", "cancelled"] as const) es.addEventListener(n, handle(n));
  return () => es.close();
}
