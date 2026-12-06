import { useEffect, useRef } from "react";
import { EXPORT_FORMATS, exportFilename, exportUrl } from "../lib/export";
import type { DisplayOptions } from "../lib/theory";

export default function ExportMenu({ songId, title, display, unsaved, onPrint }: {
  songId: string; title: string; display: DisplayOptions; unsaved: boolean; onPrint: () => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);
  return (
    <details ref={ref} className="relative">
      <summary className="btn-outline list-none">Export ▾</summary>
      <div className="absolute right-0 z-30 mt-1 w-64 space-y-1 rounded-xl border border-stone-200 bg-white p-2 shadow-lg dark:border-stone-800 dark:bg-stone-900">
        {EXPORT_FORMATS.map((f) => (
          <a key={f.format} className="btn-quiet w-full justify-start" href={exportUrl(songId, f.format, display)}
            download={exportFilename(title, f.ext)} onClick={() => ref.current && (ref.current.open = false)}>
            {f.name} <span className="ml-auto text-xs text-stone-400">.{f.ext}</span>
          </a>
        ))}
        <button className="btn-quiet w-full justify-start" onClick={() => { if (ref.current) ref.current.open = false; onPrint(); }}>
          Print / save as PDF
        </button>
        <p className="px-3 pt-1 text-xs text-stone-500">
          {unsaved
            ? "Files use your saved chords. Save first to include your latest changes."
            : "Files use the transpose, capo and simple chords settings shown."}
        </p>
      </div>
    </details>
  );
}
