import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import { Clock, useClock } from "../lib/clock";
import { keyMarks, makeNamer, soundingKeys, type Namer } from "../lib/display";
import { formatDate, formatTime } from "../lib/format";
import { addKeyChange, keyRegions, moveKeyChange, regionAt, removeKeyChange, setRegionKey } from "../lib/keys";
import { loadPrefs, savePrefs, type SongPrefs } from "../lib/prefs";
import {
  addBeatAfter, addBeatBefore, barLines, doubleBeats, halveBeats, MAX_BEATS_PER_BAR, MIN_BEATS_PER_BAR,
  removeBeat, sameBeats, setBeatsPerBar, shiftHalfBeat, startBarAt,
} from "../lib/beats";
import {
  chordIndexAt, gridBars, lastAtOrBefore, moveBarLines, nudgeChord, removeChange, splitAt, stepBeats,
  TIME_TOLERANCE,
} from "../lib/sheet";
import { displayLabel, formatTuning, offStandard, tuningCents, type DisplayOptions } from "../lib/theory";
import type { Analysis, ChordSheet, ChordsView, SessionInfo, SongDetail } from "../lib/types";
import { useScreenAwake } from "../lib/wakeLock";
import { Link, setNavigationGuard } from "../router";
import { AnalysisProgress, FindChords } from "./AnalysisPanel";
import BarGrid from "./BarGrid";
import ChordEditor, { type BeatTools, type Entry, type Selection } from "./ChordEditor";
import Controls from "./Controls";
import KeyEditor from "./KeyEditor";
import { DiagramStrip, LargeDiagram } from "./Diagrams";
import ExportMenu from "./ExportMenu";
import { MediaView, NowPlaying, Transport } from "./Player";
import Timeline from "./Timeline";
import { Banner, BottomSheet, Spinner, Toggle, useMediaQuery } from "./ui";

type Config = NonNullable<SessionInfo["config"]>;

const ACCURACY = "Chords and keys are detected automatically. Some may be wrong.";

export default function SongPage({ songId, config }: { songId: string; config: Config }) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [view, setView] = useState<ChordsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ChordSheet | null>(null);
  const [undo, setUndo] = useState<ChordSheet[]>([]);
  const [prefs, setPrefsState] = useState<SongPrefs>(() => loadPrefs(songId));
  const [editing, setEditing] = useState(false); // Edit mode: only then can chords be changed
  const [selection, setSelection] = useState<Selection | null>(null);
  const [entry, setEntry] = useState<Entry | null>(null); // text typed into the chord box
  const entryCount = useRef(0);
  const [keySel, setKeySel] = useState<number | null>(null); // the key region being edited
  const [following, setFollowing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [againOpen, setAgainOpen] = useState(false);
  const [shapesOpen, setShapesOpen] = useState(false);
  const [stickyH, setStickyH] = useState(0);
  const clock = useMemo(() => new Clock(), []);
  const stickyRef = useRef<HTMLDivElement>(null);
  const wide = useMediaQuery("(min-width: 1024px)");

  const load = useCallback(async () => {
    try {
      const [s, v] = await Promise.all([api.getSong(songId), api.getChords(songId)]);
      setSong(s);
      setView(v);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [songId]);
  useEffect(() => {
    load();
  }, [load]);

  const saved = view?.edited ?? view?.detected ?? null;
  const sheet = draft ?? saved;
  const dirty = draft !== null;

  const setPrefs = useCallback((p: Partial<SongPrefs>) => {
    setPrefsState((old) => {
      const next = { ...old, ...p };
      savePrefs(songId, next);
      return next;
    });
  }, [songId]);

  const display: DisplayOptions = useMemo(() => ({
    transpose: prefs.transpose,
    capo: prefs.instrument === "piano" ? 0 : prefs.capo,
    simple: prefs.simple,
  }), [prefs.transpose, prefs.capo, prefs.simple, prefs.instrument]);
  const sheetKey = sheet?.key ?? null;
  const sheetKeys = sheet?.keys;
  const namer = useMemo(() => makeNamer({ key: sheetKey, keys: sheetKeys }, display), [sheetKey, sheetKeys, display]);
  const duration = sheet?.duration_s ?? 0;
  const marks = useMemo(() => keyMarks({ key: sheetKey, keys: sheetKeys, duration_s: duration }, display.transpose),
    [sheetKey, sheetKeys, duration, display.transpose]);
  const bars = useMemo(() => (sheet ? gridBars(sheet).bars : []), [sheet]);

  // ---- editing --------------------------------------------------------------------------------
  const edit = (fn: (s: ChordSheet) => ChordSheet): ChordSheet | null => {
    if (!sheet) return null;
    const next = fn(sheet);
    if (next === sheet) return sheet;
    setUndo((u) => [...u, sheet]);
    setDraft(next);
    return next;
  };

  const undoLast = useCallback(() => {
    setUndo((u) => {
      if (!u.length) return u;
      const prev = u[u.length - 1];
      setDraft(prev === saved ? null : prev);
      setSelection((s) => s && { chord: chordIndexAt(prev.chords, s.t), t: s.t });
      setKeySel(null);
      return u.slice(0, -1);
    });
  }, [saved]);

  const discard = () => {
    if (!window.confirm("Throw away your unsaved chord changes?")) return;
    setDraft(null);
    setUndo([]);
    setSelection(null);
    setKeySel(null);
  };

  /** Save the draft; true if it was saved. */
  const save = async (version = view?.version ?? 0): Promise<boolean> => {
    if (!draft) return true;
    setSaving(true);
    setSaveError(null);
    try {
      const v = await api.saveChords(songId, draft, version);
      setView(v);
      setDraft(null);
      setUndo([]);
      setConflict(false);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else setSaveError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const keepMine = async () => {
    try {
      const v = await api.getChords(songId);
      await save(v.version);
    } catch (e) {
      setSaveError((e as Error).message);
    }
  };

  const loadTheirs = async () => {
    setDraft(null);
    setUndo([]);
    setConflict(false);
    setSelection(null);
    setKeySel(null);
    await load();
  };

  const backToDetected = async (
    question = "Go back to the detected chords? Your saved changes to this song's chords are removed.",
  ) => {
    if (!view) return;
    if (!view.edited) {
      if (dirty && window.confirm("Throw away your unsaved chord changes?")) {
        setDraft(null);
        setUndo([]);
      }
      return;
    }
    if (!window.confirm(question)) return;
    try {
      const v = await api.resetChords(songId, view.version);
      setView(v);
      setDraft(null);
      setUndo([]);
      setSelection(null);
      setKeySel(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else setSaveError((e as Error).message);
    }
  };

  const setChecked = async (checked: boolean) => {
    if (!view) return;
    try {
      setView(await api.setChecked(songId, checked, view.version));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else setSaveError((e as Error).message);
    }
  };

  const useAnalysis = async (a: Analysis) => {
    if (!view) return;
    try {
      const s = await api.getAnalysisSheet(a.id);
      const v = await api.saveChords(songId, s, view.version);
      setView(v);
      setDraft(null);
      setUndo([]);
      setSelection(null);
      setKeySel(null);
      setAgainOpen(false);
    } catch (e) {
      setSaveError((e as Error).message);
    }
  };

  // Ask before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    setNavigationGuard(() => window.confirm("Leave without saving your chord changes?"));
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      setNavigationGuard(null);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [dirty]);

  // ---- playback ---------------------------------------------------------------------------------
  // Clicking a beat plays from there; in Edit mode it also chooses the beat to change.
  const pick = useCallback((t: number) => {
    clock.seek(t);
    if (editing && sheet) {
      setSelection({ chord: chordIndexAt(sheet.chords, t), t });
      setEntry(null);
    }
    setKeySel(null);
  }, [clock, sheet, editing]);
  const pickKey = useCallback((i: number) => {
    setKeySel(i);
    setSelection(null);
  }, []);

  const playing = useClock(clock, (c) => c.playing);
  useEffect(() => {
    if (playing) setFollowing(true);
  }, [playing]);
  useScreenAwake(playing);

  // Scrolling the page by hand stops the grid from following playback.
  useEffect(() => {
    if (prefs.view !== "grid") return;
    const stop = () => setFollowing(false);
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(e.key)) stop();
    };
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchmove", stop, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchmove", stop);
      window.removeEventListener("keydown", onKey);
    };
  }, [prefs.view]);

  const setEditMode = (on: boolean) => {
    setEditing(on);
    if (!on) {
      setSelection(null);
      setKeySel(null);
      setEntry(null);
    }
  };

  // ---- editing from the keyboard ---------------------------------------------------------------
  const selectedChord = selection && sheet && selection.chord >= 0 && selection.chord < sheet.chords.length ? selection : null;

  /** Choose a beat to change (and play from there). */
  const choose = (t: number) => {
    if (!sheet) return;
    clock.seek(t);
    setSelection({ chord: chordIndexAt(sheet.chords, t), t });
    setKeySel(null);
    setEntry(null);
    setFollowing(true);
  };
  /** The beat at the playhead (a whole second without a beat). */
  const beatNow = (): number => {
    if (!sheet?.beats.length) return Math.max(0, Math.floor(clock.time));
    return sheet.beats[Math.max(0, lastAtOrBefore(sheet.beats, clock.time + 0.02))];
  };
  const openEntry = (text: string, select: boolean) => {
    entryCount.current += 1;
    setEntry({ text, select, n: entryCount.current });
  };
  const setFrom = (sel: Selection, label: string) => {
    const next = edit((s) => splitAt(s, sel.t, label));
    if (next) setSelection({ chord: chordIndexAt(next.chords, sel.t), t: sel.t });
    return next;
  };
  /** A typed chord (null: left as it was): set it, then choose the start of the next chord. */
  const typeChord = (sel: Selection, label: string | null) => {
    const next = label === null ? sheet : setFrom(sel, label);
    setEntry(null);
    if (!next) return;
    const i = chordIndexAt(next.chords, sel.t);
    const after = i >= 0 ? next.chords[i + 1] : undefined;
    if (after) choose(after.start);
  };
  const moveChord = (sel: Selection, steps: number) => {
    const next = edit((s) => nudgeChord(s, sel.chord, steps));
    if (!next || next === sheet) return;
    const t = next.chords[sel.chord].start;
    clock.seek(t);
    setSelection({ chord: sel.chord, t });
    setFollowing(true);
  };
  const removeChordChange = (sel: Selection) => {
    const next = edit((s) => removeChange(s, sel.chord));
    if (next) setSelection({ chord: chordIndexAt(next.chords, sel.t), t: sel.t });
  };

  // ---- fixing the beat ------------------------------------------------------------------------
  /** A fix for the whole song's beat: the chosen beat may be gone, so nothing stays chosen. */
  const fixBeats = (fn: (s: ChordSheet) => ChordSheet) => {
    const next = edit(fn);
    if (next && next !== sheet) {
      setSelection(null);
      setEntry(null);
      setKeySel(null);
    }
  };
  /** A fix at the chosen beat; afterwards the beat at index `then(k)` is chosen. */
  const fixBeat = (fn: (s: ChordSheet, k: number) => ChordSheet, then: (k: number) => number) => {
    if (!sheet || !selection) return;
    const k = beatIndex(sheet, selection.t);
    if (k < 0) return;
    const next = edit((s) => fn(s, k));
    if (!next || next === sheet) return;
    const t = next.beats[Math.min(then(k), next.beats.length - 1)];
    setSelection({ chord: chordIndexAt(next.chords, t), t });
    setEntry(null);
  };
  const beatTools = (s: ChordSheet, sel: Selection): BeatTools | null => {
    const k = beatIndex(s, sel.t);
    if (k < 0) return null;
    return {
      barHere: s.beats_per_bar && barLines(s).includes(k) ? null : () => fixBeat(startBarAt, (i) => i),
      remove: s.beats.length > 2 ? () => fixBeat(removeBeat, (i) => i) : null,
      addAfter: addBeatAfter(s, k) === s ? null : () => fixBeat(addBeatAfter, (i) => i),
      addBefore: k === 0 && addBeatBefore(s) !== s ? () => fixBeat((x) => addBeatBefore(x), () => 1) : null,
    };
  };

  /** Edit mode's keys; true if the key was used. */
  const editKey = (e: KeyboardEvent): boolean => {
    if (!editing || !sheet) return false;
    const target = e.target as HTMLElement;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
    // A character, also where it takes AltGr or Option (such as [ on many keyboards).
    const typed = e.key.length === 1 && !e.metaKey && (!e.ctrlKey || e.altKey);
    const sel = selectedChord;
    if (typed && /^[a-gn]$/i.test(e.key)) {
      if (!sel) choose(beatNow());
      openEntry(e.key.toUpperCase(), false);
      return true;
    }
    if (typed && (e.key === "[" || e.key === "]")) {
      if (sel) moveChord(sel, e.key === "[" ? -1 : 1);
      return true;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (e.altKey || e.ctrlKey || e.metaKey || target.closest("[role=radiogroup]")) return false;
      if (!selection) {
        choose(beatNow());
        return true;
      }
      const bar = sheet.beats.length ? sheet.beats_per_bar || 4 : 5;
      const to = stepBeats(sheet.beats, selection.t, (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? bar : 1), sheet.duration_s);
      if (to !== null) choose(to);
      return true;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && plain && sel) {
      if (sel.chord > 0) removeChordChange(sel);
      return true;
    }
    if (e.key === "Enter" && plain) {
      // Enter still presses a focused button, except a beat in the grid.
      if (target.closest("button, a, summary, [role=switch], [role=radio]") && !target.closest("[data-beat]")) return false;
      if (!sel) choose(beatNow());
      else openEntry(namer(sheet.chords[sel.chord].label, sheet.chords[sel.chord].start), true);
      return true;
    }
    if (e.key === "Escape" && plain && (selection || keySel !== null)) {
      setSelection(null);
      setKeySel(null);
      setEntry(null);
      return true;
    }
    return false;
  };

  // Keyboard: space plays or pauses; ←/→ move one bar; Ctrl/Cmd+Z undoes an edit. Edit mode
  // has its own keys (editKey).
  const keys = useRef({ bars, sheet, undoLast, editKey });
  keys.current = { bars, sheet, undoLast, editKey };
  useEffect(() => {
    const typing = (t: HTMLElement) =>
      ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable;
    const spaceTarget = (t: HTMLElement) => {
      const ctl = t.closest("button, a, summary, [role=switch], [role=radio]");
      return !ctl || ctl.hasAttribute("data-space-plays");
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.defaultPrevented || typing(t) || document.querySelector("[aria-modal=true]:not([data-keep-keys])")) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        keys.current.undoLast();
        return;
      }
      if (keys.current.editKey(e)) {
        e.preventDefault();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === " " && spaceTarget(t)) {
        e.preventDefault();
        clock.toggle();
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !t.closest("[role=radiogroup]")) {
        e.preventDefault();
        const { bars: bs, sheet: sh } = keys.current;
        const dir = e.key === "ArrowLeft" ? -1 : 1;
        if (!sh || !bs.length) {
          clock.seek(clock.time + dir * 5);
          return;
        }
        const starts = bs.map((b) => sh.beats[b.start]);
        let k = lastAtOrBefore(starts, clock.time + 0.05);
        if (dir < 0 && k >= 0 && clock.time - starts[k] > 0.6) k += 1; // ← first goes to this bar's start
        const to = Math.max(0, Math.min(starts.length - 1, k + dir));
        clock.seek(k < 0 && dir > 0 ? starts[0] : starts[to]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === " " && !typing(t) && t.closest("[data-space-plays]")) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [clock]);

  // The sticky player's height, so the side column can sit under it.
  useEffect(() => {
    const el = stickyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStickyH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [song]);

  if (loadError && !song)
    return (
      <div className="py-10 text-center">
        <p className="text-stone-600 dark:text-stone-300">{loadError}</p>
        <div className="mt-4 flex justify-center gap-2">
          <Link href="/" className="btn-outline">All songs</Link>
          <button className="btn-primary" onClick={load}>Try again</button>
        </div>
      </div>
    );
  if (!song || !view) return <div className="flex justify-center py-16"><Spinner className="h-6 w-6 text-lark-600" /></div>;

  const active = song.analyses.find((a) => a.state === "queued" || a.state === "running");
  const onStarted = (a: Analysis) => {
    setSong({ ...song, analyses: [a, ...song.analyses] });
    setAgainOpen(false);
  };
  const onFinished = () => {
    load();
  };
  // The newest chords were found on beats corrected by hand, after the chords were edited.
  const onYourBeats = !!view.edited && view.edited_analysis_id !== view.analysis_id &&
    !!view.detected?.made_with.beats?.includes("by hand");
  /** Find the chords again on the beats as they are now (saved first). */
  const findOnBeats = async () => {
    if (!window.confirm("Find the chords again on these beats? Your changes are saved first, and it takes a few seconds.")) return;
    if (!(await save())) return;
    try {
      onStarted(await api.startAnalysis(song.id, "edited"));
    } catch (e) {
      setSaveError((e as Error).message);
    }
  };

  const editor = editing && selectedChord && sheet && (
    <ChordEditor key={`${selectedChord.chord}:${selectedChord.t}`} sheet={sheet} selection={selectedChord} namer={namer} display={display}
      entry={entry}
      onClose={() => { setSelection(null); setEntry(null); }}
      onSet={(label) => setFrom(selectedChord, label)}
      onType={(label) => typeChord(selectedChord, label)}
      onMove={(steps) => moveChord(selectedChord, steps)}
      onRemoveChange={() => removeChordChange(selectedChord)}
      beat={beatTools(sheet, selectedChord)}
      onNewKey={addKeyChange(sheet, selectedChord.t) === sheet ? null : () => {
        const next = edit((s) => addKeyChange(s, selectedChord.t));
        if (!next) return;
        setSelection(null);
        setKeySel(regionAt(keyRegions(next), selectedChord.t));
      }} />
  );
  const keyEditor = editing && keySel !== null && sheet && keySel < keyRegions(sheet).length && (
    <KeyEditor key={keySel} sheet={sheet} index={keySel} transpose={display.transpose}
      onClose={() => setKeySel(null)}
      onSet={(tonic, mode) => edit((s) => setRegionKey(s, keySel, tonic, mode))}
      onMove={(t) => edit((s) => moveKeyChange(s, keySel, t))}
      onRemove={() => {
        edit((s) => removeKeyChange(s, keySel));
        setKeySel(null);
      }} />
  );
  const panel = editor || keyEditor;

  // The tuning belongs to the recording: the one found last.
  const tuning = view?.detected?.tuning_hz ?? sheet?.tuning_hz ?? song.tuning_hz ?? null;
  const meta = [
    formatTime(song.duration_s),
    sheet?.tempo_bpm ?? song.tempo_bpm ? `${Math.round((sheet?.tempo_bpm ?? song.tempo_bpm)!)} BPM` : null,
    sheet?.beats_per_bar ? `${sheet.beats_per_bar}/4` : null,
    tuning != null ? formatTuning(tuning) : null,
    song.kind === "video" ? "Video" : null,
  ].filter(Boolean);

  const strip = sheet ? stripChords(sheet, display, namer) : [];

  return (
    <div className="space-y-4 py-4">
      {/* The title gets at least 18rem: on a phone the buttons go below it instead of squeezing it. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <Link href="/" className="no-print text-sm text-stone-500 hover:text-stone-800 dark:hover:text-stone-200">← All songs</Link>
          <Title song={song} onRenamed={(title) => setSong({ ...song, title })} />
          <p className="text-sm text-stone-500 dark:text-stone-400">
            {meta.join(" · ")}
            {song.source_url && (
              <> · <a href={song.source_url} target="_blank" rel="noreferrer noopener" className="underline hover:text-stone-800 dark:hover:text-stone-200">Source</a></>
            )}
          </p>
        </div>
        {sheet && (
          <div className="no-print flex flex-wrap gap-2">
            <ExportMenu songId={song.id} title={song.title} display={display} unsaved={dirty} onPrint={() => window.print()} />
            <button className="btn-outline" onClick={() => setAgainOpen(true)} disabled={!!active}>Find chords again</button>
          </div>
        )}
      </div>

      {song.video_dropped && (
        <Banner>The video couldn't be kept in a format browsers can play, so only the sound was kept.</Banner>
      )}

      {offStandard(tuning) && (
        <div className="no-print" data-testid="tuning-note">
          <Banner>
            This recording is tuned {Math.abs(tuningCents(tuning))} cents {tuningCents(tuning) < 0 ? "flat" : "sharp"}:{" "}
            {formatTuning(tuning)} instead of 440 Hz. To play along, set your tuner to {Math.round(tuning)} Hz.
          </Banner>
        </div>
      )}

      <MediaView song={song} clock={clock} />

      <div ref={stickyRef} className="no-print sticky top-0 z-20 -mx-4 space-y-2 border-b border-stone-200 bg-stone-50/95 px-4 py-2 backdrop-blur dark:border-stone-800 dark:bg-stone-950/95">
        {sheet && <NowPlaying clock={clock} sheet={sheet} namer={namer} bars={bars} lowConfidence={config.low_confidence} />}
        <Transport clock={clock} duration={song.duration_s} />
      </div>

      {active && (
        <div className="card no-print p-4">
          <AnalysisProgress key={active.id} analysis={active} onFinished={onFinished} />
        </div>
      )}

      {!sheet && !active && (
        <div className="card no-print p-4">
          <h2 className="mb-3 text-lg font-semibold">Find the chords</h2>
          <FindChords song={song} onStarted={onStarted} />
        </div>
      )}

      {sheet && (
        <>
          <div className="print-only">
            <PrintHeader sheet={sheet} display={display} tuning={tuning} />
          </div>
          <Controls sheet={sheet} prefs={prefs} setPrefs={setPrefs} />
          <div className="no-print flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p className="text-sm text-stone-600 dark:text-stone-300">
              {ACCURACY} {!editing && "Turn on Edit mode to fix them. "}<span className="unsure">Dotted</span> chords are the least certain.
            </p>
            <Toggle label="Edit mode" checked={editing} onChange={setEditMode} />
          </div>
          {editing && (
            <EditBar sheet={sheet} onMoveBars={(d) => edit((s) => moveBarLines(s, d))} onFix={fixBeats}
              onFindAgain={view.detected && !sameBeats(sheet, view.detected) ? findOnBeats : null} busy={!!active || saving} />
          )}

          {conflict && (
            <Banner tone="warn" action={
              <div className="flex gap-2">
                <button className="btn-outline" onClick={loadTheirs}>Load theirs</button>
                <button className="btn-primary" onClick={keepMine}>Keep mine</button>
              </div>}>
              These chords were changed somewhere else (maybe in another tab).
            </Banner>
          )}
          {!dirty && (
            <div className="no-print flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-stone-600 dark:text-stone-300">
              {view.edited && (onYourBeats ? (
                <span className="flex flex-wrap items-center gap-2" data-testid="found-on-your-beats">
                  <span>The chords were found again on your beats.</span>
                  <button className="btn-primary px-2 py-1" onClick={() => backToDetected(
                    "Show the chords found on your beats? They replace the chords and keys you changed by hand; the beats stay as you set them.")}>
                    Show the new chords
                  </button>
                </span>
              ) : (
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    You're seeing your edited chords.
                    {view.edited_analysis_id !== view.analysis_id && " Newer chords were found since you edited them."}
                  </span>
                  <button className="btn-quiet px-2 py-1" onClick={() => backToDetected()}>Back to detected</button>
                </span>
              ))}
              <span title="Checked songs are used to measure how well chords are found (see the accuracy notes).">
                <Toggle label="I've checked every chord" checked={!!view.checked} onChange={setChecked} />
              </span>
            </div>
          )}
          {saveError && <Banner tone="error">{saveError}</Banner>}

          <div className="gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_19rem]">
            <div className="min-w-0">
              {prefs.view === "grid" && sheet.beats.length > 0 ? (
                <BarGrid sheet={sheet} namer={namer} keys={marks} selectedKey={keySel} onPickKey={editing ? pickKey : null}
                  clock={clock} lowConfidence={config.low_confidence} selection={editing ? selectedChord : null} onPick={pick} following={following} stickyRef={stickyRef} />
              ) : (
                <>
                  {sheet.beats.length === 0 && <p className="mb-2 text-sm text-stone-500">No steady beat was found, so there's no bar grid for this song.</p>}
                  <div className="print:hidden">
                    <Timeline sheet={sheet} namer={namer} keys={marks} selectedKey={keySel} onPickKey={editing ? pickKey : null}
                      clock={clock} lowConfidence={config.low_confidence} selection={editing ? selectedChord : null} onPick={pick} following={following}
                      onUserScroll={() => setFollowing(false)} />
                  </div>
                  {sheet.beats.length > 0 && (
                    <div className="hidden print:block">
                      <BarGrid sheet={sheet} namer={namer} keys={marks} selectedKey={null} onPickKey={null}
                        clock={clock} lowConfidence={config.low_confidence} selection={null} onPick={pick} following={false} stickyRef={stickyRef} />
                    </div>
                  )}
                </>
              )}
              <div className="print-only mt-6">
                <DiagramStrip chords={strip} current={null} instrument={prefs.instrument} leftHanded={prefs.leftHanded} />
              </div>
              {!wide && (
                <div className="no-print mt-4 flex justify-center">
                  <button className="btn-outline" onClick={() => setShapesOpen(true)}>Chord shapes</button>
                </div>
              )}
            </div>

            {wide && (
              <aside className="no-print space-y-4 self-start overflow-y-auto lg:sticky"
                style={{ top: stickyH + 12, maxHeight: `calc(100dvh - ${stickyH + 24}px)` }}>
                {panel && <div className="card p-4">{panel}</div>}
                <div className="card space-y-4 p-4">
                  <CurrentDiagram clock={clock} sheet={sheet} display={display} namer={namer} prefs={prefs} />
                  <DiagramStrip chords={strip} current={null} instrument={prefs.instrument} leftHanded={prefs.leftHanded} />
                </div>
              </aside>
            )}
          </div>
        </>
      )}

      {!wide && (
        <BottomSheet open={!!panel} onClose={() => { setSelection(null); setKeySel(null); setEntry(null); }}
          title={keyEditor ? "Change key" : "Change chord"} keepKeys={!!editor}>{panel}</BottomSheet>
      )}
      {!wide && sheet && (
        <BottomSheet open={shapesOpen} onClose={() => setShapesOpen(false)} title="Chord shapes">
          <div className="space-y-4">
            <CurrentDiagram clock={clock} sheet={sheet} display={display} namer={namer} prefs={prefs} />
            <DiagramStrip chords={strip} current={null} instrument={prefs.instrument} leftHanded={prefs.leftHanded} />
          </div>
        </BottomSheet>
      )}
      <BottomSheet open={againOpen} onClose={() => setAgainOpen(false)} title="Find chords again">
        <FindChords song={song} onStarted={onStarted} again />
        <History song={song} current={view.edited ? null : view.analysis_id} onUse={useAnalysis} />
      </BottomSheet>

      {sheet && !following && (
        <button className={`no-print btn-primary fixed right-4 z-30 rounded-full shadow-lg ${dirty || saving ? "bottom-20" : "bottom-4"}`}
          onClick={() => setFollowing(true)}>
          Back to now
        </button>
      )}

      {(dirty || saving) && (
        <div className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white/95 backdrop-blur dark:border-stone-800 dark:bg-stone-900/95">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-3">
            <span className="mr-auto text-sm">You have unsaved changes.</span>
            <button className="btn-quiet" onClick={undoLast} disabled={!undo.length}>Undo</button>
            <button className="btn-quiet" onClick={discard}>Discard</button>
            <button className="btn-primary" onClick={() => save()} disabled={saving}>{saving && <Spinner />} Save</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Shown in Edit mode: what to click, fixes for the whole song's beat, and the keys. */
function EditBar({ sheet, onMoveBars, onFix, onFindAgain, busy }: {
  sheet: ChordSheet;
  onMoveBars: (delta: number) => void;
  onFix: (fn: (s: ChordSheet) => ChordSheet) => void;
  onFindAgain: (() => void) | null; // null while the beats are as they were found
  busy: boolean;
}) {
  const shortcuts: [string, string][] = [
    ["← →", "The beat before or after (with Shift: a bar)"],
    ["A–G, N", "Type a chord (Am, F♯7, B♭/D, or N for no chord), then Enter: it changes from the chosen beat on, and the next chord is chosen"],
    ["Enter", "Retype the chosen chord"],
    ["[ ]", "Start the chord a beat earlier or later"],
    ["Delete", "Join the chord to the one before it"],
    ["Esc", "Close the editor"],
    ["Space", "Play or pause"],
    ["Ctrl/⌘ Z", "Undo"],
  ];
  return (
    <div className="no-print card space-y-3 p-3" data-testid="edit-bar">
      <p className="text-sm text-stone-600 dark:text-stone-300">
        Click a beat to change the chord from there on, to fix that beat, or a key to change it. Nothing is kept until you save.
      </p>
      {sheet.beats.length > 1 && (
        <div className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-800" role="group" aria-label="Fix the beat" data-testid="beat-fixes">
          <h3 className="text-xs font-medium uppercase tracking-wide text-stone-500">Beat and bars</h3>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-300">
              Beats per bar
              <select className="input h-8 w-auto py-0" value={sheet.beats_per_bar ?? ""}
                onChange={(e) => onFix((s) => setBeatsPerBar(s, Number(e.target.value)))}>
                {!sheet.beats_per_bar && <option value="" disabled>–</option>}
                {Array.from({ length: MAX_BEATS_PER_BAR - MIN_BEATS_PER_BAR + 1 }, (_, i) => i + MIN_BEATS_PER_BAR).map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            {sheet.beats_per_bar && (
              <div className="flex items-center gap-1" role="group" aria-label="Move bar lines">
                <span className="mr-1 text-sm text-stone-600 dark:text-stone-300">Move bar lines</span>
                <button className="btn-outline h-8 px-2 py-0" onClick={() => onMoveBars(-1)} aria-label="Move bar lines one beat earlier">← 1 beat</button>
                <button className="btn-outline h-8 px-2 py-0" onClick={() => onMoveBars(1)} aria-label="Move bar lines one beat later">1 beat →</button>
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button className="btn-outline h-8 px-2.5 py-0 text-sm" onClick={() => onFix(doubleBeats)}
              title="When the beat was found at half the speed: a beat is added between each two">
              Twice as many beats
            </button>
            <button className="btn-outline h-8 px-2.5 py-0 text-sm" disabled={sheet.beats.length < 4} onClick={() => onFix(halveBeats)}
              title="When the beat was found at twice the speed: every other beat is removed">
              Half as many beats
            </button>
            <button className="btn-outline h-8 px-2.5 py-0 text-sm" onClick={() => onFix(shiftHalfBeat)}
              title="When the beats fall between the real ones: every beat moves half a beat later">
              Move beats half a beat
            </button>
          </div>
          {onFindAgain && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button className="btn-primary h-8 px-3 py-0 text-sm" onClick={onFindAgain} disabled={busy}>
                Find the chords again on these beats
              </button>
              <span className="text-xs text-stone-500">Chords found on the right beats line up better.</span>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <details className="text-sm">
          <summary className="cursor-pointer select-none py-1.5 text-stone-600 dark:text-stone-300">Keyboard shortcuts</summary>
          <dl className="mt-1 grid max-w-xl grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {shortcuts.map(([k, what]) => (
              <div key={k} className="contents">
                <dt><kbd className="whitespace-nowrap rounded border border-stone-300 px-1.5 font-mono text-xs dark:border-stone-700">{k}</kbd></dt>
                <dd className="text-stone-600 dark:text-stone-300">{what}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    </div>
  );
}

/** The index of the beat at time t, or -1 if t isn't on a beat. */
function beatIndex(sheet: ChordSheet, t: number): number {
  const i = lastAtOrBefore(sheet.beats, t + TIME_TOLERANCE);
  return i >= 0 && Math.abs(sheet.beats[i] - t) <= TIME_TOLERANCE ? i : -1;
}

function stripChords(sheet: ChordSheet, display: DisplayOptions, namer: Namer): { label: string; name: string }[] {
  const out: { label: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const c of sheet.chords) {
    if (c.label === "N" || c.label === "X") continue;
    const l = displayLabel(c.label, display);
    if (seen.has(l)) continue;
    seen.add(l);
    out.push({ label: l, name: namer(c.label, c.start) });
  }
  return out;
}

function CurrentDiagram({ clock, sheet, display, namer, prefs }: {
  clock: Clock; sheet: ChordSheet; display: DisplayOptions; namer: Namer; prefs: SongPrefs;
}) {
  const idx = useClock(clock, (c) => chordIndexAt(sheet.chords, c.time));
  // Before the first chord, show the first one so there is something to look at.
  const c = sheet.chords[idx >= 0 ? idx : 0];
  if (!c) return null;
  return (
    <LargeDiagram key={`${displayLabel(c.label, display)}:${prefs.instrument}`} label={displayLabel(c.label, display)}
      name={namer(c.label, c.start)} instrument={prefs.instrument} leftHanded={prefs.leftHanded} />
  );
}

function Title({ song, onRenamed }: { song: SongDetail; onRenamed: (t: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(song.title);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const s = await api.renameSong(song.id, title);
      onRenamed(s.title);
      setEditing(false);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (editing)
    return (
      <form onSubmit={submit} className="mt-1 flex max-w-xl flex-wrap gap-2">
        <input className="input min-w-0 flex-1 basis-56 text-lg" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus aria-label="Song title" maxLength={200} required />
        <button className="btn-primary">Save</button>
        <button type="button" className="btn-quiet" onClick={() => { setEditing(false); setTitle(song.title); }}>Cancel</button>
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      </form>
    );
  return (
    <h1 className="mt-1 text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">
      {song.title}
      <button className="no-print btn-quiet ml-2 px-2 py-1 align-middle text-xs font-normal" onClick={() => setEditing(true)} aria-label="Rename song">Rename</button>
    </h1>
  );
}

function PrintHeader({ sheet, display, tuning }: { sheet: ChordSheet; display: DisplayOptions; tuning: number | null }) {
  const parts = [
    sheet.key ? `Key: ${soundingKeys(sheet, display.transpose)}` : null,
    sheet.tempo_bpm ? `${Math.round(sheet.tempo_bpm)} BPM` : null,
    sheet.beats_per_bar ? `${sheet.beats_per_bar}/4` : null,
    offStandard(tuning) ? `tuned to ${formatTuning(tuning)}` : null,
    display.capo ? `Capo ${display.capo} (chords shown as you play them)` : null,
    display.simple ? "simple chords" : null,
  ].filter(Boolean);
  return (
    <div className="mb-4 text-sm">
      <p>{parts.join(" · ")}</p>
      <p className="text-xs">Chords detected automatically by Chordlark. Some may be wrong.</p>
    </div>
  );
}

function History({ song, current, onUse }: { song: SongDetail; current: string | null; onUse: (a: Analysis) => void }) {
  if (song.analyses.length < 2) return null;
  const stateText: Record<string, string> = {
    done: "Done", failed: "Failed", cancelled: "Cancelled", queued: "Waiting", running: "Running",
  };
  return (
    <div className="mt-6 border-t border-stone-200 pt-4 dark:border-stone-800">
      <h3 className="mb-2 text-sm font-semibold">Earlier results</h3>
      <ul className="space-y-1.5 text-sm">
        {song.analyses.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2">
            {/* Only the analyses from before 0.3 can be anything but Standard (Fast). */}
            {a.quality !== "standard" && <span className="capitalize">{a.quality}</span>}
            <span className="text-stone-500">{formatDate(a.created_at)}</span>
            <span className="text-stone-500">{stateText[a.state] ?? a.state}{a.seconds ? `, took ${Math.round(a.seconds)} s` : ""}</span>
            {a.state === "done" && a.id === current && <span className="chip">Shown</span>}
            {a.state === "done" && a.id !== current && (
              <button className="btn-quiet ml-auto px-2 py-0.5" onClick={() => onUse(a)}>Use these chords</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
