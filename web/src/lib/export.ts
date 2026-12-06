// Download links for exports. The files themselves are made by the server (same code as the CLI),
// from the saved chords.
import type { DisplayOptions } from "./theory";

export type ExportFormat = "chordpro" | "txt" | "json";

export const EXPORT_FORMATS: { format: ExportFormat; name: string; ext: string }[] = [
  { format: "chordpro", name: "ChordPro chart", ext: "cho" },
  { format: "txt", name: "Plain text", ext: "txt" },
  { format: "json", name: "JSON data", ext: "json" },
];

export function exportUrl(songId: string, format: ExportFormat, o: DisplayOptions): string {
  const p = new URLSearchParams({
    format,
    transpose: String(o.transpose),
    capo: String(o.capo),
    simple: String(o.simple),
  });
  return `/api/songs/${encodeURIComponent(songId)}/export?${p}`;
}

/** Mirrors safe_filename in export.py, for the download attribute. */
export function exportFilename(title: string, ext: string): string {
  let keep = Array.from(title)
    .map((ch) => (/[\p{L}\p{N} \-_.]/u.test(ch) ? ch : "_"))
    .join("");
  keep = keep.replace(/^[ ._]+|[ ._]+$/g, "");
  return `${Array.from(keep || "song").slice(0, 80).join("")}.${ext}`;
}
