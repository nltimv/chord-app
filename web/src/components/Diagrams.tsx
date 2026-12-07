// Chord diagrams: guitar and ukulele (shapes from chords-db), piano (computed from the chord tones).
import { useState } from "react";
import { fretShapes, isBlack, pianoVoicing, stringCount, type Shape } from "../lib/diagrams";
import type { Instrument } from "../lib/prefs";

interface DiagramProps {
  /** The Harte label to play (already transposed, simplified and minus the capo). */
  label: string;
  name: string;
  instrument: Instrument;
  leftHanded: boolean;
  size?: "sm" | "lg";
  position?: number;
}

export function ChordDiagram({ label, name, instrument, leftHanded, size = "sm", position = 0 }: DiagramProps) {
  const special = label === "N" || label === "X";
  let body;
  if (special) body = <Placeholder text={label === "N" ? "No chord" : "Unclear"} size={size} />;
  else if (instrument === "piano") body = <Piano label={label} size={size} />;
  else {
    const shapes = fretShapes(instrument, label);
    const shape = shapes[Math.min(position, shapes.length - 1)];
    body = shape
      ? <Fretboard shape={shape} strings={stringCount(instrument)} leftHanded={leftHanded} size={size} />
      : <Placeholder text="No diagram" size={size} />;
  }
  return (
    <figure className="flex flex-col items-center" aria-label={`${name} on ${instrument}`}>
      <figcaption className={`chord-font font-semibold ${size === "lg" ? "text-2xl" : "text-sm"}`}>{name}</figcaption>
      {body}
    </figure>
  );
}

function Placeholder({ text, size }: { text: string; size: "sm" | "lg" }) {
  return (
    <div className={`flex items-center justify-center text-xs text-stone-400 ${size === "lg" ? "h-40 w-36" : "h-20 w-16"}`}>
      {text}
    </div>
  );
}

function Fretboard({ shape, strings, leftHanded, size }: { shape: Shape; strings: number; leftHanded: boolean; size: "sm" | "lg" }) {
  const frets = leftHanded ? [...shape.frets].reverse() : shape.frets;
  const fingers = leftHanded ? [...shape.fingers].reverse() : shape.fingers;
  const nFrets = Math.max(4, ...frets);
  const sx = 12;
  const sy = 14;
  const left = 16;
  const top = 14;
  const width = left + sx * (strings - 1) + 10;
  const height = top + sy * nFrets + 6;
  const x = (i: number) => left + i * sx;
  const scale = size === "lg" ? 2.2 : 1.2;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width * scale} height={height * scale}
      className="text-stone-800 dark:text-stone-100" role="img"
      aria-label={frets.map((f) => (f < 0 ? "x" : f === 0 ? "0" : String(f + shape.baseFret - 1))).join(" ")}>
      {/* frets */}
      {Array.from({ length: nFrets + 1 }, (_, f) => (
        <line key={f} x1={x(0)} x2={x(strings - 1)} y1={top + f * sy} y2={top + f * sy}
          stroke="currentColor" strokeOpacity={0.5} strokeWidth={f === 0 && shape.baseFret === 1 ? 2.5 : 0.6} />
      ))}
      {/* strings */}
      {Array.from({ length: strings }, (_, i) => (
        <line key={i} x1={x(i)} x2={x(i)} y1={top} y2={top + nFrets * sy} stroke="currentColor" strokeOpacity={0.6} strokeWidth={0.6} />
      ))}
      {shape.baseFret > 1 && (
        <text x={left - 5} y={top + sy * 0.5 + 3} textAnchor="end" fontSize={7} fill="currentColor">{shape.baseFret}fr</text>
      )}
      {/* open and muted strings */}
      {frets.map((f, i) =>
        f === 0 ? <circle key={i} cx={x(i)} cy={top - 6} r={2.6} fill="none" stroke="currentColor" strokeWidth={0.8} />
          : f < 0 ? <text key={i} x={x(i)} y={top - 3.5} textAnchor="middle" fontSize={7} fill="currentColor">×</text>
            : null)}
      {/* barres */}
      {shape.barres.map((b) => {
        const idx = frets.map((f, i) => (f === b ? i : -1)).filter((i) => i >= 0);
        if (idx.length < 2) return null;
        const a = Math.min(...idx);
        const z = Math.max(...idx);
        return <rect key={`b${b}`} x={x(a) - 4} y={top + (b - 0.5) * sy - 4} width={x(z) - x(a) + 8} height={8} rx={4}
          className="fill-lark-700 dark:fill-lark-400" />;
      })}
      {/* fingers */}
      {frets.map((f, i) => f > 0 && (
        <g key={`d${i}`}>
          <circle cx={x(i)} cy={top + (f - 0.5) * sy} r={4.5} className="fill-lark-700 dark:fill-lark-400" />
          {size === "lg" && fingers[i] > 0 && (
            <text x={x(i)} y={top + (f - 0.5) * sy + 2.4} textAnchor="middle" fontSize={6.5} className="fill-white dark:fill-stone-900">{fingers[i]}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

function Piano({ label, size }: { label: string; size: "sm" | "lg" }) {
  const { keys, root } = pianoVoicing(label);
  const pressed = new Set(keys);
  const whiteW = 10;
  const whiteH = 40;
  const blackW = 6;
  const blackH = 25;
  const whites: number[] = [];
  const blacks: { k: number; x: number }[] = [];
  let wx = 0;
  for (let k = 0; k < 24; k++) {
    if (isBlack(k)) blacks.push({ k, x: wx * whiteW - blackW / 2 });
    else {
      whites.push(k);
      wx++;
    }
  }
  const width = whites.length * whiteW;
  const scale = size === "lg" ? 1.9 : 0.9;
  const fill = (k: number) => (pressed.has(k) ? (k === root ? "fill-glow-400" : "fill-lark-500") : "");
  return (
    <svg viewBox={`-1 -1 ${width + 2} ${whiteH + 2}`} width={(width + 2) * scale} height={(whiteH + 2) * scale} role="img"
      aria-label={`Keys: ${keys.length} notes`}>
      {whites.map((k, i) => (
        <rect key={k} x={i * whiteW} y={0} width={whiteW} height={whiteH} rx={1.5}
          className={fill(k) || "fill-white"} stroke="#78716c" strokeWidth={0.6} />
      ))}
      {blacks.map(({ k, x }) => (
        <rect key={k} x={x} y={0} width={blackW} height={blackH} rx={1}
          className={fill(k) || "fill-stone-800 dark:fill-stone-950"} stroke="#44403c" strokeWidth={0.5} />
      ))}
    </svg>
  );
}

/** The current chord, large, with a choice of positions on guitar and ukulele. */
export function LargeDiagram({ label, name, instrument, leftHanded }: Omit<DiagramProps, "size" | "position">) {
  const [pos, setPos] = useState(0);
  const count = instrument === "piano" || label === "N" || label === "X" ? 0 : fretShapes(instrument, label).length;
  const p = Math.min(pos, Math.max(count - 1, 0));
  return (
    <div className="flex flex-col items-center gap-2">
      <ChordDiagram label={label} name={name} instrument={instrument} leftHanded={leftHanded} size="lg" position={p} />
      {count > 1 && (
        <div className="flex items-center gap-2 text-xs text-stone-500">
          <button className="btn-quiet px-2 py-1" onClick={() => setPos((p + count - 1) % count)} aria-label="Previous position">‹</button>
          <span>Position {p + 1} of {count}</span>
          <button className="btn-quiet px-2 py-1" onClick={() => setPos((p + 1) % count)} aria-label="Next position">›</button>
        </div>
      )}
    </div>
  );
}

/** Every chord in the song once, the current one marked. */
export function DiagramStrip({ chords, current, instrument, leftHanded }: {
  chords: { label: string; name: string }[];
  current: string | null;
  instrument: Instrument;
  leftHanded: boolean;
}) {
  if (!chords.length) return null;
  return (
    <ul className="flex flex-wrap justify-center gap-2" aria-label="Chords in this song">
      {chords.map((c) => (
        <li key={c.label}
          className={`print-avoid-break rounded-xl border p-1.5 ${c.label === current
            ? "border-lark-500 bg-lark-50 dark:bg-lark-950/40"
            : "border-transparent"}`}>
          <ChordDiagram label={c.label} name={c.name} instrument={instrument} leftHanded={leftHanded} />
        </li>
      ))}
    </ul>
  );
}
