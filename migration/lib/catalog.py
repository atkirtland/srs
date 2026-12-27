"""Read an Anki snapshot into cards, history and templates for the current store format.

The result keeps Anki-only details (deck, preset, note type, ordinal) on each card
in underscore-prefixed fields. merge.py uses them to build profiles and decks,
then strips them, so they never reach config/ or data/.
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo

import scheduling
import _shared


def required_front_fields(template, fields):
    """Unconditional front fields are required; conditional sections stay optional."""
    required, stack = set(), []
    for marker, expression in re.findall(r"{{([#/^]?)([^{}]+)}}", template):
        if marker in ("#", "^"):
            stack.append(expression)
        elif marker == "/":
            if stack:
                stack.pop()
        elif not stack and expression.split(":")[-1] in fields:
            required.add(expression.split(":")[-1])
    return sorted(required)


def is_cloze(template):
    return "{{cloze:" in template.get("front", "")


def find_template(templates, notetype, ordinal):
    """The template for an Anki card, and its cloze number (None for normal templates).

    A cloze note type has one template; Anki gives the card for {{cN::}} ordinal N-1.
    """
    for template in templates:
        if template["anki_notetype"] != notetype:
            continue
        if is_cloze(template):
            return template, ordinal + 1
        if template["anki_ordinal"] == ordinal:
            return template, None
    return None, None


def generate_templates(raw, config, exports):
    """Add a template for each Anki card type that the mapping does not cover yet."""
    from srs import models_from_snapshot
    models = models_from_snapshot(raw)
    note_models = {n["id"]: n["mid"] for n in raw["notes"]}
    ordinals_by_model = defaultdict(set)
    for card in raw["cards"]:
        ordinals_by_model[note_models.get(card["nid"])].add(card["ord"])
    groups = config.setdefault("groups", {})
    for name, export in exports.items():
        templates = groups.setdefault(name, {"templates": []})["templates"]
        mapped_fields = {f.anki for f in export.fields}
        for model in models.values():
            fields = {f["name"] for f in model["flds"]}
            if export.notetype and model["name"] != export.notetype:
                continue
            if not export.notetype and not mapped_fields <= fields:
                continue
            for ordinal in sorted(ordinals_by_model[model["id"]] | {t["ord"] for t in model["tmpls"]}):
                if find_template(templates, model["name"], ordinal)[0]:
                    continue
                source = next((t for t in model["tmpls"] if t["ord"] == ordinal), next(iter(model["tmpls"]), {}))
                templates.append({"key": f"anki-{model['id']}-{ordinal}", "enabled": True, "anki_notetype": model["name"],
                                  "anki_ordinal": ordinal, "required_fields": required_front_fields(source.get("qfmt", ""), mapped_fields),
                                  "front": source.get("qfmt", ""), "back": source.get("afmt", "")})
    return config


def build_export(raw, vault, exports, config, day_zero, timezone_name, rollover=4, source_anki_version=None):
    from srs import card_uid, models_from_snapshot, normalize_due, note_uid, interval
    import sources
    import block_notes
    config = generate_templates(raw, config, exports)
    meta = scheduling.metadata(raw, source_anki_version)
    models = models_from_snapshot(raw)
    notes = {str(n["id"]): n for n in raw["notes"]}
    collection = str(raw["col"][0]["crt"])
    snapshot_ms = raw["col"][0]["mod"]
    history = defaultdict(list)
    for row in sorted(raw["revlog"], key=lambda x: x["id"]):
        history[str(row["cid"])].append({
            "format_version": 2, "kind": "historical_review", "id": f"anki:{collection}:{row['id']}",
            "collection_key": collection, "anki_revlog_id": str(row["id"]), "anki_card_id": str(row["cid"]),
            "review_time_ms": row["id"], "rating": row["ease"], "duration_ms": row["time"],
            "review_type": row["type"], "interval": interval(row["ivl"]),
            "previous_interval": interval(row["lastIvl"]), "original_review": row})
    # Vault notes that carry an Anki note ID, by (group, note identity).
    linked = {}
    problems = []
    for group, export in exports.items():
        try:
            loaded = sources.source_notes(vault, export)
        except (sources.ExportError, OSError) as error:
            problems.append({"kind": "source", "group": group, "message": str(error)})
            continue
        for note in loaded:
            try:
                identity = note_uid(note.metadata)
                if not identity or not identity.startswith("anki:"):
                    continue
                path = Path(str(note.path).split("#row-")[0]).resolve().relative_to(vault.resolve()).as_posix()
                locator = {"path": path, "kind": "csv" if path.endswith(".csv") else "markdown"}
                if (group, identity) in linked:
                    locator["error"] = f"Duplicate source identity {identity}"
                linked[(group, identity)] = locator
            except ValueError as error:
                problems.append({"kind": "identity", "message": str(error)})
    cards_by_note = defaultdict(list)
    for card in raw["cards"]:
        cards_by_note[str(card["nid"])].append(card)
    for block in block_notes.scan(vault):
        nid = str(block.note_id)
        model = models.get(notes.get(nid, {}).get("mid"), {})
        definition = config["groups"].setdefault("markdown-blocks", {"templates": []})
        for anki_card in cards_by_note[nid]:
            ordinal = anki_card["ord"]
            if find_template(definition["templates"], model.get("name"), ordinal)[0]:
                continue
            template = next((t for t in model.get("tmpls", []) if t["ord"] == ordinal), {})
            definition["templates"].append({"key": f"anki-{model.get('id')}-{ordinal}", "enabled": True,
                                           "anki_notetype": model.get("name"), "anki_ordinal": ordinal,
                                           "required_fields": ["Front", "Back"], "front": template.get("qfmt", "{{Front}}"),
                                           "back": template.get("afmt", "{{Back}}")})
        linked[("markdown-blocks", f"anki:{nid}")] = {"path": block.path.relative_to(vault.resolve()).as_posix(), "kind": "block"}

    def emptied(card):
        # Study decks are filters, so Anki filtered decks are not imported: a card in
        # one is imported into its home deck with its original due, as Anki's Empty does.
        if not card.get("odid"):
            return card
        queue = card["queue"] if card["queue"] < 0 else 0 if card["type"] == 0 else 2 if card["type"] == 2 \
            else 1 if card["odue"] > 1_000_000_000 else 3
        return dict(card, did=card["odid"], due=card["odue"] or card["due"], odid=0, odue=0, queue=queue)

    cards = []
    for card in raw["cards"]:
        card = emptied(card)
        nid, cid = str(card["nid"]), str(card["id"])
        identity = f"anki:{nid}"
        model = models.get(notes.get(nid, {}).get("mid"), {})
        deck = meta["decks"].get(str(card["did"]), {})
        candidates = []
        if ("markdown-blocks", identity) in linked:
            candidates.append((4, "markdown-blocks"))
        for group, export in exports.items():
            if (group, identity) in linked:
                candidates.append((3, group))
            elif deck.get("name") in export.candidate_decks:
                candidates.append((2, group))
            elif export.notetype == model.get("name"):
                candidates.append((1, group))
        candidates.sort(reverse=True)
        group = candidates[0][1] if candidates and (len(candidates) == 1 or candidates[0][0] > candidates[1][0]) else None
        template, cloze = find_template(config["groups"].get(group, {}).get("templates", []), model.get("name"), card["ord"])
        locator = linked.get((group, identity))
        if not locator and group:
            export = exports[group]
            paths = [export.notes_directory] if isinstance(export.notes_directory, str) else list(export.notes_directory)
            locator = {"candidates": paths, "kind": "unresolved"}
            if len(paths) == 1 and paths[0].endswith(".csv"):
                locator.update(path=paths[0], kind="csv")
        due = normalize_due(dict(card, queue=card["queue"] if card["queue"] >= 0 else
                                  0 if card["type"] == 0 else 2 if card["type"] == 2 else 1),
                            day_zero, ZoneInfo(timezone_name), rollover)
        settings = scheduling.effective(meta, card["did"])
        state = scheduling.saved_state(card, history[cid], due, settings, snapshot_ms)
        if template and group:
            suffix = template["key"] + (f":cloze:{cloze - 1}" if cloze and cloze > 1 else "")
            uid = card_uid(group, identity, suffix)
        else:
            uid = f"anki:{collection}:card:{cid}"  # Unmapped: kept with its history, but shown nowhere.
        stored = {"id": uid, "anki_card_id": cid, "note_uid": identity, "group": group,
                  "template_key": template["key"] if template else None, "locator": locator,
                  "active": True, "supported": True, "queue": card["queue"], "card_type": card["type"],
                  "due_ms": due, "anki_due": card["due"], "baseline": state,
                  "memory_origin": "saved" if state else "missing",
                  "scheduling": {k: card[k] for k in ("due", "ivl", "factor", "reps", "lapses", "left", "odue", "odid", "queue", "type")},
                  "memory": {k: v for k, v in json.loads(card.get("data") or "{}").items() if k in ("s", "d", "dr", "decay", "lrt")},
                  "history": history[cid],
                  "_deck_id": str(card["did"]), "_notetype": model.get("name"), "_ordinal": card["ord"]}
        if cloze:
            stored["cloze"] = cloze
        cards.append(stored)
    card_by_cid = {c["anki_card_id"]: c for c in cards}
    observations = []
    for cid, events in history.items():
        # Deleted-card observations still belong in the immutable imported log.
        for event in events:
            event["card_id"] = card_by_cid[cid]["id"] if cid in card_by_cid else None
            observations.append(event)
    unmapped = sum(1 for c in cards if not c["template_key"])
    if unmapped:
        problems.append({"kind": "unmapped", "cards": unmapped,
                         "message": "Anki cards with no source group or template; imported with history but not shown"})
    return {"collection_key": collection, "snapshot_ms": snapshot_ms,
            "timing": {"day_zero": day_zero.isoformat(), "timezone": timezone_name, "rollover_hour": rollover},
            "scheduling": meta, "cards": cards, "observations": observations, "config": config,
            "report": {"notes": len(notes), "cards": len(cards), "review_events": len(observations),
                       "issues": [], "content_problems": problems,
                       "verification": "unverified: run verify against the complete snapshot and source Anki version"}}
