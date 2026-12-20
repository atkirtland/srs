# TODO

## misc

- [ ] html meta-templating for multiple card templates

## Exact Anki intervals

The reviewer uses deterministic intervals. Matching Anki's final intervals is
still deferred.

- [ ] Match the target Anki version's fuzz, rounding, interval ordering, and RNG.
- [ ] Implement load balancing, including siblings, Easy Days, and deck workloads.
- [ ] Share interval selection between previews and submitted answers.
- [ ] Verify exact intervals across presets, all review states, answer sequences,
  and day rollover. Preserve card IDs, history, and desktop/Android operation.

## Which decks a daily limit counts against

Undecided. Decks are meant to be close to saved card-browser queries, with daily
study limits as the one addition (and those persist for the day rather than
lasting one session). Either way, only the deck being studied and its parents
can hold a card back; a limited deck outside that line, even one that overlaps,
never does. The open question is which decks an answer counts against.

- **Option B (current):** an answer counts against every limited deck that
  holds the card, whichever deck was studied. Studying deck B can use up
  overlapping deck A's allowance without A ever being opened. No new data is
  needed.
- **Option A (fits the saved-query model):** an answer counts against the deck
  it was given in. Each deck keeps its own count.
  - New answers record the study deck (e.g. `study_deck_id`). Today, answers
    record only the card's old Anki deck, which has since been removed.
  - On-demand sessions from the card browser record no deck and count against
    nothing.
  - Answers saved before the change fall back to B for the rest of that day.

If A, decide how parents and children relate, since a parent's query includes
its children's cards:

1. **Strict views:** studying a deck uses only that deck's limit, and answers
   count against only that deck. Fully independent, but a parent's limit never
   caps work done in a subdeck studied directly.
2. **Nested views (leaning this way):** studying a deck also applies its
   parents' limits, and answers count against the studied deck and its parents.
   A subdeck's limit still holds back its cards when the parent is studied. A
   parent acts as an overall cap, like an Anki parent deck.

- [ ] Choose A or B, and for A, strict or nested views; then implement and update
  the deck editor help and ARCHITECTURE.md.

## Incremental reading

Deferred; no implementation yet.

- [ ] Decide source enrollment, stable IDs, reading-state schema, and scheduling.
- [ ] Save reading position and create extracts with their own vault text and
  parent references; choose inline blocks, separate notes, or both.
- [ ] Generate ordinary cards from extracts using existing templates and history.
- [ ] Keep reading queues/activity separate from card reviews and FSRS training.
  Finishing an article must leave its cards active.

Start with Markdown, saved position, extracts, and a simple “read again” schedule.
Defer PDFs, web capture, and more complex priority scheduling.
