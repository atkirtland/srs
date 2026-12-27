from __future__ import annotations

import copy
from datetime import date, datetime, timezone, timedelta
import importlib.metadata
import json
from pathlib import Path
import sys
import os
import shutil
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import scheduling
import sources
import srs
import merge
from srs_tools.layout import read
from srs_tools.store import partition_paths, note_paths, publish
from anki.collection import Collection
from anki import deck_config_pb2


WEIGHTS = [0.4, 0.6, 2.4, 5.8, 4.9, 0.9, 0.8, 0.01, 1.5, 0.1, 0.9, 2.0, 0.1, 0.3, 1.6, 0.2, 2.9, 0.5, 0.6]


def fixture(root):
    os.environ["TZ"] = "UTC"
    __import__("time").tzset()
    path = root / "collection.anki2"
    col = Collection(str(path))
    col.db.execute("update col set crt=crt-172800")
    col.close()
    col = Collection(str(path))
    col.set_config("fsrs", True)
    col.set_config("rollover", 4)
    now = __import__("time").time()
    for i in range(6):
        did = col.decks.id(f"Parent::Preset{i}")
        preset = col.decks.get_config(1) if i == 0 else col.decks.add_config(f"Preset{i}")
        preset["fsrsParams5"] = [x * (1 + .005 * i) if j < 4 else x for j, x in enumerate(WEIGHTS)]
        preset["new"]["perDay"] = 7
        preset["rev"]["perDay"] = 50
        col.decks.update_config(preset)
        deck = col.decks.get(did)
        deck["conf"] = preset["id"]
        col.decks.save(deck)
        for category in (0, 1, 2, 3):
            note = col.new_note(col.models.current())
            note["Front"] = "PRIVATE QUESTION MUST NOT SURVIVE"
            note["Back"] = "PRIVATE ANSWER MUST NOT SURVIVE"
            col.add_note(note, did)
            cid = col.find_cards(f"nid:{note.id}")[0]
            card = col.get_card(cid)
            card.type = category
            card.queue = 0 if category == 0 else 2 if category == 2 else 1
            card.ivl = 5 if category else 0
            card.due = col.sched.today if category == 2 else int(now - 300) if category else 1
            card.left = 1 if category in (1, 3) else 0
            card.reps = 2 if category else 0
            card.lapses = 1 if category == 3 else 0
            col.update_card(card)
            if category:
                col.db.execute("update cards set data=? where id=?", '{"s":5,"d":7,"dr":0.9}', cid)
                col.db.execute("insert into revlog values (?,?,?,?,?,?,?,?,?)",
                               int((now - 5 * 86400) * 1000) + i * 10 + category, cid, 0, 3, 5, 3, 2500, 1200, 1)
    col.close()
    return path


FORBIDDEN = {"deck_id", "original_deck_id", "anki_notetype", "anki_ordinal", "group", "note_uid", "source",
             "locator", "history", "_deck_id", "_notetype", "_ordinal"}
NODE = os.environ.get("NODE") or shutil.which("node")
TOOLS = Path(__file__).resolve().parents[2] / "tools"


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.collection = fixture(self.root)
        col = Collection(str(self.collection))
        self.day_zero = datetime.fromtimestamp(col.sched.day_cutoff, timezone.utc).date() - timedelta(days=col.sched.today + 1)
        col.close()
        self.raw = srs.read_snapshot(self.collection)
        self.config = json.loads((Path(__file__).resolve().parents[1] / "config/srs.example.json").read_text())
        self.config["groups"] = {}
        self.exports = {"test": sources.Export("data/test.csv", "Basic", (
            sources.Field("Front", "front", sources.text), sources.Field("Back", "back", sources.text)))}
        self.model = next(m for m in srs.models_from_snapshot(self.raw).values() if m["name"] == "Basic")

    def tearDown(self):
        self.temp.cleanup()

    def build(self, timezone_name="UTC"):
        return srs.build_export(self.raw, self.root, self.exports, copy.deepcopy(self.config),
                                self.day_zero, timezone_name, 4, importlib.metadata.version("anki"))

    def migrate(self, data_dir=None, data=None):
        data_dir = data_dir or self.root / "store"
        return merge.merge(data or self.build(), data_dir, data_dir.parent / "config", self.exports)

    def store(self, data_dir=None):
        data_dir = data_dir or self.root / "store"
        manifest = read(data_dir / "manifest.json")
        cards = [c for p in partition_paths(manifest) for c in read(data_dir / p)]
        notes = [n for p in note_paths(manifest) for n in read(data_dir / p)]
        return manifest, cards, notes

    def load_in_reviewer(self, data_dir=None):
        """Compose and hydrate the store with the reviewer's own modules."""
        data_dir = data_dir or self.root / "store"
        config = data_dir.parent / "config"
        script = f"""
const fs=require('node:fs');const SRS=require({json.dumps(str(TOOLS / 'browser/index.js'))});
const r=p=>JSON.parse(fs.readFileSync(p,'utf8'));const c={json.dumps(str(config))},d={json.dumps(str(data_dir))};
const parts={{sources:r(c+'/sources.json'),cards:r(c+'/cards.json'),decks:r(c+'/decks.json'),assignments:r(c+'/profile-rules.json'),profiles:r(c+'/profiles.json'),weights:r(d+'/weights.json')}};
const study=SRS.composeStudyDocuments(parts);const m=r(d+'/manifest.json');
const read=(kind,n)=>Array.from({{length:n}},(_,i)=>r(`${{d}}/${{kind}}/${{kind}}-${{String(i).padStart(5,'0')}}.json`)).flat();
const cards=SRS.configuredCards(SRS.hydrateCatalog(read('cards',m.partition_count),read('notes',m.note_partition_count),study),parts.cards);
const out=cards.map(card=>({{id:card.id,template:card.template?.key??null,profile:SRS.studyProfileId(card,study,m),
  decks:Object.keys(study.decks).filter(id=>SRS.studyDeckMatches(card,id,study,m))}}));
process.stdout.write(JSON.stringify(out));"""
        import subprocess
        result = subprocess.run([NODE, "-e", script], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return {c["id"]: c for c in json.loads(result.stdout)}

    def test_fresh_import_writes_the_current_format_and_configuration(self):
        report = self.migrate()
        self.assertEqual(report["imported_cards"], 24)
        manifest, cards, notes = self.store()
        self.assertEqual(set(manifest["scheduling"]), {"collection", "source_anki_version", "parameter_policy"})
        self.assertEqual(manifest["revision"], manifest["import_id"])
        self.assertEqual(len(cards), 24)
        for card in cards:
            self.assertFalse(FORBIDDEN & set(card), card)
            self.assertEqual(card["template_key"], f"anki-{self.model['id']}-0")
        self.assertEqual({n["rule_id"] for n in notes}, {"test"})
        self.assertTrue(all(n["locator"] == {"path": "data/test.csv", "kind": "csv", "candidates": ["data/test.csv"]} for n in notes))
        config = self.root / "config"
        templates = read(config / "cards.json")
        self.assertNotIn("anki_notetype", json.dumps(templates))
        self.assertEqual(templates["rules"]["test"]["templates"], [f"anki-{self.model['id']}-0"])
        self.assertEqual(read(config / "sources.json")["rules"]["test"]["fields"][0]["name"], "Front")
        profiles, weights = read(config / "profiles.json"), read(self.root / "store/weights.json")
        self.assertEqual(len(profiles["profiles"]), 6)
        self.assertEqual(set(profiles["profiles"]), set(weights["profiles"]))
        self.assertTrue(all(len(w["weights"]) == 19 for w in weights["profiles"].values()))
        # Every preset holds four cards; the rule takes one, the other five are exceptions.
        self.assertEqual(sorted(report["profile_exceptions"].values()), [4] * 5)
        decks = read(config / "decks.json")["decks"]
        self.assertEqual(sorted(d["name"] for d in decks.values()),
                         ["All cards", "Parent"] + [f"Parent::Preset{i}" for i in range(6)])
        parent = next(d for d in decks.values() if d["name"] == "Parent")
        self.assertEqual(parent["filter"], {"groups": []})
        self.assertTrue(all(d.get("new_limit") == 7 and d.get("review_limit") == 50 for d in decks.values() if "Preset" in d["name"]))
        # One group spans every deck, so each deck lists its cards by ID.
        self.assertEqual(len(report["decks"]["listed_by_card_id"]), 6)
        for path in self.root.rglob("*"):
            if path.is_file() and path.suffix in (".json", ".jsonl"):
                self.assertNotIn("PRIVATE", path.read_text())
        logs = list((self.root / "store/reviews").glob("anki-*.jsonl"))
        self.assertEqual(sum(len(p.read_text().splitlines()) for p in logs), 18)

    @unittest.skipUnless(NODE, "Node loads the result with the reviewer's modules")
    def test_reviewer_loads_the_import_with_anki_presets_and_decks(self):
        data = self.build()
        self.migrate(data=copy.deepcopy(data))
        loaded = self.load_in_reviewer()
        decks = read(self.root / "config/decks.json")["decks"]
        names = {k: d["name"] for k, d in decks.items()}
        for card in data["cards"]:
            seen = loaded[card["id"]]
            self.assertEqual(seen["template"], card["template_key"])
            deck = data["scheduling"]["decks"][card["_deck_id"]]
            self.assertEqual(seen["profile"], f"preset-{deck['normal'].get('config_id', '1')}")
            self.assertEqual(sorted(names[d] for d in seen["decks"]), ["All cards", "Parent", deck["name"]])

    def test_rerunning_changes_nothing(self):
        self.migrate()
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file() and ("store" in p.parts or "config" in p.parts)}
        report = self.migrate()
        self.assertEqual((report["imported_cards"], report["already_imported"], report["new_events"]), (0, 24, 0))
        self.assertEqual(before, {p: p.read_bytes() for p in before})

    def existing_store(self, day_zero="2020-01-01"):
        """A store made without Anki: one local card with an answer, its own profile and decks."""
        from srs_tools import layout
        data_dir, config = self.root / "store", self.root / "config"
        local = {"id": "local-card", "anki_card_id": None, "template_key": "recognition", "active": True, "supported": True,
                 "queue": 0, "card_type": 0, "due_ms": None, "anki_due": 0, "baseline": None, "scheduling": {"queue": 0},
                 "memory": {}, "note_id": "local-note"}
        note = {"id": "local-note", "uid": "local:00000000-0000-4000-8000-000000000000", "rule_id": "words",
                "locator": {"path": "words.csv", "kind": "csv"}}
        manifest = {"format_version": 2, "import_id": "existing-import", "revision": "r1", "collection_key": "none",
                    "timing": {"day_zero": day_zero, "timezone": "UTC", "rollover_hour": 4},
                    "scheduling": {"collection": {}, "source_anki_version": None, "parameter_policy": None}}
        publish(data_dir, None, manifest, [local], [note])
        answer = data_dir / "reviews/computer-2026-12.jsonl"
        answer.parent.mkdir()
        answer.write_text(json.dumps({"format_version": 1, "kind": "answer", "id": "a1", "card_id": "local-card"}) + "\n")
        layout.write(config / "sources.json", {"format_version": 1, "rules": {"words": {"sources": ["words.csv"], "fields": [
            {"name": "Front", "source": "front", "transform": "text", "required": True}]}}})
        layout.write(config / "cards.json", {"format_version": 1, "groups": {"words": {"templates": [
            {"key": "recognition", "enabled": True, "required_fields": ["Front"], "front": "{{Front}}", "back": "{{Front}}"}]}},
            "rules": {"words": {"templates": ["recognition"], "profile": "mine"}}})
        layout.write(config / "decks.json", {"format_version": 1, "decks": {"all": {"name": "All cards", "parent_id": None, "filter": {}}}})
        layout.write(config / "profile-rules.json", {"format_version": 1, "rules": []})
        layout.write(config / "profiles.json", {"format_version": 1, "default_profile": "mine", "profiles": {"mine": {"name": "Mine", "settings": {
            "algorithm": "FSRS-6", "desired_retention": .9, "maximum_interval": 36500, "learning_steps": [1], "relearning_steps": [10], "enable_fuzz": False}}}})
        layout.write(data_dir / "weights.json", {"format_version": 1, "profiles": {"mine": {"weights": merge.DEFAULT_WEIGHTS, "parameter_policy": "x"}}})
        return answer

    def test_import_into_an_existing_store_keeps_its_cards_answers_and_identity(self):
        answer = self.existing_store()
        answer_bytes = answer.read_bytes()
        report = self.migrate()
        self.assertEqual(report["imported_cards"], 24)
        manifest, cards, notes = self.store()
        self.assertEqual(manifest["import_id"], "existing-import")
        self.assertEqual(manifest["collection_key"], "none")
        self.assertEqual(cards[0]["id"], "local-card")
        self.assertEqual(len(cards), 25)
        self.assertEqual(answer.read_bytes(), answer_bytes)
        profiles = read(self.root / "config/profiles.json")
        self.assertEqual(profiles["default_profile"], "mine")
        self.assertIn("mine", profiles["profiles"])
        decks = read(self.root / "config/decks.json")["decks"]
        self.assertEqual(decks["all"], {"name": "All cards", "parent_id": None, "filter": {}})
        parent = next(k for k, d in decks.items() if d["name"] == "Parent")
        self.assertEqual(decks[parent]["parent_id"], "all")
        self.assertEqual(read(self.root / "config/cards.json")["rules"]["words"]["profile"], "mine")

    def test_anki_day_numbers_move_to_the_store_day_zero(self):
        self.existing_store(day_zero=(self.day_zero - timedelta(days=10)).isoformat())
        data = self.build()
        self.migrate(data=copy.deepcopy(data))
        _, cards, _ = self.store()
        stored = {c["id"]: c for c in cards}
        for card in data["cards"]:
            moved = stored[card["id"]]
            if card["queue"] == 2:
                self.assertEqual(moved["anki_due"], card["anki_due"] + 10)
                self.assertEqual(moved["baseline"]["anki_due"], card["baseline"]["anki_due"] + 10)
            else:
                self.assertEqual(moved["anki_due"], card["anki_due"])

    def test_a_card_answered_here_wins_over_anki_and_an_unanswered_one_takes_anki(self):
        data = self.build()
        answered, unanswered = data["cards"][0], data["cards"][1]
        self.existing_store()
        manifest, cards, notes = self.store()
        extra = [{**cards[0], "id": c["id"], "note_id": "local-note"} for c in (answered, unanswered)]
        publish(self.root / "store", manifest, dict(manifest, revision="r2"), extra, [])
        with (self.root / "store/reviews/computer-2026-12.jsonl").open("a") as log:
            log.write(json.dumps({"format_version": 1, "kind": "answer", "id": "a2", "card_id": answered["id"]}) + "\n")
        report = self.migrate(data=copy.deepcopy(data))
        self.assertEqual([c["card_id"] for c in report["conflicts"]], [answered["id"]])
        self.assertEqual(report["replaced_unanswered_cards"], 1)
        _, cards, _ = self.store()
        stored = {c["id"]: c for c in cards}
        self.assertIsNone(stored[answered["id"]]["anki_card_id"])
        self.assertEqual(stored[unanswered["id"]]["anki_card_id"], unanswered["anki_card_id"])
        events = [json.loads(line) for p in (self.root / "store/reviews").glob("anki-*.jsonl") for line in p.read_text().splitlines()]
        self.assertTrue(all(e["card_id"] is None for e in events if e["anki_card_id"] == answered["anki_card_id"]))

    def test_cloze_notes_make_one_template_and_numbered_cards(self):
        col = Collection(str(self.collection))
        cloze = col.models.by_name("Cloze")
        note = col.new_note(cloze)
        note["Text"] = "{{c1::one}} {{c2::two}}"
        col.add_note(note, col.decks.id("Parent::Preset0"))
        col.close()
        self.raw = srs.read_snapshot(self.collection)
        self.exports["cloze"] = sources.Export("data/cloze.csv", "Cloze", (sources.Field("Text", "text", sources.text),))
        data = self.build()
        made = sorted((c for c in data["cards"] if c["group"] == "cloze"), key=lambda c: c["cloze"])
        self.assertEqual([c["cloze"] for c in made], [1, 2])
        key = made[0]["template_key"]
        self.assertEqual({c["template_key"] for c in made}, {key})
        self.assertEqual([c["id"] for c in made], [srs.card_uid("cloze", made[0]["note_uid"], key),
                                                   srs.card_uid("cloze", made[0]["note_uid"], key + ":cloze:1")])
        self.assertEqual(len(data["config"]["groups"]["cloze"]["templates"]), 1)
        self.migrate(data=data)
        _, cards, _ = self.store()
        self.assertEqual(sorted(c["cloze"] for c in cards if "cloze" in c), [1, 2])

    @unittest.skipUnless(NODE, "Node runs the reviewer's Sync all")
    def test_sync_all_after_import_adds_retires_and_converts_nothing(self):
        import csv, io, subprocess
        col = Collection(str(self.collection))
        note = col.new_note(col.models.by_name("Cloze"))
        note["Text"] = "{{c1::one}} {{c2::two}}"
        col.add_note(note, col.decks.id("Parent::Preset0"))
        col.close()
        self.raw = srs.read_snapshot(self.collection)
        self.exports["cloze"] = sources.Export("data/cloze.csv", "Cloze", (sources.Field("Text", "text", sources.text, required=True),))
        basic = {n["id"]: n for n in self.raw["notes"] if n["mid"] == self.model["id"]}
        (self.root / "data").mkdir()
        rows = io.StringIO()
        writer = csv.writer(rows)
        writer.writerow(["anki_note_id", "front", "back"])
        writer.writerows([nid, f"Q{nid}", f"A{nid}"] for nid in basic)
        (self.root / "data/test.csv").write_text(rows.getvalue())
        (self.root / "data/cloze.csv").write_text(f"anki_note_id,text\n{note.id},{{{{c1::one}}}} {{{{c2::two}}}}\n")
        self.migrate()
        files = {f"srs/config/{p.name}": p.read_text() for p in (self.root / "config").glob("*.json")}
        files.update({f"srs/data/{p.relative_to(self.root / 'store').as_posix()}": p.read_text()
                      for p in (self.root / "store").rglob("*.json")})
        files.update({f"data/{name}": (self.root / "data" / name).read_text() for name in ("test.csv", "cloze.csv")})
        script = """const fs=require('node:fs'),SRS=require(process.argv[1]);(async()=>{
 const input=JSON.parse(fs.readFileSync(0,'utf8')),files=new Map(Object.entries(input).map(([p,text])=>[p,{text,mtime:1}]));
 const stat=p=>files.has(p)?{path:p,file:true,mtime:1,size:files.get(p).text.length}:[...files.keys()].some(k=>k.startsWith(p+'/'))?{path:p,file:false}:null;
 const io={read:async p=>files.get(p)?.text??null,stat,files:()=>[...files.keys()].map(stat),write:async(p,t)=>files.set(p,{text:t,mtime:2}),remove:async p=>files.delete(p),metadata:async()=>({})};
 const rows=new Map(),cache={get:async k=>rows.get(k),put:async(k,v)=>rows.set(k,v)};
 const r=(await new SRS.CardMaintenance(io,'srs',cache,{now:()=>Date.now()}).plan()).result;
 process.stdout.write(JSON.stringify({added:r.added,restored:r.restored,retired:r.retired,updated:r.updated,cards:r.cards,issues:r.issues}));
})().catch(e=>{console.error(e);process.exitCode=1;});"""
        result = subprocess.run([NODE, "-e", script, str(TOOLS / "browser/index.js")], input=json.dumps(files), capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads(result.stdout)
        self.assertEqual((plan["added"], plan["restored"], plan["retired"], plan["updated"], plan["cards"]), (0, 0, 0, 0, 26), plan)

    def test_parameter_provenance_and_source_version(self):
        data = self.build()
        preset = next(v for v in data["scheduling"]["presets"].values() if v["settings"]["fsrs_params_5"])
        self.assertEqual(len(preset["settings"]["fsrs_params_5"]), 19)
        effective = scheduling.effective(data["scheduling"], data["cards"][0]["_deck_id"])
        self.assertEqual(effective["parameter_field"], "fsrs_params_5")
        self.assertIsNone(scheduling.metadata(self.raw)["parameter_policy"])

    def test_month_boundaries_and_log_limit(self):
        data = self.build()
        for i, stamp in enumerate((1738367999999, 1738368000000)):
            data["observations"].append({"format_version": 2, "kind": "historical_review", "id": f"test-{i}",
                                         "review_time_ms": stamp, "card_id": None, "anki_card_id": "none"})
        with patch.object(merge, "LOG_LIMIT", 1500):
            self.migrate(data=data)
        files = list((self.root / "store/reviews").glob("*.jsonl"))
        self.assertTrue(any("2025-01" in p.name for p in files))
        self.assertTrue(any("2025-02" in p.name for p in files))
        self.assertTrue(any("-002.jsonl" in p.name for p in files))
        self.assertTrue(all(p.stat().st_size <= 1500 for p in files))

    def test_native_backend_all_six_presets_and_four_states(self):
        node = os.environ.get("NODE") or shutil.which("node")
        if not node:
            self.skipTest("Node is needed only for desktop browser verification")
        import verification
        destination = self.root / "store"
        self.migrate(destination)
        args = SimpleNamespace(collection=self.collection, data=destination,
                               anki_version=importlib.metadata.version("anki"), node=node, output=self.root / "verification.json")
        self.assertEqual(verification.run(args), 0)
        report = json.loads(args.output.read_text())
        self.assertFalse(report["issues"])
        self.assertFalse(report["deterministic_differences"])
        self.assertEqual(len(report["answer_transitions"]), 96)
        for difference in report["scheduling_differences"]:
            self.assertEqual(set(difference["differences"]), {"interval_days"})
        manifest = json.loads((destination / "manifest.json").read_text())
        partition = destination / partition_paths(manifest)[0]
        partition.write_text(json.dumps(json.loads(partition.read_text())[1:]))
        self.assertEqual(verification.run(args), 2)
        report = json.loads(args.output.read_text())
        self.assertEqual([i["kind"] for i in report["issues"]], ["snapshot-coverage"])
        self.assertNotIn("source", report["transition_inputs"][0]["card"])

    def test_native_sub_point_one_stability_and_saved_last_review(self):
        node = os.environ.get("NODE") or shutil.which("node")
        if not node:
            self.skipTest("Node is needed only for desktop browser verification")
        import verification
        col = Collection(str(self.collection))
        try:
            for preset in col.decks.all_config():
                if preset.get("fsrsParams5"):
                    preset["fsrsParams5"][0] = .09347633
                    col.decks.update_config(preset)
            saved_time = int(__import__("time").time())
            for cid, payload in col.db.all("select id, data from cards where type != 0"):
                memory = json.loads(payload)
                memory["lrt"] = saved_time
                col.db.execute("update cards set data=? where id=?", json.dumps(memory), cid)
        finally:
            col.close()
        self.raw = srs.read_snapshot(self.collection)
        data = self.build()
        for card in data["cards"]:
            if card["card_type"]:
                self.assertEqual(card["baseline"]["last_review"], saved_time * 1000)
                self.assertNotEqual(card["baseline"]["last_review"], card["history"][-1]["review_time_ms"])
        destination = self.root / "store"
        self.migrate(destination, data)
        args = SimpleNamespace(collection=self.collection, data=destination,
                               anki_version=importlib.metadata.version("anki"), node=node,
                               output=self.root / "verification.json")
        self.assertEqual(verification.run(args), 0)
        report = json.loads(args.output.read_text())
        self.assertFalse(report["deterministic_differences"])
        self.assertTrue(all(set(d["differences"]) == {"interval_days"}
                            for d in report["scheduling_differences"]))

    def test_native_verification_uses_vault_timezone(self):
        node = os.environ.get("NODE") or shutil.which("node")
        if not node:
            self.skipTest("Node is needed only for desktop browser verification")
        import verification
        # Keep the collection's creation date in its original UTC offset while
        # running today's scheduling in New York (Anki's modern timing mode).
        col = Collection(str(self.collection))
        col.set_config("creationOffset", 0)
        col.close()
        self.raw = srs.read_snapshot(self.collection)
        data = srs.build_export(self.raw, self.root, self.exports, copy.deepcopy(self.config),
                                self.day_zero, "America/Chicago", 4, importlib.metadata.version("anki"))
        destination = self.root / "store"
        self.migrate(destination, data)
        args = SimpleNamespace(collection=self.collection, data=destination,
                               anki_version=importlib.metadata.version("anki"), node=node,
                               output=self.root / "verification.json")
        self.assertEqual(verification.run(args), 0)
        report = json.loads(args.output.read_text())
        native = report["native_timing"]
        self.assertEqual(native["today"], native["reviewer_reference_day"])
        from zoneinfo import ZoneInfo
        self.assertEqual(datetime.fromtimestamp(native["next_day_at"], ZoneInfo("America/Chicago")).hour, 4)

    def test_native_reconstruction_only_when_saved_memory_is_absent(self):
        original = self.build()
        cid = next(c["anki_card_id"] for c in original["cards"] if c["card_type"] == 2)
        col = Collection(str(self.collection))
        col.db.execute("update cards set data='{}' where id=?", int(cid))
        col.close()
        self.raw = srs.read_snapshot(self.collection)
        data = self.build()
        target = next(c for c in data["cards"] if c["anki_card_id"] == cid)
        self.assertIsNone(target["baseline"])
        saved = {c["id"]: copy.deepcopy(c["baseline"]) for c in data["cards"] if c["baseline"]}
        before = self.collection.read_bytes()
        scheduling.reconstruct_missing(data, self.collection)
        self.assertEqual(self.collection.read_bytes(), before)
        self.assertIsNotNone(target["baseline"])
        self.assertEqual(target["memory_origin"], "native_historical_reconstruction")
        for card in data["cards"]:
            if card["id"] in saved:
                self.assertEqual(card["baseline"], saved[card["id"]])


if __name__ == "__main__":
    unittest.main()
