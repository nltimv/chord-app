// The deployed version, as the server reports it: "1.2.3+42" for release 1.2.3, build 42 (see
// docs/releasing.md), or "dev" for a build that wasn't made by the release workflow.

/** "Chordlark 1.2.3 · build 42", or "Chordlark · development version". */
export function describeVersion(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  if (!s) return null;
  if (s === "dev") return "Chordlark · development version";
  const [version, build] = s.split("+", 2);
  return build ? `Chordlark ${version} · build ${build}` : `Chordlark ${version}`;
}
