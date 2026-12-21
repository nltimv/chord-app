// The row above the grid: Play · Chords · Beat, and the controls both edit modes share (undo,
// redo, save, and a small menu), in the same place in both.
import type { ReactNode } from "react";
import type { GridMode } from "./BarGrid";
import { Popover, Segmented, Spinner, Toggle } from "./ui";

function UndoIcon({ redo = false }: { redo?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`h-4 w-4 ${redo ? "-scale-x-100" : ""}`} aria-hidden="true">
      <path d="M9 7H4V2M4.5 7A8 8 0 1 1 6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Undo and redo: in the row above the grid, and on phones in the sheets that cover it. */
export function UndoRedo({ canUndo, canRedo, onUndo, onRedo }: {
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
}) {
  return (
    <>
      <button className="btn-quiet h-9 w-8 p-0 sm:w-9" onClick={onUndo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl/⌘ Z)">
        <UndoIcon />
      </button>
      <button className="btn-quiet h-9 w-8 p-0 sm:w-9" onClick={onRedo} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl/⌘ Shift Z)">
        <UndoIcon redo />
      </button>
    </>
  );
}

export default function EditBar({ mode, onMode, beatMode, dirty, saving, canUndo, canRedo, onUndo, onRedo, onSave,
  metronome, onMetronome, onFindAgain, busy, menu, compact }: {
  mode: GridMode;
  onMode: (m: GridMode) => void;
  beatMode: boolean; // the song has beats to fix
  dirty: boolean;
  saving: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  metronome: boolean; // on: a click on every beat (the Sound menu's metronome)
  onMetronome: (on: boolean) => void;
  onFindAgain: (() => void) | null; // null while the beats are as they were found
  busy: boolean;
  menu: ReactNode;
  compact: boolean; // phones: the metronome and Find chords on these beats are in the menu
}) {
  const editing = mode !== "play";
  const options = [
    { value: "play" as const, label: "Play" },
    { value: "chords" as const, label: "Chords" },
    ...(beatMode ? [{ value: "beat" as const, label: "Beat" }] : []),
  ];
  return (
    <div className="no-print flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="edit-bar">
      <Segmented<GridMode> label="Mode" value={mode} options={options} onChange={onMode} />
      {mode === "beat" && !compact && <Toggle label="Metronome" checked={metronome} onChange={onMetronome} />}
      <div className="ml-auto flex items-center gap-1 sm:gap-1.5">
        {(editing || dirty) && <UndoRedo canUndo={canUndo} canRedo={canRedo} onUndo={onUndo} onRedo={onRedo} />}
        {mode === "beat" && onFindAgain && !compact && (
          <button className="btn-outline h-9 py-0" onClick={onFindAgain} disabled={busy}
            title="Chords found on the right beats line up better. Your changes are saved first.">
            Find chords on these beats
          </button>
        )}
        {(editing || dirty) && (
          <button className="btn-primary h-9 px-2.5 py-0 sm:px-3" onClick={onSave} disabled={!dirty || saving}
            title={dirty ? "Save your changes" : "Nothing to save"}>
            {saving && <Spinner />} Save{dirty && <span className="h-1.5 w-1.5 rounded-full bg-glow-400" aria-label="(unsaved changes)" />}
          </button>
        )}
        <Popover label="More options" button="⋯" testId="options-menu" closeOnButtons
          dot={compact && mode === "beat" && !!onFindAgain}>{menu}</Popover>
      </div>
    </div>
  );
}
