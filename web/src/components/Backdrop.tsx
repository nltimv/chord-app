// What's behind the page, around the main column: soft teal and amber light, and a few staves of
// music flowing across. Decoration only: hidden from screen readers and left out of print.

// Five lines, 14 apart, following one curve.
const STAVES = [
  "M-100 230 C 300 90, 700 400, 1100 240 S 1600 120, 1800 200",
  "M-100 760 C 350 880, 800 580, 1200 740 S 1600 840, 1800 780",
];

export default function Backdrop() {
  return (
    <div className="backdrop no-print" aria-hidden="true">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice"
        fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
        {STAVES.map((d, s) => (
          <g key={s} className={s ? "backdrop-staff backdrop-staff-2" : "backdrop-staff"}>
            {[0, 1, 2, 3, 4].map((i) => <path key={i} d={d} transform={`translate(0 ${i * 14})`} />)}
          </g>
        ))}
      </svg>
    </div>
  );
}
