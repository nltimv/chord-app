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
        sheet = analyzer.analyze(path, Quality(args.quality), progress, lambda: False)
    except (AnalysisError, media.MediaError) as e:
        print(str(e), file=sys.stderr)
        return 1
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
    from .evaluate import evaluate_dir

    report = evaluate_dir(Path(args.dir), args.quality, out=sys.stderr)
    print(json.dumps(report, indent=2))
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
    a.add_argument("--quality", choices=["fast", "standard"], default="standard")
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

    e = sub.add_parser("eval", help="dev: score songs against .lab annotations with mir_eval")
    e.add_argument("dir")
    e.add_argument("--quality", choices=["fast", "standard"], default="standard")
    e.set_defaults(func=_cmd_eval)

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
