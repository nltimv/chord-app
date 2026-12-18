// The keyboard shortcuts of the two edit modes.
const COMMON: [string, string][] = [
  ["← →", "The beat before or after (with Shift: select a stretch)"],
  ["↑ ↓", "The bar before or after (with Shift: select a stretch)"],
  ["Ctrl/⌘ A", "Select the whole song"],
  ["Space", "Play from the selection, or pause"],
  ["Ctrl/⌘ Z", "Undo (with Shift: redo)"],
  ["Esc", "Clear the selection"],
];

const CHORDS: [string, string][] = [
  ["A–G, N", "Type a chord (Am, F♯7, B♭/D, or N for no chord), then Enter: from one beat it changes from there on; for a stretch, just there. The next chord or stretch is chosen"],
  ["Enter", "Retype the chosen chord"],
  ["[ ]", "Start the chord a beat earlier or later"],
  ["Delete", "Join the chord to the one before it"],
];

const BEAT: [string, string][] = [
  ["D", "Twice as many beats"],
  ["H", "Half as many beats"],
  ["E", "Even out the beats"],
  ["[ ]", "Move the beats a little earlier or later"],
  ["B", "A bar starts here"],
  ["Delete", "Remove the selected beats"],
  ["N", "The next uneven beat"],
];

export default function Shortcuts({ mode }: { mode: "chords" | "beat" }) {
  const list = [...(mode === "chords" ? CHORDS : BEAT), ...COMMON];
  return (
    <details className="text-sm" data-testid="shortcuts">
      <summary className="cursor-pointer select-none py-1.5 text-stone-600 dark:text-stone-300">Keyboard shortcuts</summary>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {list.map(([k, what]) => (
          <div key={k + what} className="contents">
            <dt><kbd className="whitespace-nowrap rounded border border-stone-300 px-1.5 font-mono text-xs dark:border-stone-700">{k}</kbd></dt>
            <dd className="text-stone-600 dark:text-stone-300">{what}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
