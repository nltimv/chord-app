"""Command line: analyze, serve, eval, fetch-models (plan §7.7)."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import __version__


def _cmd_analyze(args: argparse.Namespace) -> int:
    from . import media, theory
    from .analysis.base import STAGE_TEXT, AnalysisError, Quality
    from .analysis.mock import get_analyzer
    from .config import Settings
    from .export import ExportOptions, export

    settings = Settings.from_env()
    path = Path(args.file)
    if not path.is_file():
        print(f"No such file: {path}", file=sys.stderr)
        return 2
    try:
        media.probe(path, max_seconds=settings.max_song_minutes * 60 if args.limit else None)
    except media.MediaError as e:
        print(str(e), file=sys.stderr)
        return 2
    analyzer = get_analyzer(settings.analyzer, settings.models_dir, settings.analysis_threads)

    def progress(stage, p):
        if not args.quiet:
            print(f"{STAGE_TEXT[stage]}…", file=sys.stderr)

    try:
        sheet = analyzer.analyze(path, Quality.STANDARD, progress, lambda: False)
    except (AnalysisError, media.MediaError) as e:
        print(str(e), file=sys.stderr)
        return 1
    if theory.off_standard(sheet.tuning_hz) and not args.quiet:
        cents = theory.tuning_cents(sheet.tuning_hz)
        print(f"Tuned to {theory.format_tuning(sheet.tuning_hz)} ({abs(cents)} cents "
              f"{'sharp' if cents > 0 else 'flat'})", file=sys.stderr)
    capo = args.capo
    if capo == "auto":
        sug = theory.suggest_capo(
            [(theory.display_label(c.label, transpose=args.transpose, simple=args.simple),
              c.end - c.start) for c in sheet.chords]
        )
        capo = sug.capo
        if not args.quiet:
            print(f"Suggested capo: {capo}", file=sys.stderr)
    opts = ExportOptions(transpose=args.transpose, capo=int(capo), simple=args.simple)
    text = export(sheet, args.format, path.stem, opts)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from .api.app import create_app
    from .config import ConfigError, Settings

    try:
        settings = Settings.from_env()
        app = create_app(settings, host=args.host)
    except ConfigError as e:
        print(f"Cannot start: {e}", file=sys.stderr)
        return 2
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        proxy_headers=True,
        forwarded_allow_ips=os.environ.get("FORWARDED_ALLOW_IPS", "127.0.0.1"),
        server_header=False,
        log_level=os.environ.get("LOG_LEVEL", "info"),
    )
    return 0


def _cmd_eval(args: argparse.Namespace) -> int:
    from .analysis.mock import get_analyzer
    from .config import Settings
    from .evaluate import compare_variants, evaluate, folder_cases, library_cases

    settings = Settings.from_env()
    if args.library:
        from .db import Database

        if not settings.db_path.is_file():
            print(f"No library in {settings.data_dir} (set DATA_DIR)", file=sys.stderr)
            return 2
        cases = library_cases(Database(settings.db_path), settings.media_dir)
        if not cases:
            print("No checked songs yet. In the app, open a song whose chords you have checked "
                  "all the way through and switch on \"I've checked every chord\".",
                  file=sys.stderr)
            return 1
    elif args.dir:
        if not Path(args.dir).is_dir():
            print(f"No such folder: {args.dir}", file=sys.stderr)
            return 2
        cases = folder_cases(Path(args.dir))
        if not cases:
            print(f"No audio files with a .lab file of the same name in {args.dir}",
                  file=sys.stderr)
            return 1
    else:
        print("Give a folder of songs with .lab files, or --library", file=sys.stderr)
        return 2
    analyzer = get_analyzer(settings.analyzer, settings.models_dir, settings.analysis_threads)
    variants = compare_variants() if args.compare else None
    report = evaluate(cases, analyzer, "standard", variants, out=sys.stderr)
    if args.json:
        print(json.dumps({"overall": report.overall(), "songs": report.songs,
                          "seconds": report.seconds}, indent=2))
    else:
        n = len(report.seconds)
        print(f"\n{n} song{'' if n == 1 else 's'}, share of time right:")
        print(report.table())
    return 0


def _library_db():
    from .config import Settings
    from .db import Database

    settings = Settings.from_env()
    if not settings.db_path.is_file():
        print(f"No library in {settings.data_dir} (set DATA_DIR)", file=sys.stderr)
        return None
    return Database(settings.db_path)


def _cmd_users(args: argparse.Namespace) -> int:
    from .users import list_users

    db = _library_db()
    if db is None:
        return 2
    rows = list_users(db)
    if args.json:
        print(json.dumps(rows, indent=2))
        return 0
    for r in rows:
        who = ("(songs from before single sign-on, or with a password)" if r["id"] == "local"
               else f"{r['email'] or '-'}  {r['name'] or ''}".rstrip())
        print(f"{r['id']:<14} {r['songs']:>5} songs  {who}")
    return 0


def _cmd_move_songs(args: argparse.Namespace) -> int:
    from .users import find_user, move_songs

    db = _library_db()
    if db is None:
        return 2
    try:
        src, dst = find_user(db, args.source), find_user(db, args.to)
    except ValueError as e:
        print(e, file=sys.stderr)
        return 1
    if src == dst:
        print("That is the same user.", file=sys.stderr)
        return 1
    n = move_songs(db, src, dst)
    print(f"Moved {n} song{'' if n == 1 else 's'} from {args.source} to {args.to}.")
    return 0


def _cmd_fetch_models(args: argparse.Namespace) -> int:
    from .analysis.weights import fetch
    from .config import default_models_dir

    fetch(Path(args.dir) if args.dir else default_models_dir())
    return 0


def _cmd_verify_models(args: argparse.Namespace) -> int:
    from .analysis.weights import verify
    from .config import default_models_dir

    d = Path(args.dir) if args.dir else default_models_dir()
    bad = verify(d)
    if bad:
        print(f"Missing or changed model files in {d}: {', '.join(bad)}", file=sys.stderr)
        return 1
    print(f"All model files present and checksums OK in {d}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="chordlark", description="Find the chords of a song, on CPU.")
    p.add_argument("--version", action="version", version=f"chordlark {__version__}")
    sub = p.add_subparsers(dest="cmd", required=True)

    a = sub.add_parser("analyze", help="find the chords of an audio or video file")
    a.add_argument("file")
    a.add_argument("--format", choices=["json", "chordpro", "txt"], default="txt")
    a.add_argument("--transpose", type=int, default=0, choices=range(-6, 7), metavar="N")
    a.add_argument("--capo", default="0", choices=[str(i) for i in range(10)] + ["auto"])
    a.add_argument("--simple", action="store_true", help="major and minor chords only")
    a.add_argument("--out", help="write to this file instead of standard output")
    a.add_argument("--no-limit", dest="limit", action="store_false",
                   help="ignore MAX_SONG_MINUTES")
    a.add_argument("-q", "--quiet", action="store_true")
    a.set_defaults(func=_cmd_analyze)

    s = sub.add_parser("serve", help="run the web app")
    s.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    s.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    s.set_defaults(func=_cmd_serve)

    e = sub.add_parser("eval", help="score the chords found for songs whose chords are known")
    e.add_argument("dir", nargs="?",
                   help="a folder of audio files with .lab files of the same name")
    e.add_argument("--library", action="store_true",
                   help="the songs marked as checked in the app (in DATA_DIR)")
    e.add_argument("--compare", action="store_true",
                   help="also score how chords were found before, and each change on its own")
    e.add_argument("--json", action="store_true", help="print every score as JSON")
    e.set_defaults(func=_cmd_eval)

    u = sub.add_parser("users", help="list the users (single sign-on) and their songs")
    u.add_argument("--json", action="store_true")
    u.set_defaults(func=_cmd_users)

    m = sub.add_parser("move-songs", help="give all of one user's songs to another")
    m.add_argument("source", metavar="FROM", help="email address or user id (local: the songs "
                   "from before single sign-on)")
    m.add_argument("--to", required=True, help="email address or user id")
    m.set_defaults(func=_cmd_move_songs)

    f = sub.add_parser("fetch-models", help="download the model weights (build time)")
    f.add_argument("--dir")
    f.set_defaults(func=_cmd_fetch_models)

    v = sub.add_parser("verify-models", help="check the model weights' checksums")
    v.add_argument("--dir")
    v.set_defaults(func=_cmd_verify_models)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
