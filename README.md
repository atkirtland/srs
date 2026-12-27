# Obsidian SRS

Spaced-repetition review for the cards in your Obsidian vault: Markdown notes, CSV
files, and callouts, scheduled with FSRS. It runs inside Obsidian and works the same
on desktop and Android.

![Reviewing an image-occlusion card](docs/images/review-screen.png)

## Features

- **The same reviewer on desktop and Android.** Every screen and feature works on
  both, and your study data travels with your vault sync. Python and Node are only
  needed for the optional desktop tools.
- **Cards from your notes.** Markdown notes, CSV rows, and `[!srs]` callouts become
  cards through templates you define. Sync keeps them matched to your notes and
  keeps their review history.
- **FSRS scheduling** with per-profile weights you can
  [train on your own history](#train-fsrs).
- **Cards browser** with one search language for decks and searches, previews,
  tags, suspension, review history, and on-demand sessions.
- **Analytics** for recall, time spent, and repeated Again answers.
- **Keyboard and gamepad** review, with buttons you can remap on each device.
- **Add notes from forms** that append to your CSV files and warn about duplicates.
- **[Import from Anki](#import-from-anki)** with schedules and review history.

![Deck list with new, learning, and review counts](docs/images/deck-screen.png)

## Why one source

Your notes are the only copy of each card, and rules in `config/` turn them into
cards. Decks are search filters, so cards are always in the right deck. Editing a
note updates its cards, and every note of a kind gets the same templates. Unlike
exporting to Anki (for example with the Obsidian to Anki plugin), there's no second
copy to keep in sync: no duplicates and no edits stranded in Anki.

## Requirements

- Obsidian with the Dataview plugin, with JavaScript queries enabled
- Python and Node only for the desktop tools (Anki import, FSRS training)

## Quick start

### 1. Open the reviewer

Put this folder at `srs/` in your vault and add this to a note:

````markdown
```dataviewjs
await dv.view("srs", { root: "srs" });
```
````

Use your folder name for both paths. The reviewer's code lives in `tools/browser/`,
so keep that folder alongside `view.js` on every device.

### 2. Set up

From this folder, copy the local settings without overwriting existing files:

```sh
cp -n config/local.example.json config/local.json
```

Set `vault` to your vault directory, or leave it null to use this folder's parent.
Leave `timezone` null to use the system timezone. Local configuration and study
data are ignored by Git; only synthetic `*.example.json` files are tracked.

### 3. Add cards

- **Coming from Anki:** follow [Import from Anki](#import-from-anki).
- **Starting fresh:** copy `sources`, `cards`, `decks`, and `profile-rules` examples
  from `config/*.example.json` to matching `.json` filenames. Create `data/` and
  copy `config/profiles.example.json` to `config/profiles.json` and
  `config/weights.example.json` to `data/weights.json`. Supply
  `examples/notes.csv` in your vault with `question` and `answer` columns, or edit
  the source rules. The example weights are synthetic; train or supply your own
  profile before using them for study.

Then open the reviewer, run **Sources → Sync all**, and pick a deck.
[USAGE.md](USAGE.md) covers reviewing, the Cards browser, keys and controllers,
and keeping cards in sync with your notes.

## Import from Anki

Convert your Anki notes into vault notes first, keeping each Anki note ID in an
`anki_note_id` property or CSV column. The importer links that content to Anki's
schedules and history. Synchronize and close Anki, then copy `collection.anki2`
to a separate snapshot. Before closing, obtain the collection's day-zero date in
Anki's debug console:

```python
from datetime import datetime, timedelta
print(datetime.fromtimestamp(mw.col.sched.day_cutoff).date() - timedelta(days=mw.col.sched.today + 1))
```

From `migration/`:

```sh
cp -n config/exports.example.json config/exports.json
uv sync --locked --extra anki
uv run --extra anki python migrate.py inspect --collection /path/to/snapshot.anki2
```

Edit `config/exports.json` so each source group says where its notes live and which
Anki note type and fields they hold. Then close the reviewer on every device and import:

```sh
uv run --extra anki python migrate.py migrate \
  --collection /path/to/snapshot.anki2 --anki-version 26.9.4 \
  --day-zero YYYY-MM-DD
uv run --extra anki python migrate.py verify \
  --collection /path/to/snapshot.anki2 --anki-version 26.9.4 \
  --output ../verification.json
```

Use your actual version and day-zero date. The locked backend is Anki 26.9.4;
for another version, run `uv add --optional anki 'anki==YOUR_VERSION'` first.
Pass `--timezone` and `--rollover-hour` to `migrate` if the defaults differ from
Anki. Then open the reviewer and run **Sources → Sync all**. Verification
requires desktop Node. Future intervals can differ from Anki's fuzz/load balancing.

The import works on a new store or one you already use: it adds cards, history,
source rules, templates, profiles and decks, and never replaces existing ones.
See [Anki import details](migration/README.md).

## Train FSRS

From `tools/`, replace `preset-1` with a profile ID from **Profiles**:

```sh
uv sync --locked
uv run python srs.py train --profile preset-1 --output ../training.json
uv run python srs.py train --profile preset-1 --apply --output ../training.json
```

The first command previews; `--apply` updates the profile for future answers.
Existing due dates and history stay intact. Training needs 1,000 eligible
long-term examples by default.

## More

[Usage](USAGE.md) · [Architecture and configuration](ARCHITECTURE.md) · [Data formats](DATA_FORMAT.md) ·
[Development commands](tools/README.md) · [TODO](TODO.md)
