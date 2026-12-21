import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import {
  barLines, doubleBeats, evenOut, halveBeats, nudgeBeats, removeBeats, sameBeats, startBarAt, unevenBeats, type Fix,
} from "../lib/beats";
import { mixer } from "../lib/audio";
import { chordStrikes, chordTrack } from "../lib/chordSound";
import { Clock, useClock } from "../lib/clock";
import { keyMarks, makeNamer, soundingKeys, type Namer } from "../lib/display";
import { formatDate, formatTime } from "../lib/format";
import { addKeyChange, keyRegions, moveKeyChange, regionAt, removeKeyChange, setRegionKey } from "../lib/keys";
import { loadPrefs, savePrefs, type SongPrefs } from "../lib/prefs";
import {
  barAt, barsSel, describeSpan, isSingle, quickSel, selOf, selStart, single, spanEnd, spanLength, spanOf, stepSel,
  type Quick, type Sel,
} from "../lib/selection";
import {
  beatIndex, chordIndexAt, gridBars, lastAtOrBefore, nudgeChord, placeOf, removeChange, setRange, splitAt, TIME_TOLERANCE,
} from "../lib/sheet";
import { displayLabel, formatTuning, offStandard, tuningCents, type DisplayOptions } from "../lib/theory";
import type { Analysis, ChordSheet, ChordsView, SessionInfo, SongDetail } from "../lib/types";
import { useTrack } from "../lib/schedule";
import { metronome } from "../lib/metronome";
import { autoGainDb, loadSound, saveSound, sliderGain, songGain, TURNED_ON, type Part, type Sound } from "../lib/sound";
import { useScreenAwake } from "../lib/wakeLock";
import { Link, setNavigationGuard } from "../router";
import { AnalysisProgress, FindChords } from "./AnalysisPanel";
import BarGrid, { type GridMode } from "./BarGrid";
import BeatPanel, { BeatDock, SelectToPrompt } from "./BeatPanel";
import ChordEditor, { type Entry, type Selection, type Stretch } from "./ChordEditor";
import Controls from "./Controls";
import EditBar, { UndoRedo } from "./EditBar";
import KeyEditor from "./KeyEditor";
import { DiagramStrip, LargeDiagram } from "./Diagrams";
import ExportMenu from "./ExportMenu";
import { MediaView, NowPlaying, Transport } from "./Player";
import Shortcuts from "./Shortcuts";
import SoundMenu from "./Sound";
import TempoStrip from "./TempoStrip";
import Timeline from "./Timeline";
import { Banner, BottomSheet, Spinner, Toggle, useMediaQuery } from "./ui";

type Config = NonNullable<SessionInfo["config"]>;

/** A state to go back to: the chords and beats, and what was selected. */
interface Snap {
  sheet: ChordSheet;
  sel: Sel | null;
}

const ACCURACY = "Chords and keys are detected automatically. Some may be wrong.";
const NO_BEATS: number[] = [];
const NO_ACCENTS: boolean[] = [];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function SongPage({ songId, config }: { songId: string; config: Config }) {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [view, setView] = useState<ChordsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ChordSheet | null>(null);
  const [history, setHistory] = useState<{ undo: Snap[]; redo: Snap[] }>({ undo: [], redo: [] });
  const [prefs, setPrefsState] = useState<SongPrefs>(() => loadPrefs(songId));
  // Play, or one of the edit modes: Chords (what is played) and Beat (when it is played).
  const [mode, setModeState] = useState<GridMode>("play");
  const [sel, setSel] = useState<Sel | null>(null); // the selected beat or stretch (edit modes)
  const [selectTo, setSelectTo] = useState(false); // phones: the next beat tapped ends the stretch
  const [reveal, setReveal] = useState<{ beat: number; n: number } | null>(null);
  const revealN = useRef(0);
  const [entry, setEntry] = useState<Entry | null>(null); // text typed into the chord box
  const entryCount = useRef(0);
  const [keySel, setKeySel] = useState<number | null>(null); // the key region being edited
  const [moreOpen, setMoreOpen] = useState(false); // phones, Beat mode: the rest of the fixes
  const [note, setNote] = useState<string | null>(null);
  const [following, setFollowing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [againOpen, setAgainOpen] = useState(false);
  const [shapesOpen, setShapesOpen] = useState(false);
  const [stickyH, setStickyH] = useState(0);
  const clock = useMemo(() => {
    const c = new Clock();
    c.beforePlay = () => mixer.wake(); // sound may only start from the click that plays
    return c;
  }, []);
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
  const beats = sheet?.beats ?? NO_BEATS;
  const uneven = useMemo(() => (mode === "beat" ? unevenBeats(beats) : NO_ACCENTS), [mode, beats]);
  const accents = useMemo(() => {
    if (!sheet) return NO_ACCENTS;
    const a = new Array<boolean>(sheet.beats.length).fill(false);
    for (const i of barLines(sheet)) a[i] = true;
    return a;
  }, [sheet]);
  const canBeat = beats.length > 1;
  const editing = mode !== "play";

  // ---- the selection --------------------------------------------------------------------------
  const span = useMemo(() => (sel && sheet ? spanOf(sheet, sel) : null), [sel, sheet]);
  const one = !!sel && isSingle(sel);
  const start = sel ? selStart(sel) : 0;
  const stretchEnd = sheet && span && !one ? spanEnd(sheet, span) : null;

  /** Select a beat or a stretch (null: nothing). The playhead goes to its start, without playing. */
  const select = (next: Sel | null, opts: { reveal?: boolean; seek?: boolean } = {}) => {
    setSel(next);
    setEntry(null);
    setKeySel(null);
    setSelectTo(false);
    setNote(null);
    if (!next) return;
    if (opts.seek !== false) clock.seek(selStart(next));
    if (opts.reveal && sheet) {
      revealN.current += 1;
      setReveal({ beat: beatIndex(sheet, next.focus), n: revealN.current });
    }
  };

  // ---- editing --------------------------------------------------------------------------------
  /** A new state of the chords and beats; afterwards `nextSel` is selected (undefined: as it is). */
  const commit = (next: ChordSheet, nextSel?: Sel | null) => {
    if (!sheet || next === sheet) return;
    setHistory((h) => ({ undo: [...h.undo, { sheet, sel }], redo: [] }));
    setDraft(next);
    if (nextSel !== undefined) setSel(nextSel);
  };
  const edit = (fn: (s: ChordSheet) => ChordSheet): ChordSheet | null => {
    if (!sheet) return null;
    const next = fn(sheet);
    commit(next);
    return next;
  };
  const resetHistory = () => setHistory({ undo: [], redo: [] });

  const back = (from: "undo" | "redo") => {
    const list = history[from];
    if (!sheet || !list.length) return;
    const to = list[list.length - 1];
    const here = { sheet, sel };
    setHistory(from === "undo"
      ? { undo: list.slice(0, -1), redo: [...history.redo, here] }
      : { undo: [...history.undo, here], redo: list.slice(0, -1) });
    setDraft(to.sheet === saved ? null : to.sheet);
    setSel(to.sel);
    setKeySel(null);
    setEntry(null);
  };
  const undoLast = () => back("undo");
  const redoLast = () => back("redo");

  const discard = () => {
    if (!window.confirm("Throw away your unsaved changes?")) return;
    setDraft(null);
    resetHistory();
    select(null);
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
      resetHistory();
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
    resetHistory();
    setConflict(false);
    select(null);
    await load();
  };

  const backToDetected = async (
    question = "Go back to the detected chords? Your saved changes to this song's chords and beats are removed.",
  ) => {
    if (!view) return;
    if (!view.edited) {
      if (dirty && window.confirm("Throw away your unsaved changes?")) {
        setDraft(null);
        resetHistory();
      }
      return;
    }
    if (!window.confirm(question)) return;
    try {
      const v = await api.resetChords(songId, view.version);
      setView(v);
      setDraft(null);
      resetHistory();
      select(null);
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
      resetHistory();
      select(null);
      setAgainOpen(false);
    } catch (e) {
      setSaveError((e as Error).message);
    }
  };

  // Ask before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    setNavigationGuard(() => window.confirm("Leave without saving your changes?"));
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      setNavigationGuard(null);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [dirty]);

  // ---- playback ---------------------------------------------------------------------------------
  const playing = useClock(clock, (c) => c.playing);
  useEffect(() => {
    if (playing) setFollowing(true);
  }, [playing]);
  useScreenAwake(playing);

  // ---- sound: the song's volume, and the chords and the metronome played along ----------------
  const [sound, setSoundState] = useState<Sound>(loadSound);
  const lastOn = useRef<Record<Part, number>>({ song: 1, chords: TURNED_ON, metronome: TURNED_ON });
  const setSound = useCallback((p: Partial<Sound>) => {
    setSoundState((old) => {
      const next = { ...old, ...p };
      saveSound(next);
      return next;
    });
  }, []);
  /** A part turned on (at the level it had before) or off. */
  const toggle = useCallback((part: Part, on: boolean) => {
    setSoundState((old) => {
      if (old[part] > 0) lastOn.current[part] = old[part];
      const next = { ...old, [part]: on ? (lastOn.current[part] || TURNED_ON) : 0 };
      saveSound(next);
      return next;
    });
  }, []);
  const autoDb = autoGainDb(song?.loudness_lufs, song?.peak_db);
  useEffect(() => {
    mixer.set("song", songGain(sound, autoDb));
    mixer.set("chords", sliderGain(sound.chords));
    mixer.set("metronome", sliderGain(sound.metronome));
  }, [sound, autoDb]);
  const chordsOn = sound.chords > 0;
  const metronomeOn = sound.metronome > 0 && beats.length > 1;
  const a4 = sheet?.tuning_hz ?? view?.detected?.tuning_hz ?? 440;
  const simple = prefs.simple;
  const chordMaker = useMemo(
    () => (chordsOn && sheet ? chordTrack(chordStrikes(sheet, simple), a4) : null),
    [chordsOn, sheet, simple, a4]);
  const metronomeMaker = useMemo(() => (metronomeOn ? metronome(beats, accents) : null), [metronomeOn, beats, accents]);
  useTrack(clock, "chords", chordMaker);
  useTrack(clock, "metronome", metronomeMaker);

  // Scrolling the page by hand stops the grid from following playback.
  useEffect(() => {
    if (prefs.view !== "grid") return;
    const stop = () => setFollowing(false);
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "Home", "End"].includes(e.key)) stop();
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

  const setMode = (m: GridMode) => {
    setModeState(m);
    setKeySel(null);
    setEntry(null);
    setSelectTo(false);
    setMoreOpen(false);
    setNote(null);
    if (m === "play") setSel(null); // the selection carries over between Chords and Beat
  };

  /** In the edit modes, Space plays from the selection (unless the playhead is in it already). */
  const playPause = () => {
    if (editing && sel && !clock.playing && sheet) {
      const end = stretchEnd ?? (span ? spanEnd(sheet, span) : start);
      if (clock.time < start - TIME_TOLERANCE || clock.time > end + TIME_TOLERANCE) clock.seek(start);
    }
    clock.toggle();
  };

  // ---- the grid's clicks ------------------------------------------------------------------------
  const onBeat = (i: number, extend: boolean) => {
    if (!sheet) return;
    const t = sheet.beats[i];
    if (!editing) {
      clock.seek(t);
      return;
    }
    if ((extend || selectTo) && sel) select({ anchor: sel.anchor, focus: t });
    else select(single(t));
  };
  const onBar = (k: number, extend: boolean) => {
    if (!sheet || !bars[k]) return;
    if ((extend || selectTo) && sel) select(barsSel(sheet, bars, barAt(bars, Math.max(0, beatIndex(sheet, sel.anchor))), k));
    else select(barsSel(sheet, bars, k, k));
  };
  const onDrag = (from: number, to: number) => {
    if (sheet) select({ anchor: sheet.beats[from], focus: sheet.beats[to] });
  };
  const onTimeline = (t: number, extend: boolean) => {
    if (!sheet) return;
    if (!editing) {
      clock.seek(t);
      return;
    }
    const onBeats = sel && beatIndex(sheet, sel.anchor) >= 0 && beatIndex(sheet, t) >= 0;
    if (extend && onBeats) select({ anchor: sel.anchor, focus: t });
    else select(single(t));
  };
  const pickKey = useCallback((i: number) => {
    setKeySel(i);
    setSel(null);
    setEntry(null);
  }, []);
  const onQuick = (q: Quick) => {
    if (sheet) select(quickSel(sheet, sel, q));
  };

  // ---- chords --------------------------------------------------------------------------------
  const chordAt: Selection | null = (() => {
    if (!sel || !sheet || mode !== "chords") return null;
    const i = chordIndexAt(sheet.chords, start);
    return i >= 0 ? { chord: i, t: start } : null;
  })();
  /** The beat at the playhead (a whole second without a beat). */
  const beatNow = (): number => {
    if (!sheet?.beats.length) return Math.max(0, Math.floor(clock.time));
    return sheet.beats[Math.max(0, lastAtOrBefore(sheet.beats, clock.time + 0.02))];
  };
  const openEntry = (text: string, selectText: boolean) => {
    entryCount.current += 1;
    setEntry({ text, select: selectText, n: entryCount.current });
  };
  /** Set a chord: from one beat, to the next change; for a stretch, just there. */
  const setChord = (label: string): ChordSheet | null =>
    stretchEnd !== null ? edit((s) => setRange(s, start, stretchEnd, label)) : edit((s) => splitAt(s, start, label));
  /** A typed chord (null: left as it was): set it, then choose the next chord, or the next stretch
   * as long as this one. */
  const typeChord = (label: string | null) => {
    const next = label === null ? sheet : setChord(label);
    setEntry(null);
    if (!next) return;
    if (span && !one) {
      const len = span.to - span.from + 1;
      const from = span.to + 1;
      if (from < next.beats.length) {
        select({ anchor: next.beats[from], focus: next.beats[Math.min(next.beats.length - 1, from + len - 1)] }, { reveal: true });
      }
      return;
    }
    const i = chordIndexAt(next.chords, start);
    const after = i >= 0 ? next.chords[i + 1] : undefined;
    if (after) select(single(after.start), { reveal: true });
  };
  const moveChord = (steps: number) => {
    if (!chordAt) return;
    const next = edit((s) => nudgeChord(s, chordAt.chord, steps));
    if (!next || next === sheet) return;
    select(single(next.chords[chordAt.chord].start), { reveal: true });
  };
  const removeChordChange = () => {
    if (chordAt) edit((s) => removeChange(s, chordAt.chord));
  };

  // ---- the beat -------------------------------------------------------------------------------
  /** Use a beat fix; afterwards the beats it covers are selected. */
  const fix = (r: Fix | null) => {
    if (!r || !sheet) return;
    const next = selOf(r.sheet, r.span);
    commit(r.sheet, next);
    clock.seek(selStart(next));
    setNote(null);
  };
  const nextUneven = () => {
    if (!sheet) return;
    const from = span ? span.to : lastAtOrBefore(sheet.beats, clock.time + 0.02);
    let j = uneven.findIndex((u, i) => u && i > from);
    if (j < 0) j = uneven.findIndex(Boolean);
    if (j < 0) {
      setNote("No uneven beats: every beat is within 15% of the beats around it.");
      return;
    }
    select(single(sheet.beats[j]), { reveal: true });
  };

  // ---- the keyboard ---------------------------------------------------------------------------
  /** The edit modes' keys; true if the key was used. */
  const editKey = (e: KeyboardEvent): boolean => {
    if (!editing || !sheet) return false;
    const target = e.target as HTMLElement;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
    // A character, also where it takes AltGr or Option (such as [ on many keyboards).
    const typed = e.key.length === 1 && !e.metaKey && (!e.ctrlKey || e.altKey);
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && k === "a") {
      if (sheet.beats.length) select({ anchor: sheet.beats[0], focus: sheet.beats[sheet.beats.length - 1] });
      return true;
    }
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      if (!plain || target.closest("[role=radiogroup]")) return false;
      if (!sel) {
        select(single(beatNow()), { reveal: true });
        return true;
      }
      const dir = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
      const by = e.key === "ArrowUp" || e.key === "ArrowDown" ? { bars: dir } : { beats: dir };
      const next = stepSel(sheet, sel, by, e.shiftKey);
      if (next) select(next, { reveal: true });
      return true;
    }
    if (e.key === "Escape" && plain && (sel || keySel !== null || selectTo)) {
      select(null);
      return true;
    }
    if (mode === "chords") {
      if (typed && /^[a-gn]$/i.test(e.key)) {
        if (!sel) select(single(beatNow()), { reveal: true });
        openEntry(e.key.toUpperCase(), false);
        return true;
      }
      if (typed && (e.key === "[" || e.key === "]")) {
        if (one) moveChord(e.key === "[" ? -1 : 1);
        return true;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && plain && chordAt) {
        if (one && chordAt.chord > 0) removeChordChange();
        return true;
      }
      if (e.key === "Enter" && plain) {
        // Enter still presses a focused button, except a beat in the grid.
        if (target.closest("button, a, summary, [role=switch], [role=radio]") && !target.closest("[data-beat]")) return false;
        if (!sel) select(single(beatNow()), { reveal: true });
        else if (chordAt) openEntry(namer(sheet.chords[chordAt.chord].label, sheet.chords[chordAt.chord].start), true);
        return true;
      }
      return false;
    }
    // Beat mode.
    if (typed && k === "n") {
      nextUneven();
      return true;
    }
    if (!span) return false;
    const many = span.to > span.from;
    if (typed && k === "d" && many) fix(doubleBeats(sheet, span));
    else if (typed && k === "h" && many) fix(halveBeats(sheet, span));
    else if (typed && k === "e" && many) fix(evenOut(sheet, span));
    else if (typed && (e.key === "[" || e.key === "]")) fix(nudgeBeats(sheet, span, e.key === "[" ? -1 : 1));
    else if (typed && k === "b") fix(startBarAt(sheet, span.from));
    else if ((e.key === "Delete" || e.key === "Backspace") && plain) fix(removeBeats(sheet, span));
    else return false;
    return true;
  };

  // Keyboard: space plays or pauses; ←/→ move one bar; Ctrl/Cmd+Z undoes an edit. The edit modes
  // have their own keys (editKey).
  const keys = useRef({ bars, sheet, undoLast, redoLast, editKey, playPause });
  keys.current = { bars, sheet, undoLast, redoLast, editKey, playPause };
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
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === "z" || k === "y")) {
        e.preventDefault();
        if (k === "y" || e.shiftKey) keys.current.redoLast();
        else keys.current.undoLast();
        return;
      }
      if (keys.current.editKey(e)) {
        e.preventDefault();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === " " && spaceTarget(t)) {
        e.preventDefault();
        keys.current.playPause();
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

  // Beat mode needs beats; a new analysis can take them away.
  useEffect(() => {
    if (mode === "beat" && sheet && !canBeat) setModeState("chords");
  }, [mode, sheet, canBeat]);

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

  // What Chords mode shows for a stretch.
  const stretch: Stretch | null = sheet && span && stretchEnd !== null ? (() => {
    const names: string[] = [];
    for (const c of sheet.chords) {
      if (c.end <= start + TIME_TOLERANCE || c.start >= stretchEnd - TIME_TOLERANCE) continue;
      const n = namer(c.label, c.start);
      if (names[names.length - 1] !== n) names.push(n);
    }
    let after: string | null = null;
    if (stretchEnd < sheet.duration_s - TIME_TOLERANCE) {
      const ci = chordIndexAt(sheet.chords, stretchEnd);
      if (ci >= 0) after = `${cap(placeOf(sheet, stretchEnd))} goes on with ${namer(sheet.chords[ci].label, stretchEnd)}`;
    }
    return { place: describeSpan(sheet, span), length: spanLength(sheet, span), end: stretchEnd, after, names };
  })() : null;

  const editor = mode === "chords" && chordAt && sheet && (
    <ChordEditor key={`${chordAt.chord}:${start}:${stretchEnd}`} sheet={sheet} selection={chordAt} stretch={stretch}
      namer={namer} display={display} entry={entry}
      onClose={() => select(null)}
      onSet={(label) => setChord(label)}
      onType={typeChord}
      onMove={moveChord}
      onRemoveChange={removeChordChange}
      onSelectTo={!wide && sheet.beats.length && span ? () => setSelectTo(true) : null}
      onSelectBar={!wide && span ? () => onQuick("bar") : null}
      onNewKey={addKeyChange(sheet, start) === sheet ? null : () => {
        const next = edit((s) => addKeyChange(s, start));
        if (!next) return;
        setSel(null);
        setKeySel(regionAt(keyRegions(next), start));
      }} />
  );
  const keyEditor = mode === "chords" && keySel !== null && sheet && keySel < keyRegions(sheet).length && (
    <KeyEditor key={keySel} sheet={sheet} index={keySel} transpose={display.transpose}
      onClose={() => setKeySel(null)}
      onSet={(tonic, m, spelling) => edit((s) => setRegionKey(s, keySel, tonic, m, spelling))}
      onMove={(t) => edit((s) => moveKeyChange(s, keySel, t))}
      onRemove={() => {
        edit((s) => removeKeyChange(s, keySel));
        setKeySel(null);
      }} />
  );
  const beatPanel = (part: "panel" | "more") => mode === "beat" && sheet && span && (
    <BeatPanel key={`${span.from}:${span.to}:${sheet.beats.length}`} sheet={sheet} span={span} uneven={uneven}
      onFix={fix} onClose={() => select(null)} onQuick={onQuick} part={part} />
  );
  const panel = editor || keyEditor || (wide && beatPanel("panel"));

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
  const showGrid = sheet && sheet.beats.length > 0 && (prefs.view === "grid" || mode === "beat");
  const dock = !wide && mode === "beat" && !!sheet;
  const prompt = !wide && selectTo && editing;
  const hint = wide
    ? `Click a beat to select it. Shift-click or drag to select a stretch, or click a bar number to select the bar.${mode === "chords" ? " Click a key to change it." : " Uneven beats are striped."}`
    : "Tap a beat to select it, then Select to… to make it a stretch.";

  const undoRedo = <UndoRedo canUndo={history.undo.length > 0} canRedo={history.redo.length > 0} onUndo={undoLast} onRedo={redoLast} />;
  const findAgain = view.detected && sheet && !sameBeats(sheet, view.detected) ? findOnBeats : null;
  const menu = (
    <>
      {!wide && mode === "beat" && (
        <div className="space-y-2 border-b border-stone-200 pb-2 dark:border-stone-800">
          <Toggle label="Metronome" checked={metronomeOn} onChange={(on) => toggle("metronome", on)} />
          {findAgain && (
            <>
              <button className="btn-primary w-full" onClick={findAgain} disabled={!!active || saving}>Find chords on these beats</button>
              <p className="text-xs text-stone-500">Chords found on the right beats line up better. Your changes are saved first.</p>
            </>
          )}
        </div>
      )}
      <p className="text-stone-600 dark:text-stone-300" data-testid="edited-note">
        {view.edited ? "You're seeing your edited chords." : "These are the chords as they were found."}
        {view.edited && view.edited_analysis_id !== view.analysis_id && " Newer chords were found since you edited them."}
      </p>
      <button className="btn-outline w-full" disabled={!view.edited && !dirty} onClick={() => backToDetected()}>Back to detected</button>
      {dirty && <button className="btn-quiet w-full" onClick={discard}>Throw away unsaved changes</button>}
      {!dirty && (
        <div className="border-t border-stone-200 pt-2 dark:border-stone-800">
          <Toggle label="I've checked every chord" checked={!!view.checked} onChange={setChecked} />
          <p className="mt-1 text-xs text-stone-500">Checked songs are used to measure how well chords are found (see the accuracy notes).</p>
        </div>
      )}
    </>
  );

  return (
    <div className={`space-y-4 py-4 ${dock ? "pb-40" : ""}`}>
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
        <Transport clock={clock} duration={song.duration_s} extra={
          <SoundMenu sound={sound} onChange={setSound} onToggle={toggle} autoDb={autoDb}
            measured={song.loudness_lufs != null} hasBeats={canBeat} />
        } />
        {sheet && (
          <EditBar mode={mode} onMode={setMode} beatMode={canBeat} dirty={dirty} saving={saving}
            canUndo={history.undo.length > 0} canRedo={history.redo.length > 0} onUndo={undoLast} onRedo={redoLast}
            onSave={() => save()} metronome={metronomeOn} onMetronome={(on) => toggle("metronome", on)}
            onFindAgain={findAgain} busy={!!active || saving} menu={menu} compact={!wide} />
        )}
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
          {mode !== "beat" && <Controls sheet={sheet} prefs={prefs} setPrefs={setPrefs} />}
          <p className="no-print text-sm text-stone-600 dark:text-stone-300" data-testid="mode-hint">
            {!editing ? (
              <>{ACCURACY} Choose Chords or Beat above to fix them. <span className="unsure">Dotted</span> chords are the least certain.</>
            ) : hint}
            {note && <span className="ml-1 font-medium text-amber-800 dark:text-amber-300" role="status">{note}</span>}
          </p>

          {conflict && (
            <Banner tone="warn" action={
              <div className="flex gap-2">
                <button className="btn-outline" onClick={loadTheirs}>Load theirs</button>
                <button className="btn-primary" onClick={keepMine}>Keep mine</button>
              </div>}>
              These chords were changed somewhere else (maybe in another tab).
            </Banner>
          )}
          {!dirty && onYourBeats && (
            <div className="no-print" data-testid="found-on-your-beats">
              <Banner action={
                <button className="btn-primary px-2 py-1" onClick={() => backToDetected(
                  "Show the chords found on your beats? They replace the chords and keys you changed by hand; the beats stay as you set them.")}>
                  Show the new chords
                </button>}>
                The chords were found again on your beats.
              </Banner>
            </div>
          )}
          {saveError && <Banner tone="error">{saveError}</Banner>}

          <div className="gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_19rem]">
            <div className="min-w-0">
              {mode === "beat" && sheet.beats.length > 2 && (
                <div className="no-print">
                  <TempoStrip sheet={sheet} span={span} clock={clock} onJump={(t) => {
                    clock.seek(t);
                    revealN.current += 1;
                    setReveal({ beat: Math.max(0, lastAtOrBefore(sheet.beats, t)), n: revealN.current });
                  }} />
                </div>
              )}
              {showGrid ? (
                <BarGrid sheet={sheet} namer={namer} keys={marks} selectedKey={keySel} onPickKey={mode === "chords" ? pickKey : null}
                  clock={clock} lowConfidence={config.low_confidence} mode={mode}
                  span={editing ? span : null} chordSel={mode === "chords" && one ? chordAt : null}
                  onBeat={onBeat} onBar={editing ? onBar : null} onDrag={editing ? onDrag : null}
                  following={following && (!editing || playing)} stickyRef={stickyRef} reveal={reveal}
                  bottomInset={dock || prompt ? 170 : 96} />
              ) : (
                <>
                  {sheet.beats.length === 0 && <p className="mb-2 text-sm text-stone-500">No steady beat was found, so there's no bar grid for this song.</p>}
                  <div className="print:hidden">
                    <Timeline sheet={sheet} namer={namer} keys={marks} selectedKey={keySel} onPickKey={mode === "chords" ? pickKey : null}
                      clock={clock} lowConfidence={config.low_confidence}
                      selection={mode === "chords" && one ? chordAt : null}
                      range={mode === "chords" && stretchEnd !== null ? { start, end: stretchEnd } : null}
                      onPick={onTimeline} following={following}
                      onUserScroll={() => setFollowing(false)} />
                  </div>
                  {sheet.beats.length > 0 && (
                    <div className="hidden print:block">
                      <BarGrid sheet={sheet} namer={namer} keys={marks} selectedKey={null} onPickKey={null}
                        clock={clock} lowConfidence={config.low_confidence} mode="play" span={null} chordSel={null}
                        onBeat={onBeat} onBar={null} onDrag={null} following={false} stickyRef={stickyRef} />
                    </div>
                  )}
                </>
              )}
              <div className="print-only mt-6">
                <DiagramStrip chords={strip} current={null} instrument={prefs.instrument} leftHanded={prefs.leftHanded} />
              </div>
              {!wide && mode !== "beat" && (
                <div className="no-print mt-4 flex justify-center">
                  <button className="btn-outline" onClick={() => setShapesOpen(true)}>Chord shapes</button>
                </div>
              )}
            </div>

            {wide && (
              <aside className="no-print space-y-4 self-start overflow-y-auto lg:sticky"
                style={{ top: stickyH + 12, maxHeight: `calc(100dvh - ${stickyH + 24}px)` }}>
                {panel && <div className="card p-4">{panel}</div>}
                {editing && !panel && (
                  <div className="card space-y-2 p-4 text-sm text-stone-600 dark:text-stone-300" data-testid="edit-help">
                    <p>
                      {mode === "chords"
                        ? "Select a beat to change the chord from there on, or a stretch to set one chord for just that stretch. Click a key above a bar to change it."
                        : "Select a beat or a stretch to fix the beat there. The tempo line above the grid shows where the tempo jumps or wobbles."}
                    </p>
                    <p>Nothing is kept until you save.</p>
                    <Shortcuts mode={mode === "chords" ? "chords" : "beat"} />
                  </div>
                )}
                {editor && <div className="card p-4"><Shortcuts mode="chords" /></div>}
                {mode !== "beat" && (
                  <div className="card space-y-4 p-4">
                    <CurrentDiagram clock={clock} sheet={sheet} display={display} namer={namer} prefs={prefs} />
                    <DiagramStrip chords={strip} current={null} instrument={prefs.instrument} leftHanded={prefs.leftHanded} />
                  </div>
                )}
              </aside>
            )}
          </div>
        </>
      )}

      {!wide && mode === "chords" && (
        <BottomSheet open={!!(editor || keyEditor) && !selectTo} onClose={() => select(null)}
          title={keyEditor ? "Change key" : stretch ? "Change chords" : "Change chord"} keepKeys={!!editor}
          actions={undoRedo}>{editor || keyEditor}</BottomSheet>
      )}
      {dock && !prompt && sheet && (
        <BeatDock sheet={sheet} span={span} note={note} onFix={fix} onSelectTo={() => setSelectTo(true)}
          onMore={() => setMoreOpen(true)} onQuick={onQuick} />
      )}
      {prompt && <SelectToPrompt onCancel={() => setSelectTo(false)} />}
      {!wide && mode === "beat" && (
        <BottomSheet open={moreOpen && !!span} onClose={() => setMoreOpen(false)} title="Fix the beat" actions={undoRedo}>
          {beatPanel("more")}
        </BottomSheet>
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
        <button className={`no-print btn-primary fixed right-4 z-30 rounded-full shadow-lg ${dock || prompt ? "bottom-36" : "bottom-4"}`}
          onClick={() => {
            setFollowing(true);
            revealN.current += 1;
            setReveal({ beat: Math.max(0, lastAtOrBefore(sheet.beats, clock.time + 0.02)), n: revealN.current });
          }}>
          Back to now
        </button>
      )}
    </div>
  );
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
