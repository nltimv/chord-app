import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

export function Logo() {
  return (
    <span className="flex items-center gap-2">
      <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
        <rect width="32" height="32" rx="8" className="fill-lark-700" />
        <path d="M9 22c3-1 5-4 6-8 1 3 3 5 7 5" fill="none" className="stroke-glow-200" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="22" cy="10" r="2.5" className="fill-glow-200" />
      </svg>
      <span className="text-lg font-semibold tracking-tight">Chordlark</span>
    </span>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800" role="progressbar"
      aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="h-full rounded-full bg-lark-600 transition-[width] duration-500 dark:bg-lark-400" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Banner({ tone = "info", children, action }: { tone?: "info" | "warn" | "error"; children: ReactNode; action?: ReactNode }) {
  const tones = {
    info: "border-lark-200 bg-lark-50 text-lark-900 dark:border-lark-900 dark:bg-lark-950/40 dark:text-lark-100",
    warn: "border-glow-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100",
    error: "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-100",
  };
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm ${tones[tone]}`} role={tone === "error" ? "alert" : "status"}>
      <div>{children}</div>
      {action}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-stone-200/70 p-0.5 dark:bg-stone-800">
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={`rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors sm:px-3 ${value === o.value
            ? "bg-white text-stone-900 shadow-sm dark:bg-stone-600 dark:text-white"
            : "text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-white"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Stepper({ label, value, min, max, onChange, format = String }: {
  label: string; value: number; min: number; max: number; onChange: (v: number) => void; format?: (v: number) => string;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <span className="mr-1 text-sm text-stone-600 dark:text-stone-300">{label}</span>
      <button className="btn-outline h-8 w-8 p-0" aria-label={`${label} down`} disabled={value <= min} onClick={() => onChange(value - 1)}>−</button>
      <output className="w-10 text-center text-sm font-semibold tabular-nums" aria-live="polite">{format(value)}</output>
      <button className="btn-outline h-8 w-8 p-0" aria-label={`${label} up`} disabled={value >= max} onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
      <button role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 rounded-full transition-colors ${checked ? "bg-lark-600" : "bg-stone-300 dark:bg-stone-700"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-[left] ${checked ? "left-[1.1rem]" : "left-0.5"}`} />
      </button>
      <span>{label}</span>
    </label>
  );
}

/** A button that opens a small panel below it; a click outside it or Escape closes it.
 * `closeOnButtons`: a button in the panel (but not a switch) closes it too, as in a menu.
 * `dot`: a small dot on the button, for something worth a look inside. */
export function Popover({ label, button, children, testId, dot = false, closeOnButtons = false }: {
  label: string; button: ReactNode; children: ReactNode; testId: string; dot?: boolean; closeOnButtons?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("click", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button className="btn-quiet relative h-9 w-8 p-0 text-lg leading-none sm:w-9" aria-label={label} aria-expanded={open}
        onClick={() => setOpen((o) => !o)}>
        {button}{dot && <span className="absolute right-1 top-1.5 h-2 w-2 rounded-full bg-glow-500" aria-hidden="true" />}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] space-y-2 rounded-xl border border-stone-200 bg-white p-3 text-sm shadow-lg dark:border-stone-800 dark:bg-stone-900"
          data-testid={testId}
          onClick={closeOnButtons ? (e) => (e.target as HTMLElement).closest("button:not([role=switch])") && setOpen(false) : undefined}>
          {children}
        </div>
      )}
    </div>
  );
}

/** A sheet that slides up from the bottom (phones) or sits in a dialog (larger screens).
 * `keepKeys`: the page's keyboard shortcuts keep working while it is open.
 * `actions`: buttons beside Close (such as Undo, which the sheet would otherwise cover). */
export function BottomSheet({ open, onClose, title, children, keepKeys = false, actions }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; keepKeys?: boolean; actions?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onClose();
    window.addEventListener("keydown", onKey);
    // Unless something inside already took the focus (such as a text box).
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="no-print fixed inset-0 z-40 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={title}
      data-keep-keys={keepKeys || undefined}>
      <div className="absolute inset-0 bg-stone-950/40" onClick={onClose} />
      <div ref={ref} tabIndex={-1} className="relative max-h-[85dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl outline-none sm:max-w-lg sm:rounded-2xl dark:bg-stone-900">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">{title}</h2>
          <div className="flex items-center gap-1">
            {actions}
            <button className="btn-quiet px-2 py-1" onClick={onClose} aria-label="Close">✕</button>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export function useMediaQuery(q: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(q);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(q).matches,
  );
}
