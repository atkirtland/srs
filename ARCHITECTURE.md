# Architecture

The reviewer runs in Obsidian through Dataview. It reads note content from the
vault and stores identities, scheduling metadata, and review events under `data/`.
Python handles desktop import, verification, and training; reviewing and card
maintenance run in the browser on desktop and Android.

See [README.md](README.md) for usage and [DATA_FORMAT.md](DATA_FORMAT.md)
for record fields and event formats.

## Code layout

| Location | Responsibility |
| --- | --- |
| `view.js`, `view.css` | Dataview entry point and styles. `view.js` imports `tools/browser/reviewer.js` and starts it; there is no build step. |
| `tools/browser/` | Rendering, scheduling, indexing, analytics, and card maintenance, as ES modules loaded directly by Obsidian on desktop and Android. Each `browser-*.js` module imports what it uses: `browser-core.js` (event validation, CSV sources, study days, review logs), `browser-review-index.js` (the IndexedDB review index), and so on; `vendor/` holds the ES-module builds of ts-fsrs and js-yaml, and `us-states.js` mirrors `srs_tools.configuration.US_STATES_BY_SLUG`. `index.js` re-exports the library for tests and scripts (`require('./index.js')` works from CommonJS under Node 22.12+). Obsidian caches loaded modules, so edits take effect after reloading it. |
| `tools/browser/view/` | The reviewer view: a module per screen (shell, decks, analytics, card browser, configuration, review, card editor) plus the plumbing around them (view state and lifecycle, content check, maintenance, source reading, review-index sync, card display, runtime preparation and hand-over, reset to new, undo, vault change tracking, startup). Each exports `install(ctx)`; `reviewer.js` runs them in filename order with one `ctx` per open reviewer. Mutable view state is read and written as `ctx.name`; a module takes constants and functions installed before it by name (`const {api, message} = ctx`) and reaches ones installed after it as `ctx.name`. Screens keep their testable logic in plain functions in `tools/browser/`: `browser-card-browser.js` for the card browser and its card editor, `browser-query.js` for the query language shared by the card browser and deck editor, `browser-review.js` for answer and settings events, undo and change tracking, `browser-sources.js` for note identities, tags, template fields and data-loading summaries. `browser-csv-notes.js` holds the row edits, form fields and duplicate checks behind the Add note form and the card editor's Note fields (view: `view/47-note-form.js`). `view/16-search-text.js` supplies the note text plain search reads besides rendered card text, behind a three-function source (`prepare`, `text`, `covers`) so another one, such as a cache kept across restarts, can replace raw field reading. |
| `tools/srs_tools/` | Configuration, vault parsing, training, and deck audits. |
| `migration/lib/` | Anki snapshot import, review bridge, native verification, and legacy conversion. |
| `schemas/` | Configuration and store schemas. |

## Source rules, study decks, and profiles

Editable configuration lives in `config/`. Scheduling profiles and generated
bindings live in `data/`. Vault note content is read on demand; an SRS note is a
stable identity plus a runtime set of fields, without a second content archive.

| Layer | Defined in |
| --- | --- |
| Source → SRS notes | `config/sources.json` |
| Notes → cards | `config/cards.json` |
| Cards → study decks | `config/decks.json` |
| Scheduling profiles and assignment | `config/profiles.json`, `config/profile-rules.json` |
| Trained scheduler weights | `data/weights.json` |
| Generated identities and source bindings | `data/notes/`, `data/cards/` |
| Answers and card-specific settings | `data/reviews/` |

These configuration layers are separate, and study deck membership uses filters.
Stored card records also retain scheduling baselines and, for imported cards, the
Anki card ID and native scheduling fields.

An Anki import (`migration/migrate.py migrate`) writes this same layout. Anki
presets become profiles, Anki decks become filter decks, and Anki note types and
card ordinals map to templates only inside `migration/`. It adds to existing
documents and never replaces what is there.

### Configuration and storage locations

All paths below are relative to this reviewer directory.

| Layer | Location | What it defines or stores |
| --- | --- | --- |
| Anki → vault conversion | Your external converter; compatibility adapter: `migration/config/exports.json` | Legacy import only. Ongoing tools and reviewer do not load this registry. |
| Vault source identity | Frontmatter / CSV: `anki_note_id`, `srs_note_id` (legacy `srs_uid` readable); block comments: `ID`, `SRS-ID` | Persistent identity independent of the source file's position. |
| Obsidian → SRS note | `config/sources.json` → `rules[rule-id]` | Source paths, field names, property mappings, transformations and selection filters. Field `name` names the SRS note field; `source` names the vault property. |
| SRS note → cards | `config/cards.json` → `rules[rule-id]`, `groups[rule-id].templates` | Selected templates, initial scheduling profile, front/back presentation and optional `when` filters. |
| SRS note bindings | `data/notes/notes-*.json` | `id`, source `uid`, `rule_id`, and a vault `locator`. One binding per source-rule/note-UID pair, shared by its cards. No export definitions or field recipes. |
| Note → card ID mapping | `data/cards/cards-*.json` → `note_id`, `id`, `template_key`, optional `cloze` | Each card points to its SRS note binding. Several card IDs may share one `note_id`; no separate mapping file is needed. Existing imported IDs are preserved. |
| New card ID generation | [tools/srs_tools/core.py](tools/srs_tools/core.py) → `card_uid()` | UUIDv5 from rule/group, persistent source UID and template key; cloze cards after `c1` also include the cloze number. |
| Card-specific settings | `data/reviews/<device>-YYYY-MM.jsonl` → `kind: "card_settings"` | Suspension, tags and optional profile override. |
| Profile assignment rules | `config/profile-rules.json` → `rules` | Optional; first matching filter assigns a profile. Precedence: explicit card override → matching rule → the card's source-rule `profile` in `config/cards.json` → profile stored when the card was created → default profile. |
| Current scheduling profiles | `config/profiles.json` → `profiles`, `default_profile` | Retention, steps, interval/daily limits, names. The Profiles screen edits this file. |
| Trained scheduler weights | `data/weights.json` → `profiles[id]` | FSRS `weights`, `parameter_policy`, `parameter_field`, `source_anki_version`. Written by the Anki import and training (training writes only this file); joined into each profile's `settings` at load. |
| Card scheduling state | Card partition → `baseline`; latest answer event → `state` | Due date, stability, difficulty and other scheduling state. |
| Historical scheduler settings | `data/scheduler-configs/<hash>.json` | Immutable settings referenced by answers through `scheduler_config_id`. |
| Study decks | `config/decks.json` → `decks` | Named card filters, parents and optional daily `review_limit`/`new_limit`. UI deck edits save here. |
| Catalog pointer and imported scheduling baseline | `data/manifest.json` | Catalog change token, partition counts, study-day timing, the import identity that answers refer to, and imported collection flags. |

The pipeline is **Obsidian source → SRS note fields → template/card variants →
card scheduling and reviews**. Notes hold source bindings, templates hold
presentation, decks select cards, and profiles schedule them. Generated card
records contain no source paths, field mappings, preparation functions or
export definitions. Runtime objects join these layers only in memory.

Schemas: [configuration](schemas/config.schema.json),
[data](schemas/data.schema.json). The old combined
[study schema](schemas/study.schema.json) documents the compatibility/runtime
composition; it is no longer the persistent configuration format.

There is no separate handwritten ID-map file. New card IDs are UUIDv5 values
from `(source-rule/group key, persistent source note UID, template key)` in
`tools/srs_tools/core.py:card_uid`; generated cloze cards after `c1` additionally include
their cloze number. Persisted imported card IDs are preserved. File paths and CSV row
positions do not define identity.

Profile assignment uses a card-specific override, then the first matching
`profile_rules` entry, then its source-assigned `profile_id`, then
`default_profile`. A profile supplies the card's interval settings (retention,
steps, interval bounds and FSRS weights); it sets no daily limits. Anki's deck
hierarchy, presets and daily counters are not kept.

Daily limits live on study decks: `review_limit` and `new_limit` (non-negative
integers; absent or null means no limit) cap that deck's cards today, children
included. Studying a deck applies its own limits and its parents'. Below it, a
subdeck's limit holds a card back only when every subdeck holding the card is
at its limit, so a card that also sits in an unlimited sibling still shows.
A limited deck outside the studied deck's line never holds its cards back, even
when the decks overlap; a limit of 0 parks a deck. Every answer counts toward
each limited deck that holds the card, whichever deck was being studied (answers
do not record the study deck). Reviews and interday learning use
`review_limit`; new cards use `new_limit` and also `review_limit` unless
`newCardsIgnoreReviewLimit` is set; intraday learning is never limited.
Allocation goes kind by kind (learning, reviews, new) in current due-day order,
so the earliest-due cards fill each allowance.

Filters support `paths` (exact paths or directory prefixes), `groups`,
`templates`, source/card `tags`, `properties`, and `card_ids`. Deck filters (not
profile rules or source rules) may also use `due`, `{"op": "<=", "days": 0}`, which
compares the card's due day **as of the start of the study day** with today plus
`days`. When the review snapshot is taken, `ReviewIndex.morningLatest` copies each
card's latest event, replacing it for cards answered today with the parent of the
first answer (`morningDueDay` turns that into a due day). Memberships read it, so
answers never move cards between decks during the day; the next study day takes a new
snapshot. The Python deck audit skips decks whose membership depends on `due`.
Values in a list are alternatives, except `tags` and `tag_prefixes`, which require all listed tags.
`tags` matches exactly; `tag_prefixes` matches a tag and its descendants (e.g. `oa/math` includes `oa/math/categories`). Prefix matching treats Anki `::` and Obsidian `/` as equivalent separators.
Different fields are combined with AND. Compose filters with `all`, `any`, and
`not`. Properties use exact values or `{"exists": true}` / `{"exists": false}`.
For example, a deck filter in `config/decks.json`:

```json
{"paths": ["examples/notes.csv"], "templates": ["recognition"]}
```

This includes existing and future recognition cards from that CSV. A filter such
as `{"groups": ["example-notes"]}` instead selects cards by their SRS note’s
source-rule ID, including unresolved sources. Add `templates` to select particular
cards generated from those notes. Parent decks include the union of their children.

Imported filters initially use legacy deck IDs. They can be replaced with source-rule
and template filters when those describe the intended membership. Splits of the same
source/template need an explicit property or tag; legacy filters can preserve those
splits until that distinction is defined. New cards always appear in **All cards**.
**New deck** and a deck’s **Edit** button edit the filter as a query (see
[QUERY.md](QUERY.md)): `tools/browser/browser-query.js` parses queries into these
filters and prints filters back as queries, and the card browser uses the same
language, adding terms for card text and other review state that decks can't use. **Sources** edits paths, mappings, templates and initial profiles together.
**Profiles** manages scheduling profiles and ordered profile assignment rules.
`tools/browser/configuration-editor.js` checks the complete configuration under the
store lock before writing changed documents. A failed multi-file save attempts to
restore earlier writes after checking for concurrent edits.
See [schemas/config.schema.json](schemas/config.schema.json).

## Card discovery

Structural Markdown notes are eligible only when they have an existing
`anki_note_id` or a `srs_note_id` field. To opt a new note in, add a blank field:

```yaml
srs_note_id:
```

Discovery fills that field with a stable UUID. Notes without either marker are
skipped and left untouched, even when their directory matches a source rule.
Existing Anki IDs take precedence and receive no extra ID.

All CSV rows and explicit `[!srs]` / `[!anki]` blocks are eligible. CSV rows
without an identity receive `srs_note_id`; blocks without an ID receive
`<!-- SRS-ID: <uuid> -->`. Legacy `srs_uid` identities remain readable, but that
field alone does not enroll a structural note. Identities survive content changes,
CSV reordering and file moves. After moving sources, update the source rule paths
and sync again. Sync preserves existing catalog entries and reviews.

Sync works at three scopes: **Sync all** at the top of **Sources**, **Sync** on a
source rule, and **Sync** on a file (also **Sync source file** in the card menu).
Every scope reconciles the same way: it adds cards for newly eligible notes and
templates, retires cards in scope that their notes no longer generate (a `when`
filter now excludes the note, a template was disabled or removed, or the note was
deleted), and restores retired cards that are generated again. Retiring sets
`retired: true` on the card record and keeps its ID, schedule and history. The
reviewer asks before a sync retires cards, then lists every added, updated, restored and retired card. A missing identity is looked up across
all configured sources first, so a note that moved is not retired. If any source
location in scope is unavailable, sync still adds and updates but skips
retirement, so an incomplete mount cannot look like deleted notes. Cards whose
source rule was removed from the configuration and unmapped imported cards are
never retired.

**Delete retired…** (at the top of **Sources**, or on a source rule) permanently
removes retired cards from the catalog, and note records left without cards. It
scans every configured source first and refuses an incomplete mount. The preview
groups retired cards by whether their note still exists anywhere in the vault:
cards whose notes were deleted are selected by default; cards whose notes still
exist (every template filtered out) are opt-in, because a note that becomes
eligible again then starts over as a new card. Cards with review history (imported
Anki reviews or any review-log entry) are excluded unless selected. Review logs
remain unchanged. Only retired cards are ever deleted; content errors alone never
make a card removable.

Each enabled template listed in a source rule generates a card. Optional
`when` filters on templates select variants using source properties, e.g.
`"when": {"properties": {"production": true}}`. Notes a `when` filter excludes are listed after
a sync ("Skipped by template filters"), and the card editor names the
templates skipped for the selected note, so a missing property is never silent. Cloze templates generate one
card per `{{cN::}}` number present in the mapped cloze field. Missing content stays visible as a
card error, with rating disabled. So does a card whose answer renders nothing after
the question (no text or media): fill in the note, or give the template a `when`
filter if the card doesn't apply to notes like it and sync to retire the card. Missing source paths are reported while other sources continue to scan.
Sync does not retire cards when a source path is unavailable or a rule disappears; suspend them explicitly when desired. Removing a
source rule does not change an existing card's identity or history. Template
keys and source-rule keys are identity-bearing names; keep them stable when
editing presentation.

## Browser scheduler

`tools/browser/browser-scheduler.js` owns the synchronous scheduling boundary.
`createScheduler(settings)` selects an internal adapter by algorithm; only
`FSRS-6` is registered, and unsupported algorithms fail explicitly. The adapter
exposes `version`, `initialize({card, history, now})`,
`nextState({card, state, manifest, now, rating})`, `validateState(state)`, and
`archiveSettings()`. Initialization accepts saved baselines or reconstructs
history and applies imported scheduling overrides. Transitions return serialized
states without mutating their inputs. FSRS construction, Anki compatibility
adjustments, learning steps, interval limits, and cutoff arithmetic stay inside
this module. Compatibility helpers remain available for tests and desktop
transition verification.

The reviewer uses adapters for baseline reconstruction, rating availability,
interval previews, and answers. Answer submission creates an adapter from current
effective settings inside the existing store lock, after configuration and remote
review checks. Configuration archives use its version and settings, excluding
daily allowances and preset labels. Canonical archive bytes, hashes, event
formats, and state schemas are unchanged; no stored data is migrated. The module is
`tools/browser/browser-scheduler.js`. Alternate algorithms, model loading,
asynchronous inference, and switching schedulers are deferred.

## Profile training

Training runs through `tools/srs.py train` using the standalone Rust FSRS optimizer.
It updates current profile settings only when `--apply` is supplied. Saved due
dates, memory states, imported baselines, identities, and review logs remain intact.
Existing 19-weight presets stay unchanged until training is applied; the optimizer
produces 21 FSRS-6 weights with recorded provenance.

Training deduplicates observations, follows the winning answer ancestry, and uses
the saved study timezone and rollover. A card reset to new (and not restored with
Undo reset) contributes only the reviews after its last reset. Same-day reviews remain history inputs but
are excluded as prediction targets. Histories without an initial learning/new
review are excluded. Evaluation reports in-sample log loss and RMSE; it does not
estimate held-out performance.

## Storage and synchronization

```text
srs/
  view.js, view.css          Dataview entry point for the browser reviewer
  config/
    sources.json            vault → SRS note rules
    cards.json              SRS note → card rules and templates
    decks.json              study deck filters
    profile-rules.json      scheduling profile assignment filters
    profiles.json           scheduling profiles (your settings)
  data/
    weights.json            trained FSRS weights per profile
    manifest.json
    imports/<revision>/
      report.json
    notes/
      notes-00000.json       source bindings shared by cards
    cards/
      cards-00000.json       note/card ID mapping and metadata; at most 250 cards
    reviews/
      anki-2026-11.jsonl
      computer-2026-11.jsonl
      android-2026-11.jsonl
      computer-2026-11-002.jsonl
  tools/                    ongoing CLI, parsers, training, browser reviewer modules/tests
    srs.py
    srs_tools/, browser/, tests/
    pyproject.toml, uv.lock
  migration/                optional Anki import, verification, initial setup
    migrate.py, lib/, tests/
    pyproject.toml, uv.lock
```

All version 2 events use device-specific UTC-month JSONL files, rotating at
**32 MiB**. Writers use the names `anki`, `computer`, and `android`; choose this
device in the reviewer's Device selector. Existing UUID-named logs remain readable.
Historical observations deduplicate by collection identity and original revlog ID and retain
the original review information without invented resulting states. Card records
hold initial scheduling baselines; legacy baseline events remain
readable. Local answer events
select resulting state and contribute local activity; imported observations never
double-count activity already in the saved deck counters.

Discovery scans source identities and updates only changed partitions, appending
new records without moving existing records between files. A recovery journal
protects interrupted writes; the manifest is updated last. It
writes no `raw.json`, note-field archive, or `history-*.json`. Existing new-review
logs and card UIDs survive the version 1 upgrade. Subsequent baseline changes
are blocked once new answers exist; presentation edits remain dynamic.

The device-local IndexedDB index is disposable and incremental. Unchanged logs
are not reread; appended logs verify their prefix and index only added records.
Replaced/deleted logs rebuild the index. Imported history is indexed separately
and loaded per card only when reconstruction is necessary. Syncthing conflict
copies remain on disk. Duplicate event IDs with different contents, malformed
records, and incomplete final lines visibly pause reviewing.

Both offline answer branches remain immutable. The latest `(review_time_ms,
event_id)` wins with its complete resulting state; losing branches are not replayed
onto it. Rebuild local index regenerates the cache from the synced files. Each
device appends only to its own log; Web Locks serialize writes when available.
Without Web Locks use one active reviewer window per device.

## Scheduling and Anki compatibility

The importer preserves saved Anki state and reconstructs missing memory through
the matching native backend. The reviewer uses deterministic intervals with rating
ordering and bounds; native Anki fuzz and load balancing can produce different
future intervals. Verification checks import coverage, memory/learning steps, and
deterministic scheduling separately from final native interval differences.
Study decks are filters, so Anki filtered decks are not imported. A card that sits
in one is imported into its home deck with its original due date, as if the filtered
deck had been emptied in Anki first.

On-demand sessions take the place of Anki's rescheduling filtered decks. The card
browser's filtered and sorted results (or a single card) become a fixed session
list held only in memory; cards leave it once answered unless a learning step brings
them back the same day. Only due cards join unless the browser's toggles add new,
not-yet-due, or suspended ones. The session remembers which cards were suspended when
chosen; a card suspended during the session leaves it. Answering a card suspended
only by its imported Anki queue also records `suspended: true` as a card setting,
because the new scheduler state would otherwise unsuspend it.
Answers go through the normal answer path, so FSRS sees the real elapsed time. An
answer to a card that was not due gets `early: true`; it does not use up the daily
review allowance and recall analytics leave it out.

## Reset to new

**Reset to new** (Anki's Forget) is in the card editor and, for every result of a
search, in the card browser's **Bulk action** menu. `view/65-reset.js` writes one `reset` event per card
(`resetEvent` and `planReset` in `browser-review.js`); a batch of cards is appended
with one read and write per log file (`appendReviews`). The event holds a new-card
state, placed after every queued new card, and the state it replaced. **Undo reset**
appends a `reset_undo` that restores that state, offered while the reset is still
the card's latest event; the card browser's Undo covers the whole last batch. Logs
are never rewritten, so resets sync like answers. Both events compete for the latest
state like answers but are not answers (`isAnswerEvent`): daily limits, introduced
counts and analytics skip them. A card suspended only by its imported queue gets an
explicit suspension setting, as when it is answered. See
[DATA_FORMAT.md](DATA_FORMAT.md#card-reset-reset-and-reset_undo).

The same menu's **Suspend** and **Unsuspend** (`planSuspension`) append one
`card_settings` event per changed card in a single batch. Their Undo writes each
card's previous explicit setting back (null for the imported default), only where
the card's `suspended` field still comes from that batch's event.

## Browser runtime and caches

The reviewer loads catalog partitions four at a time, then builds deck memberships
and ordered scheduling queues in memory. Ordinary deck switches and answers reuse
those structures. Configuration, catalog, settings, study-day, or relevant log
changes can rebuild them. Learning queues advance as cards become available.

IndexedDB stores disposable catalog and review indexes. Review indexing checkpoints
every 500 events, verifies appended log prefixes, and resumes interrupted scans.
Replaced or deleted logs trigger reconstruction, except that **Undo review**
retracts its own final answer from the index without a rebuild. Undo keeps the
last 50 answers of the session and takes them back newest first, each one only
while it is still the final line of its log. When Dataview
re-runs the block on the same component (for example, a tab shown again after any
note changed), the live reviewer is reattached rather than reloaded. Closing and
reopening the view in the same Obsidian session reuses its prepared runtime; vault
changes made in between are replayed through the usual incremental invalidation.
Restarting Obsidian discards that runtime.

While reviewing, the reviewer sizes itself to the visible part of the note's scroll
container and stops that container from scrolling, so the toolbar and answer
buttons stay fixed and only the card content scrolls.

Questions and answers render when opened. Content checks run in cancellable
batches, with results retained until the view closes or dependencies change.
Unchecked cards still count toward scheduling totals. Analytics scans the review
index on demand, once per period and study day; answers and undos in the open view
update that result in place, and only a rebuilt index or a restored session rescans.
The card manager renders before the scan and fills in statistics when it finishes.
Card-settings events update the cached snapshot, runtime cards, and scheduling index
in place, like answers. A profile change, or a tag change that moves a card between
study decks or profiles, falls back to a full rebuild.
Scheduled review attempts determine recall; learning attempts contribute time and
failures. Manual/rescheduling records and state snapshots are excluded.

Maintenance caches file hashes and generated identities/bindings in IndexedDB,
without source text. Unchanged runs reuse scan results; changed files are hashed
before reparsing. Rebuild local index clears these caches. Cancellation before
publication leaves the catalog unchanged, though source IDs already inserted
remain. Once publication starts, the recovery journal finishes it on reopening.
Run maintenance on one syncing device at a time.

A file or rule sync regenerates that scope's cards and retires variants it no longer
generates, preserving schedules and history. Restoring the source/template and
syncing restores retired cards. Missing identities trigger a lookup across
configured sources; moves between sources require Sync all. A card retired in a
type-mapping dialog is not restored by the same sync. Source-rule
changes prompt a batch template mapping. Mapped cards retain their IDs and history;
unmapped templates can be retired, and new templates create new cards.

Templates support fields, nested conditional/inverted sections, `FrontSide`,
`cloze:` and `text:` filters, and vault media. Unsupported fields/filters disable
rating with a visible error. JavaScript is disabled unless `config/cards.json`
sets `allow_javascript: true`. Inline scripts then run with reviewer privileges,
scoped DOM lookups, and no sandbox; external and module scripts are unsupported.
Content checks do not execute scripts.

Use **Tools → Performance details** to inspect reads, rendering, cache reuse, and
queue/index work. The desktop benchmark in `tools/tests/benchmark-reviewer.cjs`
measures a synthetic 30,000-card scheduling workload, not vault I/O.

## Validation

Python tests cover native Anki fixtures, identity preservation, timing, imports,
and recovery. Browser tests use mocked Obsidian and IndexedDB for rendering,
maintenance, scheduling, analytics, and incremental indexing. These do not replace
checks on a real collection, Android device, or synced store. Commands are in
[tools/README.md](tools/README.md) and [migration/README.md](migration/README.md).

