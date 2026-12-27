"""Add an imported Anki collection to a new or existing store and its configuration.

Nothing already in data/ or config/ is replaced, with one exception: a card with
the same ID that was never answered here takes Anki's schedule. Anki-only details
are used to derive profiles and study decks, then dropped.
"""
from __future__ import annotations

import json
import os
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from pathlib import Path

import _shared
from srs_tools.core import SRSError, canonical, digest, write_immutable
from srs_tools.layout import read, write
from srs_tools.store import partition_paths, note_paths, publish, recover
from srs_tools import study

LOG_LIMIT = 32 * 1024 * 1024
STORED = ("id", "anki_card_id", "template_key", "cloze", "active", "supported", "queue", "card_type",
          "due_ms", "anki_due", "baseline", "memory_origin", "scheduling", "memory")
# ts-fsrs 5.2.3 default_w, for Anki presets that never had FSRS parameters.
DEFAULT_WEIGHTS = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796,
                   1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542]
CONFIG_DOCUMENTS = {
    "sources.json": {"format_version": 1, "rules": {}},
    "cards.json": {"format_version": 1, "groups": {}, "rules": {}},
    "decks.json": {"format_version": 1, "decks": {}},
    "profile-rules.json": {"format_version": 1, "rules": []},
    "profiles.json": None,  # Created with the first imported profile as default.
}


def source_rule(group, exports):
    """The source rule for an imported group, in config/sources.json form."""
    if group == "markdown-blocks":
        return {"sources": ["wiki"], "recursive": True, "kind": "block", "fields": [
            {"name": "Front", "source": "$front", "transform": "text", "required": True},
            {"name": "Back", "source": "$back", "transform": "text", "required": True}]}
    export = exports[group]
    rule = {"sources": [export.notes_directory] if isinstance(export.notes_directory, str) else list(export.notes_directory),
            "recursive": export.recursive,
            "fields": [{"name": f.anki, "source": f.source, "transform": f.transform.__name__,
                        "required": f.required, "missing_source": f.missing_source} for f in export.fields]}
    if export.filenames:
        rule["filenames"] = sorted(export.filenames)
    if export.required_property:
        rule["required_property"] = export.required_property
    if export.required_any_property:
        rule["required_any_property"] = list(export.required_any_property)
    if export.prepare_notes:
        rule["prepare"] = export.prepare_notes.__name__
    return rule


def profile_for(meta, deck_id):
    """Profile key, config entry and weights entry for cards in an Anki deck.

    One profile per preset; a deck that overrides the preset's retention gets its own.
    """
    deck = meta["decks"][deck_id]
    preset_id = str(deck["normal"].get("config_id", "1"))
    preset = meta["presets"][preset_id]
    settings = preset["settings"]
    retention = deck["normal"].get("desired_retention") or settings["desired_retention"]
    key, name = f"preset-{preset_id}", preset.get("name") or f"Imported preset {preset_id}"
    if abs(retention - settings["desired_retention"]) > 1e-9:
        key, name = f"{key}-retention-{round(retention * 100)}", f"{name} ({round(retention * 100)}% retention)"
    field = next((f for f in ("fsrs_params_6", "fsrs_params_5", "fsrs_params_4") if settings.get(f)), None)
    chosen = {"name": name, "settings": {
        "algorithm": "FSRS-6", "desired_retention": round(retention, 6),
        "maximum_interval": settings["maximum_review_interval"],
        "minimum_interval": max(1, settings["minimum_lapse_interval"]),
        "learning_steps": settings["learn_steps"], "relearning_steps": settings["relearn_steps"],
        "enable_fuzz": False, "short_term_with_steps": bool(meta["collection"].get("fsrsShortTermWithStepsEnabled"))}}
    trained = ({"weights": settings[field], "parameter_field": field, "parameter_policy": meta["parameter_policy"] or "anki-native",
                "source_anki_version": meta["source_anki_version"]} if field else
               {"weights": DEFAULT_WEIGHTS, "parameter_field": None, "parameter_policy": "ts-fsrs@5.2.3/default"})
    return key, chosen, trained


def derive_filter(selected, members):
    """A study filter matching exactly `selected` card IDs.

    `members` maps (group, template) to every card ID of that pair in the merged store.
    Whole groups and group+template pairs become filters, so cards added later by Sync
    join too; anything left over is listed by card ID.
    """
    remaining = set(selected)
    if not remaining:
        return {"groups": []}, 0
    by_group = defaultdict(set)
    for (group, _), ids in members.items():
        by_group[group] |= ids
    parts = []
    groups = sorted(g for g, ids in by_group.items() if ids and ids <= remaining)
    if groups:
        parts.append({"groups": groups})
        for group in groups:
            remaining -= by_group[group]
    pairs = defaultdict(list)
    for (group, template), ids in sorted(members.items()):
        if ids and ids <= remaining:
            pairs[group].append(template)
    for group, templates in pairs.items():
        parts.append({"groups": [group], "templates": templates})
        for template in templates:
            remaining -= members[(group, template)]
    if remaining:
        parts.append({"card_ids": sorted(remaining)})
    return (parts[0] if len(parts) == 1 else {"any": parts}), len(remaining)


def read_events(data_dir):
    """IDs of imported events already logged, and cards answered here."""
    logged, answered = set(), set()
    for path in sorted((data_dir / "reviews").glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            event = json.loads(line)
            kind = event.get("kind", "answer")
            if kind == "historical_review":
                logged.add(event["id"])
            elif kind in ("answer", "reset", "reset_undo"):
                # A reset also replaces the imported schedule with a local one.
                answered.add(event.get("card_id"))
    return logged, answered


def append_events(data_dir, events):
    """Append Anki history to monthly anki-*.jsonl logs, each at most 32 MiB."""
    reviews = data_dir / "reviews"
    reviews.mkdir(parents=True, exist_ok=True)
    buffers = {}
    for event in sorted(events, key=lambda e: (e["review_time_ms"], e["id"])):
        event = dict(event, device_id="anki")
        month = datetime.fromtimestamp(event["review_time_ms"] / 1000, timezone.utc).strftime("%Y-%m")
        line = (canonical(event) + "\n").encode("utf-8")
        if len(line) > LOG_LIMIT:
            raise SRSError("imported event exceeds the 32 MiB log limit")
        part = 1
        while True:
            path = reviews / f"anki-{month}{'' if part == 1 else f'-{part:03d}'}.jsonl"
            size = len(buffers.get(path, b"")) + (path.stat().st_size if path.exists() else 0)
            if size + len(line) <= LOG_LIMIT:
                buffers.setdefault(path, bytearray()).extend(line)
                break
            part += 1
    for path, payload in buffers.items():
        if path.exists() and path.stat().st_size and not path.read_bytes().endswith(b"\n"):
            raise SRSError(f"incomplete log: {path}")
        with path.open("ab") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())


def merge(data, data_dir, config_dir, exports):
    """Publish an import from catalog.build_export; return the report."""
    data_dir, config_dir = Path(data_dir), Path(config_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    recover(data_dir)
    report = data["report"]
    meta = data["scheduling"]
    previous = read(data_dir / "manifest.json") if (data_dir / "manifest.json").exists() else None
    old_cards, old_notes = [], []
    if previous:
        if previous.get("format_version") != 2 or "note_partition_count" not in previous:
            raise SRSError("This store uses an old layout; open it in the reviewer once, then retry")
        old_cards = [c for p in partition_paths(previous) for c in read(data_dir / p)]
        old_notes = [n for p in note_paths(previous) for n in read(data_dir / p)]
    docs = {name: read(config_dir / name) if (config_dir / name).exists() else json.loads(json.dumps(default))
            for name, default in CONFIG_DOCUMENTS.items()}
    weights = read(data_dir / "weights.json") if (data_dir / "weights.json").exists() else {"format_version": 1, "profiles": {}}
    if previous and not (config_dir / "sources.json").exists():
        raise SRSError(f"{data_dir} has data but {config_dir} has no sources.json; pass the matching --config-dir")
    if docs["profiles.json"] is not None and set(docs["profiles.json"]["profiles"]) - set(weights["profiles"]):
        raise SRSError("config/profiles.json has profiles without weights in data/weights.json")

    # Choose which Anki cards to add.
    logged, answered = read_events(data_dir)
    known_anki = {c["anki_card_id"] for c in old_cards if c.get("anki_card_id")}
    by_id = {c["id"]: c for c in old_cards}
    imported, conflicts, already, replaced = [], [], 0, 0
    for card in data["cards"]:
        if card["anki_card_id"] in known_anki:
            already += 1
            continue
        old = by_id.get(card["id"])
        if old:
            if old["id"] in answered or old.get("anki_card_id"):
                conflicts.append({"card_id": card["id"], "anki_card_id": card["anki_card_id"],
                                  "reason": "a card with this ID already has its own history here; kept it"})
                continue
            replaced += 1
        imported.append(card)
    imported_ids = {c["id"] for c in imported}
    skipped = {c["id"] for c in data["cards"]} - imported_ids

    # Anki day numbers count from the Anki day zero; the store may count from another.
    shift = 0
    if previous:
        shift = (date.fromisoformat(data["timing"]["day_zero"]) - date.fromisoformat(previous["timing"]["day_zero"])).days
        if {k: previous["timing"][k] for k in ("timezone", "rollover_hour")} != {k: data["timing"][k] for k in ("timezone", "rollover_hour")}:
            report["content_problems"].append({"kind": "timing", "message": "Anki's timezone or rollover differs from this store's; the store's is kept"})

    # Note bindings and stored cards.
    notes_by_key = {(n["rule_id"], n["uid"]): n for n in old_notes}
    new_notes, records = {}, []
    for card in imported:
        key = (card["group"], card["note_uid"])
        note = notes_by_key.get(key) or new_notes.get(key)
        if not note:
            note = {"id": digest(list(key)), "uid": card["note_uid"], "rule_id": card["group"], "locator": card["locator"]}
            new_notes[key] = note
        record = {k: card[k] for k in STORED if k in card}
        record["note_id"] = note["id"]
        if shift and record["queue"] != 0 and record["card_type"] != 0 and record["anki_due"] < 1_000_000_000:
            record["anki_due"] += shift
            if record["baseline"] and "anki_due" in record["baseline"]:
                record["baseline"] = dict(record["baseline"], anki_due=record["baseline"]["anki_due"] + shift)
        records.append(record)

    # Profiles: one per Anki preset (and retention override) that imported cards use.
    profiles_doc = docs["profiles.json"] or {"format_version": 1, "profiles": {}, "default_profile": None}
    card_profile, renamed = {}, {}
    for card in imported:
        key, chosen, trained = profile_for(meta, card["_deck_id"])
        if key not in renamed:
            final, n = key, 1
            while final in profiles_doc["profiles"] and (profiles_doc["profiles"][final], weights["profiles"].get(final)) != (chosen, trained):
                n += 1
                final = f"{key}-{data['collection_key']}" + (f"-{n}" if n > 2 else "")
            renamed[key] = final
            if final not in profiles_doc["profiles"]:
                profiles_doc["profiles"][final], weights["profiles"][final] = chosen, trained
                if not trained["parameter_field"]:
                    report["content_problems"].append({"kind": "default-weights", "profile": final,
                                                      "message": "Anki preset has no FSRS parameters; using FSRS defaults until you train this profile"})
        card_profile[card["id"]] = renamed[key]
    if card_profile and not profiles_doc["default_profile"]:
        profiles_doc["default_profile"] = Counter(card_profile.values()).most_common(1)[0][0]

    # Source rules, templates and card bindings for the groups that imported cards use.
    sources_doc, cards_doc = docs["sources.json"], docs["cards.json"]
    mapping = data["config"]["groups"]
    used = defaultdict(list)
    for card in imported:
        if card["group"] and card["template_key"] not in used[card["group"]]:
            used[card["group"]].append(card["template_key"])
    for group, keys in used.items():
        if group not in sources_doc["rules"]:
            sources_doc["rules"][group] = source_rule(group, exports)
        templates = cards_doc["groups"].setdefault(group, {"templates": []})["templates"]
        present = {t["key"] for t in templates}
        for template in mapping[group]["templates"]:
            if template["key"] in keys and template["key"] not in present:
                templates.append({k: v for k, v in template.items() if k not in ("anki_notetype", "anki_ordinal")})
        majority = Counter(card_profile[c["id"]] for c in imported if c["group"] == group).most_common(1)[0][0]
        rule = cards_doc["rules"].setdefault(group, {"templates": [], "profile": majority})
        ordered = [t["key"] for t in mapping[group]["templates"] if t["key"] in keys]
        rule["templates"] += [k for k in ordered if k not in rule["templates"]]

    # Which cards of each (group, template) the merged store holds, for deriving filters.
    group_of_note = {n["id"]: n["rule_id"] for n in old_notes}
    members = defaultdict(set)
    for card in old_cards:
        if card["id"] not in imported_ids and not card.get("retired") and group_of_note.get(card.get("note_id")):
            members[(group_of_note[card["note_id"]], card.get("template_key"))].add(card["id"])
    for card in imported:
        if card["group"] and card["template_key"]:
            members[(card["group"], card["template_key"])].add(card["id"])
    shown = {c["id"] for c in imported if c["group"] and c["template_key"]}

    # Profile exceptions: imported cards whose preset differs from their rule's profile.
    exceptions = defaultdict(set)
    for card in imported:
        if card["id"] in shown and card_profile[card["id"]] != cards_doc["rules"][card["group"]]["profile"]:
            exceptions[card_profile[card["id"]]].add(card["id"])
    for profile, ids in sorted(exceptions.items()):
        docs["profile-rules.json"]["rules"].append({"profile": profile, "filter": derive_filter(ids, members)[0]})

    # Study decks: the Anki deck tree under an "All cards" root.
    decks = docs["decks.json"]["decks"]
    root = next((k for k, d in decks.items() if d.get("parent_id") is None and d.get("filter") == {}), None)
    direct = defaultdict(set)
    for card in imported:
        if card["id"] in shown:
            direct[card["_deck_id"]].add(card["id"])
    in_subtree = defaultdict(int)
    for deck_id, ids in direct.items():
        cursor = deck_id
        while cursor:
            in_subtree[cursor] += len(ids)
            cursor = meta["decks"].get(cursor, {}).get("parent_id")
    deck_report = {"added": 0, "kept_existing": [], "listed_by_card_id": []}
    if in_subtree and root is None:
        root = "all" if "all" not in decks else f"anki-{data['collection_key']}"
        decks[root] = {"name": "All cards", "parent_id": None, "filter": {}}
    for deck_id, deck in meta["decks"].items():
        if not in_subtree.get(deck_id):
            continue
        if deck_id in decks:
            deck_report["kept_existing"].append(deck["name"])
            continue
        preset = meta["presets"][str(deck["normal"].get("config_id", "1"))]["settings"]
        query, leftover = derive_filter(direct[deck_id], members)
        decks[deck_id] = {"name": deck["name"], "parent_id": deck["parent_id"] or root, "filter": query,
                          "review_limit": deck["normal"].get("review_limit", preset.get("reviews_per_day")),
                          "new_limit": deck["normal"].get("new_limit", preset.get("new_per_day"))}
        decks[deck_id] = {k: v for k, v in decks[deck_id].items() if v is not None}
        deck_report["added"] += 1
        if leftover:
            deck_report["listed_by_card_id"].append({"deck": deck["name"], "cards": leftover})

    # Validate the complete configuration before writing anything.
    if profiles_doc["default_profile"] is None:
        raise SRSError("Nothing to import: the snapshot has no cards to add")
    composed = {"format_version": 1, "default_profile": profiles_doc["default_profile"],
                "profiles": {k: {**p, "settings": {**p["settings"], **weights["profiles"][k]}} for k, p in profiles_doc["profiles"].items()},
                "source_rules": {k: {**r, **cards_doc["rules"].get(k, {})} for k, r in sources_doc["rules"].items()},
                "decks": decks, "profile_rules": docs["profile-rules.json"]["rules"]}
    study.validate(composed)

    # Already-imported cards keep the history logged with them; a conflicting card's
    # history is archived without a card.
    events = []
    for event in data["observations"]:
        if event["id"] in logged or event["card_id"] in skipped and event["anki_card_id"] in known_anki:
            continue
        events.append(dict(event, card_id=None) if event["card_id"] in skipped else event)
    report.update(imported_cards=len(records), replaced_unanswered_cards=replaced, already_imported=already,
                  conflicts=conflicts, new_events=len(events), decks=deck_report,
                  profile_exceptions={k: len(v) for k, v in exceptions.items()})
    if not records and not events:
        return report

    # Write: history, then the catalog (manifest last), then configuration.
    append_events(data_dir, events)
    if previous:
        manifest = dict(previous)
        manifest["revision"] = digest({"previous": previous["revision"], "collection": data["collection_key"],
                                       "cards": [r["id"] for r in records]})
    else:
        import_id = digest({"cards": [{k: r[k] for k in ("id", "scheduling", "memory", "baseline")} for r in records],
                            "timing": data["timing"]})
        manifest = {"format_version": 2, "import_id": import_id, "revision": import_id,
                    "collection_key": data["collection_key"], "timing": data["timing"],
                    "scheduling": {"collection": meta["collection"], "source_anki_version": meta["source_anki_version"],
                                   "parameter_policy": meta["parameter_policy"]}}
    write_immutable(data_dir / "imports" / manifest["revision"] / "report.json", report)
    publish(data_dir, previous, manifest, records, list(new_notes.values()),
            added_at=datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"))
    write(data_dir / "weights.json", weights)
    for name, value in (("sources.json", sources_doc), ("cards.json", cards_doc), ("decks.json", docs["decks.json"]),
                        ("profile-rules.json", docs["profile-rules.json"]), ("profiles.json", profiles_doc)):
        if not (config_dir / name).exists() or read(config_dir / name) != value:
            write(config_dir / name, value)
    return report
