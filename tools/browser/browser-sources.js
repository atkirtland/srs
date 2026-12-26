// Reading cards out of vault notes: note identities, tags, the fields a template sees,
// and the summaries the view shows for content checks and maintenance runs.
// The view (view/10-state.js … 15-card-display.js) does the vault I/O around these.
import { studyDay } from "./browser-core.js";


const FRONTMATTER=/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
// A Markdown note's text without its YAML frontmatter.
export function noteBody(text){return text.replace(FRONTMATTER,"");}

// The note identity a source's properties claim, in the catalog's `note_uid` form:
// Anki ids without leading zeros, local ids lowercased (as maintenanceIdentity writes them).
export function sourceNoteUid(metadata){
  const anki=String(metadata?.anki_note_id||"").trim();
  if(anki)return `anki:${/^[0-9]+$/.test(anki)?BigInt(anki):anki}`;
  return `local:${String(metadata?.srs_note_id||metadata?.srs_uid||"").trim().toLowerCase()}`;
}

// A source's `tags` property as a list: a YAML list, or a string of tags separated by
// spaces and/or commas (`a b`, `a, b` and `a,b` are all two tags, as in Obsidian).
export function sourceTagList(tags){return (Array.isArray(tags)?tags:String(tags||"").split(/[\s,]+/)).map(String).filter(Boolean);}

// A Markdown block card's properties: its note's, plus the block's own sides and tags.
export function blockMetadata(metadata,block){
  return {...metadata,$front:block.front,$back:block.back,tags:[...new Set([...sourceTagList(metadata.tags),...block.tags])]};
}

// Anki's special template fields, added to the note's own fields. Cards have no single
// deck (study decks are filters and may overlap), so Deck and Subdeck are blank.
export function templateFields(card,fields,metadata,manifest){
  return {...fields,Deck:"",Subdeck:"",Card:card.template.key,Type:card.anki_notetype,
    Tags:Array.isArray(metadata.tags)?metadata.tags.join(" "):String(metadata.tags||"")};
}

// Deck filters that read note properties or tags. A card needs its source's metadata
// read before deck and profile membership can be decided only if one of these applies.
export function metadataFilters(configuration){
  return [...Object.values(configuration.decks).map(d=>d.filter),...configuration.profile_rules.map(r=>r.filter)]
    .filter(filter=>/"(?:tags|tag_prefixes|properties)"/.test(JSON.stringify(filter)));
}

// Content check results stay valid until a source file, the catalog or the configuration changes.
// `files` are the vault's files outside the SRS folder, as [path,mtime,size].
export function contentScanSignature(files,manifest,configKey){
  const versions=[...files].sort((a,b)=>a[0].localeCompare(b[0]));
  return JSON.stringify([manifest.import_id,manifest.revision,configKey,versions]);
}

// Whether an indexed event is an answer made today, which the review screen counts
// toward today's limits. Settings, baselines and imported history are not.
export function isTodaysAnswer(event,timing,now){
  return !["historical_review","scheduling_baseline","card_settings","anki_state"].includes(event.kind)&&studyDay(event.review_time_ms,timing)===studyDay(now,timing);
}

// Which count label to highlight for the current card's queue.
export function activeCountKind(queue){
  return queue==="new"?"new":queue==="intraday"||queue==="interday"?"learning":queue==="review"?"review":null;
}

// The notice shown after a maintenance run. A sync names its scope: `sourcePath` (one
// path or a list), `rule`, or neither for all sources.
export function maintenanceSummary(result,{sourcePath,rule,mode}={}){
  const scan=result.scan;
  const target=sourcePath?(Array.isArray(sourcePath)&&sourcePath.length!==1?`${sourcePath.length} files`:"file"):rule?`rule ${rule}`:"all sources";
  return (mode==="delete"?`Deleted ${result.deleted_cards} retired cards and ${result.deleted_notes} notes.`
    :`Synced ${target}: ${result.added} added · ${result.updated} updated · ${result.restored||0} restored · ${result.retired||0} retired.`
      +(result.retirement_skipped?.length?` Retirement skipped: source unavailable (${result.retirement_skipped.join(", ")}).`:""))
    +` ${scan.parsed_files} files parsed · ${scan.reused_files} reused · ${scan.hashed_files} hashed.`
    +(result.skipped?.length?` ${result.skipped.length} cards skipped by template filters.`:"");
}

// Sync results' `when`-filter skips by group/template, each with its source paths.
export function skippedByTemplate(skipped=[]){
  const groups=new Map();
  for(const item of skipped){const key=`${item.group}/${item.template_key}`;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item.path);}
  return [...groups].sort(([a],[b])=>a.localeCompare(b)).map(([template,paths])=>({template,paths:[...new Set(paths)].sort()}));
}
