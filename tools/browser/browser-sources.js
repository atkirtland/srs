// Reading cards out of vault notes: note identities, tags, the fields a template sees,
// and the summaries the view shows for content checks and maintenance runs.
// The view (view/10-state.js … 15-card-display.js) does the vault I/O around these.

const FRONTMATTER=/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
// A Markdown note's text without its YAML frontmatter.
function noteBody(text){return text.replace(FRONTMATTER,"");}

// The note identity a source's properties claim, in the catalog's `note_uid` form.
function sourceNoteUid(metadata){return metadata?.anki_note_id?`anki:${metadata.anki_note_id}`:`local:${metadata?.srs_note_id||metadata?.srs_uid}`;}

// A source's `tags` property as a list: a YAML list, or a space-separated string.
function sourceTagList(tags){return Array.isArray(tags)?tags:String(tags||"").split(/\s+/).filter(Boolean);}

// A Markdown block card's properties: its note's, plus the block's own sides and tags.
function blockMetadata(metadata,block){
  return {...metadata,$front:block.front,$back:block.back,tags:[...new Set([...sourceTagList(metadata.tags),...block.tags])]};
}

// Anki's special template fields, added to the note's own fields.
function templateFields(card,fields,metadata,manifest){
  const deck=manifest.scheduling?.decks[card.deck_id]?.name;
  return {...fields,Deck:deck||"",Subdeck:deck?.split("::").at(-1)||"",Card:card.template.key,Type:card.anki_notetype,
    Tags:Array.isArray(metadata.tags)?metadata.tags.join(" "):String(metadata.tags||"")};
}

// Deck filters that read note properties or tags. A card needs its source's metadata
// read before deck and profile membership can be decided only if one of these applies.
function metadataFilters(studyConfig){
  return [...Object.values(studyConfig?.decks||{}).map(d=>d.filter),...(studyConfig?.profile_rules||[]).map(r=>r.filter)]
    .filter(filter=>/"(?:tags|tag_prefixes|properties)"/.test(JSON.stringify(filter)));
}

// Without a study configuration, decks are Anki's: a deck contains its `::` subdecks.
function legacyDeckContains(decks,cardDeckId,deckId){
  const name=decks[cardDeckId]?.name,parent=decks[deckId]?.name;
  return name===parent||name?.startsWith(parent+"::");
}

// Content check results stay valid until a source file, the catalog or the configuration changes.
// `files` are the vault's files outside the SRS folder, as [path,mtime,size].
function contentScanSignature(files,manifest,configKey){
  const versions=[...files].sort((a,b)=>a[0].localeCompare(b[0]));
  return JSON.stringify([manifest.import_id,manifest.revision,configKey,versions]);
}

// Whether an indexed event is an answer made today, which the review screen counts
// toward today's limits. Settings, baselines and imported history are not.
function isTodaysAnswer(event,timing,now){
  return !["historical_review","scheduling_baseline","card_settings","anki_state"].includes(event.kind)&&studyDay(event.review_time_ms,timing)===studyDay(now,timing);
}

// Which count label to highlight for the current card's queue.
function activeCountKind(queue){
  return queue==="new"?"new":queue==="intraday"||queue==="interday"?"learning":queue==="review"?"review":null;
}

// The notice shown after a maintenance run.
function maintenanceSummary(result,{sourcePath,prune}){
  const scan=result.scan;
  return (sourcePath?`File synced: ${result.added} added · ${result.updated} updated · ${result.retired} retired.`
    :prune?`Pruned ${result.removable_cards} cards and ${result.removable_notes} notes.`
    :`Refresh complete: ${result.added} added · ${result.updated} updated · ${result.cards} total cards.`)
    +` ${scan.parsed_files} files parsed · ${scan.reused_files} reused · ${scan.hashed_files} hashed.`;
}
