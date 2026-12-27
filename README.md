# Obsidian SRS

Review cards from your Obsidian notes, CSV files, and callouts on desktop or
Android. Requires Obsidian and Dataview with JavaScript queries enabled.
Python and Node are only needed for desktop tools.

## Open the reviewer

Put this folder at `srs/` in your vault and add this to a note:

````markdown
```dataviewjs
await dv.view("srs", { root: "srs" });
```
````

Use your folder name for both paths. The reviewer's code lives in `tools/browser/`, so keep
that folder alongside `view.js` on every device. Select a deck to study.
**Bury** skips a card for the session; **Suspend** removes it from review until
unsuspended in **Cards** (Undo appears right after); **Undo review** reverses the latest answer
when it is still the card's latest state and the last event in that device's log.
**Cards** provides search, previews, suspension, tags, and review history.
Filter by note to see the cards from one vault file. **Review these cards** starts
an on-demand session with the due cards among the current results, in the current
sort order. Toggles beside the button add new, not-yet-due, or suspended cards;
**Review now** reviews one card whatever its status. Suspended cards stay suspended
after an answer. Answers reschedule normally; early
answers don't use up the daily review limit and are left out of recall analytics.
**Reset to new** (like Anki's Forget) returns cards to the end of the new queue, so
cards you have lost come back at each deck's daily new-card pace. Use it on one card
in the card editor, or on every result of a search with **Reset to new…** above the
results; both ask for a second click. Review history and repetition and lapse counts
are kept, and **Undo reset** restores the earlier schedule exactly as long as the card
hasn't been answered since.
**Analytics** shows recall, time spent, and repeated Again answers.
While reviewing, Space or Enter shows the answer, then 1–4 rate it (Space or Enter = Good).
A standard gamepad works too: A shows the answer then rates Good, B Again, X Hard, Y Easy.
**Tools → Review buttons** sets other keys or controller buttons (including Undo) for each device.

## Set up

From this folder, copy the local settings without overwriting existing files:

```sh
cp -n config/local.example.json config/local.json
```

Set `vault` to your vault directory, or leave it null to use this folder's parent.
Leave `timezone` null to use the system timezone. Local configuration and study
data are ignored by Git; only synthetic `*.example.json` files are tracked.

Choose one starting point:

- **Anki:** follow the import commands below.
- **Without Anki:** copy `sources`, `cards`, `decks`, and `profile-rules` examples
  from `config/*.example.json` to matching `.json` filenames. Create `data/` and
  copy `config/profiles.example.json` to `config/profiles.json` and
  `config/weights.example.json` to `data/weights.json`. Supply
  `examples/notes.csv` in your vault with `question` and `answer` columns, or edit
  the source rules. The example weights are synthetic; train or supply your own
  profile before using them for study.

## Add and update cards

Edit `config/sources.json` for source paths and fields, `config/cards.json` for
templates, and `config/decks.json` for deck filters. **Sources** shows the current
rules; **New deck** and **Edit** change deck membership. Decks and the Cards screen
use one search language; [QUERY.md](QUERY.md) lists its terms.

- **Sources → Sync all / Sync** (per source rule or file, also in the card menu):
  match cards to your notes and templates. Sync adds new cards, retires cards
  that are no longer generated, and restores retired cards that are generated
  again, keeping schedules and history. It asks before retiring, then a popup lists what changed.
- **Sources → Delete retired…** (all, or per source rule): permanently delete
  retired cards after a preview. Cards whose notes were deleted from the vault are
  selected by default; notes still in the vault and cards with review history are
  opt-in. Review logs are not changed.
- **Tools → Check content:** find missing fields, sources, and template errors.
- **Reload reviewer:** reload existing data without discovering new cards.

### CSV notes

You don't need to edit CSV files by hand:

- **Add note** (in the top bar, or beside a CSV file in **Sources**) opens a form
  with a box per column. Columns that a required field reads are marked `*`.
  Saving appends the row with a new `srs_note_id` and syncs that file, so the new
  cards are in the catalog and decks at once (as new cards, under the usual
  new-card limits). The form stays open for the next note. Choosing another file
  clears the form; if you've typed anything, it asks first.
- **Note fields** in the card editor edits a CSV card's row in place, then syncs the
  file. Only that row changes; the rest of the file keeps its quoting and line endings.
- Both forms warn about possible duplicates: rows in any configured CSV file with
  the same text in the rule's key column (by default, the column its first required
  field reads), ignoring case, spacing and HTML tags. Set `duplicate_fields` on a
  source rule to choose other columns. The warning doesn't block saving.

To enroll a Markdown note, add a blank `srs_note_id:` frontmatter field.
CSV rows and `[!srs]` / `[!anki]` blocks enroll automatically under matching source
rules. Sync fills missing IDs. Keep IDs, source-rule keys, and template keys
stable when editing. When moving a note between source rules, sync all and map its
old templates to destination templates in the dialog to preserve card history.

Run maintenance on one syncing device at a time. Choose a distinct **Device**
value on each device, sync the vault, `config/`, and all of `data/`, and let syncing
finish before switching devices. **Tools → Rebuild local index** rebuilds caches.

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

[Architecture and configuration](ARCHITECTURE.md) · [Data formats](DATA_FORMAT.md) ·
[Development commands](tools/README.md) · [TODO](TODO.md)
