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

Edit `config/sources.json` for source paths and fields, `config/cards.json` for
templates, and `config/decks.json` for deck filters. **Sources** shows the current
rules; **New deck** and **Edit** change deck membership.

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
