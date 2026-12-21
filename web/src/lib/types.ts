// Mirrors src/chordlark/sheet.py (the ChordSheet model) and the API's JSON.

export type Mode = "major" | "minor";

export interface Key {
  tonic: string;
  mode: Mode;
  confidence: number;
}

/** A part of the song in its own key (only when the key changes). */
export interface KeyRegion {
  start: number;
  end: number;
  tonic: string;
  mode: Mode;
  confidence: number;
}

export interface ChordSegment {
  start: number;
  end: number;
  label: string;
  confidence: number;
  alts: [string, number][];
}

export interface Section {
  start: number;
  end: number;
  name: string;
}

export interface ChordSheet {
  version: 1;
  duration_s: number;
  tempo_bpm: number | null;
  tuning_hz?: number | null; // what A is tuned to in the recording (missing in sheets before 0.4)
  beats_per_bar: number | null;
  bar_offset: number;
  key: Key | null; // the main key (where the key changes: the one most of the song is in)
  keys?: KeyRegion[]; // empty (or missing, in older sheets) when the song keeps one key
  beats: number[];
  downbeats: number[];
  chords: ChordSegment[];
  sections: Section[];
  made_with: { chords: string | null; beats: string | null; separation: string | null; helper: string | null };
}

export type AnalysisState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface AnalysisSummary {
  id: string;
  state: AnalysisState;
  quality: string; // "standard"; "fast" in analyses from before 0.3
  stage: string | null;
  progress: number;
}

export interface Analysis extends AnalysisSummary {
  song_id: string;
  stage_text: string | null;
  error: string | null;
  estimate_s: number | null;
  seconds: number | null;
  made_with: ChordSheet["made_with"] | null;
  queue_position: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface Song {
  id: string;
  title: string;
  kind: "audio" | "video";
  source: string;
  duration_s: number;
  size: number;
  video_dropped: boolean;
  created_at: string;
  key: Key | null;
  tempo_bpm: number | null;
  tuning_hz: number | null;
  /** How loud the song is (integrated loudness, LUFS) and its loudest moment (dBFS), for auto
   * volume: null until measured (shortly after it's added). */
  loudness_lufs?: number | null;
  peak_db?: number | null;
  has_chords: boolean;
  analysis: AnalysisSummary | null;
  media_type: string;
}

export interface SongDetail extends Song {
  original_filename: string | null;
  source_url: string | null;
  analyses: Analysis[];
  estimates: { standard: number }; // seconds
}

export interface ChordsView {
  detected: ChordSheet | null;
  edited: ChordSheet | null;
  version: number;
  analysis_id: string | null;
  edited_analysis_id: string | null;
  checked?: boolean; // every chord checked by hand (used to measure accuracy)
}

export interface SessionInfo {
  authenticated: boolean;
  auth: "password" | "none" | "oidc";
  csrf_token: string;
  /** Single sign-on: who is signed in, and the provider's name for the log-in button. */
  user?: { name: string | null; email: string | null } | null;
  provider_name?: string | null;
  config: {
    max_upload_mb: number;
    max_song_minutes: number;
    youtube_import: boolean;
    low_confidence: number;
    analyzer: string;
    version?: string; // the deployed version (e.g. 0.6.0+57), or "dev"
  } | null;
}

export interface ImportJob {
  id: string;
  url: string;
  state: "queued" | "running" | "done" | "failed";
  progress: number;
  error: string | null;
  song_id: string | null;
}
