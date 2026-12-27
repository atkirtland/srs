#!/usr/bin/env python3
"""Import an Anki collection snapshot into the SRS store, and verify scheduling against Anki."""
from __future__ import annotations

import argparse
from datetime import date
import json
from pathlib import Path
import sqlite3
import sys
from zoneinfo import ZoneInfoNotFoundError

HERE = Path(__file__).resolve().parent
PORTABLE = HERE.parent if (HERE.parent / "view.js").is_file() else None
sys.path.insert(0, str(HERE / "lib"))

import srs
from srs_tools.vault import ExportError
from srs_tools.settings import default_vault, default_timezone


def check_backend(requested):
    import importlib.metadata
    import scheduling
    installed = importlib.metadata.version("anki")
    if not scheduling.anki_versions_match(installed, requested):
        raise srs.SRSError(f"Installed Anki backend is {installed}; requested {requested}. "
                           f"Update the managed backend from migration/: uv add --optional anki 'anki=={requested}'")
    return installed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    inspect = commands.add_parser("inspect", help="read collection metadata and existing templates")
    inspect.add_argument("--collection", type=Path, required=True)
    inspect.add_argument("--output", type=Path)
    migrate = commands.add_parser("migrate", help="add a collection's cards, history, profiles and decks to the store")
    migrate.add_argument("--collection", type=Path, required=True)
    migrate.add_argument("--vault", type=Path, default=default_vault())
    migrate.add_argument("--templates", type=Path,
                         help="Anki-to-template mapping (default: config/srs.json, else config/srs.example.json)")
    migrate.add_argument("--data", type=Path, default=PORTABLE / "data" if PORTABLE else None)
    migrate.add_argument("--config-dir", type=Path, default=PORTABLE / "config" if PORTABLE else None)
    migrate.add_argument("--timezone", help="Anki scheduling timezone (default: local settings or system timezone)")
    migrate.add_argument("--day-zero", type=date.fromisoformat, required=True,
                         help="local calendar date corresponding to Anki scheduler day zero (YYYY-MM-DD)")
    migrate.add_argument("--rollover-hour", type=int, choices=range(24), default=4)
    migrate.add_argument("--anki-version", required=True, help="exact source desktop Anki version (install the same anki package)")
    migrate.add_argument("--report", type=Path, help="also write the import report here")
    verify = commands.add_parser("verify", help="compare representative answer transitions with a disposable Anki copy")
    verify.add_argument("--collection", type=Path, required=True)
    verify.add_argument("--data", type=Path, default=PORTABLE / "data" if PORTABLE else None)
    verify.add_argument("--anki-version", required=True)
    verify.add_argument("--node", default="node", help="desktop JS executable; never needed for reviewing")
    verify.add_argument("--output", type=Path, default=HERE / "verification.json")
    args = parser.parse_args(argv)
    try:
        if args.command == "inspect":
            raw = srs.read_snapshot(args.collection)
            result = {"collection": raw["col"], "models": srs.models_from_snapshot(raw),
                      "counts": {key: len(raw[key]) for key in ("notes", "cards", "revlog")}}
            content = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
            if args.output:
                args.output.write_text(content, encoding="utf-8")
            else:
                print(content, end="")
        elif args.command == "verify":
            import verification
            return verification.run(args)
        else:
            if args.vault is None or args.data is None or args.config_dir is None:
                raise srs.SRSError("--vault, --data and --config-dir are required outside the reviewer directory")
            import sources
            import scheduling
            import merge
            templates = args.templates or next(p for p in (HERE / "config/srs.json", HERE / "config/srs.example.json") if p.exists())
            config = srs.load_config(templates, sources.EXPORTS)
            installed = check_backend(args.anki_version)
            timezone_name = args.timezone or default_timezone()
            data = srs.build_export(srs.read_snapshot(args.collection), args.vault, sources.EXPORTS, config,
                                    args.day_zero, timezone_name, args.rollover_hour, installed)
            scheduling.reconstruct_missing(data, args.collection)
            report = merge.merge(data, args.data, args.config_dir, sources.EXPORTS)
            content = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
            if args.report:
                args.report.write_text(content, encoding="utf-8")
            summary = {k: report[k] for k in ("imported_cards", "replaced_unanswered_cards", "already_imported", "new_events", "decks", "profile_exceptions")}
            summary.update(conflicts=len(report["conflicts"]), content_problems=report["content_problems"])
            print(json.dumps(summary, ensure_ascii=False, indent=2))
            print(f"Imported into {args.data}. Open the reviewer and run Sources → Sync all.")
            return 2 if report["conflicts"] or report["issues"] else 0
        return 0
    except (ValueError, OSError, sqlite3.Error, ZoneInfoNotFoundError, ExportError, ImportError) as error:
        print(f"SRS: {error}", file=sys.stderr)
        if isinstance(error, ImportError) and "anki" in str(error):
            print("Anki is optional: run import/verification with uv run --extra anki python migrate.py ...", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
