# Using the reviewer

How to study, browse cards, and keep cards in sync with your notes. See the
[README](README.md) for setup.

- [Reviewing](#reviewing)
- [Cards browser](#cards-browser)
- [Analytics](#analytics)
- [Keys and controllers](#keys-and-controllers)
- [Add and update cards](#add-and-update-cards)
- [Multiple devices](#multiple-devices)

## Reviewing

Select a deck to study. While a card is shown:

- **Bury** skips a card for the session.
- **Suspend** removes it from review until unsuspended in **Cards** (Undo appears
  right after).
- **Undo review** reverses the latest answer when it is still the card's latest
  state and the last event in that device's log.

## Cards browser

**Cards** provides search, previews, suspension, tags, and review history.
Filter by note to see the cards from one vault file. Decks and the Cards screen
use one search language; [QUERY.md](QUERY.md) lists its terms.

### On-demand sessions

**Review these cards** starts an on-demand session with the due cards among the
current results, in the current sort order. Toggles beside the button add new,
not-yet-due, or suspended cards; **Review now** reviews one card whatever its
status.

- Suspended cards stay suspended after an answer.
- Answers reschedule normally; early answers don't use up the daily review limit
  and are left out of recall analytics.

### Bulk actions

The **Bulk action** menu above the results applies **Suspend**, **Unsuspend** or
**Reset to new** to every card the current search matches. Choose one, press
**Apply…**, and press again to confirm; cards already in that state are skipped.
The last bulk action can be undone from the line below the search box, for each card
whose setting or schedule hasn't changed since. For example, `deck:suspended
-is:suspended` with **Suspend** suspends the cards in a deck that aren't yet.

### Reset to new

**Reset to new** (like Anki's Forget) returns cards to the end of the new queue, so
cards you have lost come back at each deck's daily new-card pace. Use it on one card
in the card editor, or on every result of a search from the **Bulk action** menu;
both ask for a second click.

Review history and repetition and lapse counts are kept, and **Undo reset** restores
the earlier schedule exactly as long as the card hasn't been answered since.

## Analytics

**Analytics** shows recall, time spent, and repeated Again answers.

## Keys and controllers

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Show answer | Space or Enter | A |
| Again | 1 | B |
| Hard | 2 | X |
| Good | 3, Space or Enter | A |
| Easy | 4 | Y |

**Tools → Review buttons** sets other keys or controller buttons (including Undo)
for each device.

## Add and update cards

1. Choose **Sources → New source**, or expand a rule and choose **Edit source and
   templates**. Enter a stable source ID such as `personal` and one vault path per
   line. Use individual CSV paths or Markdown files and folders. Check existing
   rules first so two rules do not generate duplicate cards from the same notes.
2. Select **Markdown blocks** for `$front` and `$back`, or map Markdown properties
   or CSV columns to named fields. **Source conditions and duplicate checks** can
   narrow the selection with a [query](QUERY.md) such as `tag:personal`.
3. Set the initial profile and edit each template. Use a stable lowercase key
   such as `basic`, `{{Front}}` on the front and `{{Back}}` on the back. **Generate
   when** accepts a query such as `prop:reverse=true`, or `*` for every note.
4. **Save source and templates**, then **Sync** the source. To retire a template's
   cards, uncheck **Generate for this source**, save and sync. Remove the template
   or source only after it has no active cards.
5. Choose **New deck** or **Edit**. Enter `group:personal` to include cards from
   that source. Check the match count and save. **Delete deck** leaves cards and
   history intact. Move or delete child decks first.

### Scheduling profiles

**Profiles → New profile** copies an existing profile's settings and weights.
Expand a profile to edit retention, steps, maximum interval and short-term scheduling,
or make it the default. Daily limits belong to decks. The reviewer keeps fuzz off.
Deletion requires a non-default profile with no source, assignment or card references.

Under **Profiles → Assignment rules**, add a query and choose the profile for
matching cards. Use **Move up** to set priority. The first match wins unless the
card has an explicit override. Source, template and assignment filters also accept
JSON filter objects. Only deck filters can use due dates.

### Sync and maintenance

- **Sources → Sync all / Sync** (per source rule or file, also in the card menu):
  match cards to your notes and templates. Sync adds new cards, retires cards
  that are no longer generated, and restores retired cards that are generated
  again, keeping schedules and history. It asks before retiring, then a popup
  lists what changed.
- **Sources → Delete retired…** (all, or per source rule): permanently delete
  retired cards after a preview. Cards whose notes were deleted from the vault are
  selected by default; notes still in the vault and cards with review history are
  opt-in. Review logs are not changed.
- **Tools → Check content:** find missing fields, sources, and template errors.
- **Reload reviewer:** reload existing data without discovering new cards.

### Enrolling notes

To enroll a Markdown note, add a blank `srs_note_id:` frontmatter field.
CSV rows and `[!srs]` / `[!anki]` blocks enroll automatically under matching source
rules. Sync fills missing IDs.

Keep IDs, source-rule keys, and template keys stable when editing. When moving a
note between source rules, sync all and map its old templates to destination
templates in the dialog to preserve card history.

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

## Multiple devices

Run maintenance on one syncing device at a time. Choose a distinct **Device**
value on each device, sync the vault, `config/`, and all of `data/`, and let syncing
finish before switching devices. **Tools → Rebuild local index** rebuilds caches.

## Backups

Wait for sync to finish and keep the reviewer open while saving. ZIPs go in
`<SRS root>/.backups/`. Enable **Show hidden files** in your file manager.
Hidden folders may be skipped by sync tools. Keep a separate copy outside the vault.

Open **Tools → Backup manager** to create a backup.

- **Backup** creates a full ZIP the first time. Later runs check the
  newest full ZIP and the contents of the imported Anki review logs. If either
  check fails, the reviewer starts a new full backup. With no imported logs,
  every backup is full.
- **Full backup** always creates a standalone ZIP of saved `data/` and
  `config/`, including any local configuration. External notes, CSV sources,
  media, unsaved edits and device preferences are separate.

The full filename contains its UTC timestamp and two checksum prefixes.
Each increment uses the same stem plus `-inc-<UTC timestamp>-<unique ID>.zip`.
Its `complete.json` records the exact base filename and SHA-256 checksum.
Keep that full ZIP for as long as you need any matching increments. Each
increment is independent of earlier increments. Older standalone ZIPs remain
restorable. Ignore unfinished `.partial` files.

### Backup manager

**Tools → Backup manager** opens a separate screen. Each row shows the backup
type, local creation time, filename and size, with **Verify**, **Restore** and
**Delete** on the right. **Close** returns to the previous screen. Keep the original filenames. **Refresh list**
rescans the folder and clears previous results. **Delete** asks for confirmation
and is disabled for full ZIPs that still have dependent increments.

Saving records SHA-256 checksums and checks that the ZIP was written correctly.
Saving and listing do not decompress anything. Choose **Verify** on a row to
decompress and check the files, ZIP headers, inventory, checksums, configuration,
catalog and review records. An increment also needs its exact full ZIP. The
reviewer checks that ZIP's hash and extracts only the imported history from it.
Verification compares against the saved snapshot, so later reviews do not cause
a mismatch. Older archives without individual SHA-256 checksums get a limited
check using ZIP CRCs, file sizes and any available archive or history hashes.

### Restore from the manager

1. Pause sync, close other reviewers and finish any edits. Leave enough space for
   an uncompressed copy of the snapshot and a new full ZIP. Keep Obsidian open.
2. Choose **Restore** on the desired row. This repeats verification, writes the
   files into a temporary folder and checks the written bytes. Review the time,
   base, file count, card count and size. **Cancel** leaves live files untouched.
3. **Restore backup** saves a full safety ZIP of the current store, clears local
   indexes and replaces both `config/` and `data/`. Later reviews and edits
   are in the safety ZIP. External notes, CSV files and media stay unchanged.
4. Restart Obsidian and open the reviewer to rebuild indexes. Check the restored
   decks and reviews before resuming sync. To undo, restore the safety ZIP.

If the folder swap fails, the reviewer attempts rollback. If interrupted during
the swap, keep sync paused and reopen the reviewer to retry rollback. Preserve
`.backups/.srs-restore` if recovery reports a conflict. If the current files are
too damaged to create a safety backup, use the manual procedure below.

### Manual restore

1. Extract the selected ZIP into an empty folder outside the vault.
2. For an increment, extract **only** the matching full ZIP's
   `data/reviews/anki-*.jsonl` files into the extracted `data/reviews/` folder.
   Create that folder if needed. All other files come from the increment.
   Overlaying the whole base could bring back deleted files.
3. Close the reviewer on all devices and pause sync. Move the current `data/`
   and `config/` aside and copy both restored folders into the SRS root.
4. Reopen the reviewer and choose **Tools → Rebuild local index**. Confirm the
   restored decks and history before resuming sync.
