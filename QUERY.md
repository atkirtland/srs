# Card queries

The card browser and the deck editor select cards with one search box. In the card
browser, press Enter or **Search** to run a query; Tab accepts a suggestion. A query is a
list of terms:

```
group:markdown-blocks (tag:oa/math OR tag:oa/cs) -tag:proof
```

- Terms separated by spaces must all match (AND). Writing `AND` is optional.
- `OR` between terms matches either one. AND binds tighter than OR:
  `a b OR c` means `(a b) OR c`.
- `-` before a term or a parenthesized group excludes it: `-tag:proof`, `-(group:a OR group:b)`.
- Parentheses group terms.
- Quote values that contain spaces or parentheses: `path:"wiki/My notes"`. Inside
  quotes, `\"` and `\\` escape.
- `*` matches every card.
- Field names ignore case. Values match exactly, except where the table says otherwise.

## Deck-legal terms

These terms read a card's catalog metadata and its source note's tags and
properties, plus `due:`, which reads the card's due day as of the start of today (see
below). They are the only terms a study deck can use, and the card browser
evaluates them exactly as a deck would. So **Save as deck** keeps the cards you see.

| Term | Selects | Stored in `decks.json` as |
|---|---|---|
| `path:wiki/bio` | Cards from this source file, or from any file under this folder | `paths` |
| `group:chinese-vocab` (or `rule:`) | Cards from this source rule | `groups` |
| `template:recognition` | Cards made by this template key | `templates` |
| `tag:oa/math` | Cards with this tag or a child tag (`oa/math/…`; `::` and `/` nest the same way). Case-sensitive | `tag_prefixes` |
| `tag:=proof` | Cards with exactly this tag. Case-sensitive | `tags` |
| `prop:year=2020` | The source property equals this value. Unquoted numbers, `true`, `false` and `null` are those JSON values; quote to compare text (`prop:year="2020"`) | `properties` |
| `prop:url` | The source property is present; `-prop:url` means absent | `properties` with `{"exists": true}` |
| `id:<card id>` | This card | `card_ids` |
| `due:0`, `due:>=-3`, `due:<=-1` | Due day as of the start of today, relative to today (`=`, `<`, `<=`, `>`, `>=`; negative is past). New cards never match | `due`, as `{"op": ">=", "days": -3}` |
| `*` | Every card | `{}` |

### Due-day decks

`due:` reads each card's due day **as it was at the start of the study day**, not its
current one. Answering a card never moves it into or out of a deck: a card you press
Again on stays in a `due:-3` deck and comes back there when its learning step is due,
and a card you answer Good stays in the deck but isn't due again today. At the next
day rollover the deck picks its cards afresh. Editing the deck's filter during the day
recomputes it from the same start-of-day due days, so you can widen
`due:>=-2 due:<=0` to `due:>=-5 due:<=0` and keep today's learning cards.

Combine two terms for a range: `due:>=-3 due:<=0` is today and the three days before.
Calendar dates (`due:2027-01-31`) are browser-only, since a deck on a date would empty
for good once it passed. In the card browser, `due:` also uses the start-of-day due day,
so **Save as deck** keeps the cards you see; `is:due` and `is:overdue` use the current one.

Tags come from the source note and from the card's own settings. Properties are the
source note's frontmatter (or CSV row, or block metadata).

## Browser-only terms

These terms read card text or review state. Decks can't use them:

- **Card text.** The catalog stores where text lives, not the text. Matching a deck on
  it would mean rendering every note whenever membership is computed, and editing a
  note's wording would silently move cards between decks.
- **Review state.** A deck's membership would change as you study it: an Again
  answer could move a card between decks mid-session and change which daily limits it
  counts against. `due:` with days from today is the exception, because decks read the
  due day as of the start of the study day, which today's answers can't change.
- **`deck:`.** It depends on another deck's filter, and a child deck's filter is not
  limited to its parent, so it can't be saved as one.

| Term | Selects | Why decks can't use it |
|---|---|---|
| `word`, `"two words"` | Card text, note fields, paths, tags, deck name or IDs contain this, ignoring case | Card text |
| `front:word`, `back:word` | The question or the answer contains this, ignoring case | Card text |
| `deck:<name>` | Cards in this study deck, including its children. Name or ID | Depends on another deck |
| `is:due` | Due today or earlier | Review state |
| `is:overdue` | Due before today | Review state |
| `is:new` | Never studied | Review state |
| `is:suspended` | Suspended | Review state |
| `is:error` | Has a content error | Changes with content checks |
| `due:>=2027-01-31` | Due on or after a date as of the start of today (same operators as `due:0`) | A deck on a date empties for good once it passes |
| `lapses:>=4` | Lifetime lapses | Review state |
| `again:>=3` | Again answers in the analytics period | Review history |
| `attempts:>5` | Attempts in the analytics period | Review history |
| `time:>2` | Minutes spent in the analytics period | Review history |
| `is:reviewed` | Reviewed in the analytics period | Review history |
| `is:attention` | Flagged by review analytics | Review history |
| `attention:leech` | Flagged for this reason: `forgotten`, `leech`, `stuck`, `underRecall`, `slow`, `oftenHard` | Review history |
| `source:<name>` | Reviewed in the period, from this source (analytics chart) | Review history |
| `week:0` | Reviewed in this week of the period, 0 being the past 7 days (analytics chart) | Review history |

Plain words always search each note's own fields: CSV columns and Markdown frontmatter,
without HTML tags or cloze markup. Rendered card text, including Markdown note bodies
and `[!srs]` blocks, is searched only for cards rendered this session (reviewed,
previewed, or covered by **Search card content**). `front:` and `back:` always need
rendered text. The Cards screen says how many cards are searched by properties only.

`again:`, `attempts:`, `time:`, `source:` and `week:` match only cards reviewed in the
analytics period. So `again:<3` doesn't select cards you haven't reviewed.

## In the deck editor

The **Cards** box shows the deck's stored filter as a query and counts the cards it
selects. Leaving the query unchanged keeps the stored JSON exactly as written. A blank
query selects no cards of its own, so the deck shows only its children's cards; it is
stored as `{"groups": []}`. Property values that are lists or objects can't be written
as queries. The editor opens these in **Use advanced JSON filter** mode. You can
also switch to this mode to edit any filter directly. The preview validates the
filter and counts matching cards before you save.
