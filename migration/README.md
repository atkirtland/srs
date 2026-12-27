# Anki import and verification

Run these commands from `migration/`. Copy a closed, synchronized Anki collection
before importing. The importer reads standalone `collection.anki2` snapshots;
`.apkg`/`.colpkg` packages and snapshots with pending WAL data are unsupported.
It does not write to the source collection.

## Import

Convert note content into the vault separately and keep Anki note IDs
(`anki_note_id`). Copy and customize `config/exports.example.json` as
`config/exports.json`: one source group per kind of note, with its vault paths,
Anki note type and field mapping. Optionally copy `config/srs.example.json` as
`config/srs.json` to choose template keys yourself (see below). These local files
are ignored by Git.

```sh
uv sync --locked --extra anki
uv run --extra anki python migrate.py inspect --collection /path/to/snapshot.anki2
uv run --extra anki python migrate.py migrate \
  --collection /path/to/snapshot.anki2 --anki-version 26.9.4 \
  --day-zero YYYY-MM-DD
```

Use the source Anki version and its actual day-zero date; see the
[setup instructions](../README.md#import-from-anki). The locked backend is 26.9.4.
For another version, install it with `uv add --optional anki 'anki==YOUR_VERSION'`.
The installed backend must match `--anki-version`.

Timezone defaults to the system timezone or ignored `../config/local.json`.
Use `--timezone` and `--rollover-hour` to match Anki. Paths default to the
containing vault, `../data/` and `../config/`; `--vault`, `--data` and
`--config-dir` override them. `--report` saves the full import report.
Close the reviewer on every device first, then open it and run **Sources → Sync all**.

### What the import writes

The import adds to a new or existing store and never replaces existing records:

- **Cards and history.** Each Anki card becomes a card with its saved schedule and
  memory state, `anki_card_id`, and its review log in `data/reviews/anki-*.jsonl`.
  Missing memory states are reconstructed with the native backend. A cloze note
  type maps to one template; its cards carry `cloze: N` for `{{cN::}}`.
- **Source rules and templates** for groups and template keys not configured yet.
  Templates come from `config/srs.json` when it maps the Anki card type
  (`anki_notetype` and `anki_ordinal` on a template), otherwise from the Anki
  template itself under the key `anki-<notetype id>-<ordinal>`. The Anki mapping
  stays in `migration/`; `config/cards.json` gets only the templates.
- **Profiles**: one per Anki preset used, with its FSRS weights in
  `data/weights.json`; a deck that overrides retention gets its own profile. A
  preset without FSRS parameters gets FSRS defaults; train it before relying on it.
  Each source rule takes its group's most common preset. Cards on other presets
  get rules in `config/profile-rules.json`.
- **Study decks** for the Anki deck tree, under an "All cards" root, with each
  preset's daily limits. A deck holding whole groups, or whole group+template
  pairs, gets that filter, so cards added later by Sync join it. Otherwise it
  lists its cards by ID; the report names those decks so you can rewrite them.

Rerunning with the same snapshot adds nothing. A card whose ID already exists keeps
its own history if it was answered here or came from Anki; otherwise Anki's schedule
replaces it. Conflicts are listed in the report, and their Anki history is archived
without a card. When the store already counts study days from another day zero,
Anki due days are converted to it.

Anki filtered decks are not imported, because study decks here are filters. A card
in one is imported into its home deck with its original due date, as if the
filtered deck had been emptied in Anki. Empty them in Anki before taking the
snapshot if you want verification to match exactly. Anki reviews after the import
are not brought over; answer cards here from then on.

## Verify

```sh
uv run --extra anki python migrate.py verify \
  --collection /path/to/snapshot.anki2 --anki-version 26.9.4 \
  --data ../data --output ../verification.json
```

Verification uses a disposable snapshot copy and desktop Node. `--node` selects
another Node executable. Presets and decks come from the snapshot; cards come from
the store by `anki_card_id`. Answer transitions use Anki's wall clock. The report
checks that every snapshot card was imported, then memory, learning steps, and
deterministic intervals for representative cards of each preset. Native
fuzz/load-balancing differences are reported separately and do not alone fail
verification. Exit status 2 indicates failed checks. Check your own collection and
devices before switching reviewers.

## Tests

```sh
uv sync --locked --extra anki
uv run --extra anki python -m unittest discover -s tests -v
```

Tests that load the result with the reviewer's modules need Node (`NODE` or `node`
on `PATH`). See [architecture](../ARCHITECTURE.md) for module responsibilities and
storage, [data formats](../DATA_FORMAT.md) for records, and
[desktop tools](../tools/README.md) for training.
