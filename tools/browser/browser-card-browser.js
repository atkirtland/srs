// Card browser logic: how cards sort, how rows describe them, and which of them
// a "Review these cards" session takes. The view (view/40-card-browser.js) draws the
// screen and passes card state in, so this file can be tested without a DOM.
// `value` is a card's entry in the review state map (states.get(card.id)).

// A card's tags: its source's (see sourceTagList) plus any set on the card.
import { State } from "./vendor/ts-fsrs-5.2.3.js";
import { canonical } from "./browser-core.js";
import { cardSuspended, dayNumber, queueKind } from "./browser-v2.js";
import { RATING_LABELS, catalogProjection } from "./browser-review.js";

export function browserCardTags(sourceTags,card){return [...new Set([...sourceTags,...(card.card_settings?.tags||[])].map(tag=>String(tag).replace(/^#/,"")))];}

// The text a query searches: front:, back:, and free words (text, which covers more).
// `noteText` is the note's own field values as search text (see noteSearchText), so free
// words find a card before its template has been rendered.
export function browserSearchFields(card,tags,noteText=""){
  const paths=[card.source?.path,...(card.source?.candidates||[])].filter(Boolean).join(" ");
  return {front:card.frontText,back:card.backText,path:paths,id:[card.id,card.note_uid].join(" "),tags,
    text:[card.id,card.note_uid,card.group,card.template_key,paths,card.frontText,card.backText,card.content_error,noteText,...tags].join(" ")};
}

// A field value as plain text to search: tags dropped, entities decoded, cloze markup
// ({{c1::answer::hint}}) reduced to its answer and hint.
export function searchableText(value){
  const text=Array.isArray(value)?value.join(" "):value&&typeof value==="object"?Object.values(value).join(" "):String(value??"");
  return text.replace(/\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g,"$1 $2").replace(/<[^>]*>/g," ")
    .replace(/&nbsp;/g," ").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,"&")
    .replace(/\s+/g," ").trim();
}
// A note's field values (CSV columns or frontmatter properties) as one search string.
// Identity columns are left out; tags are searched separately.
export function noteSearchText(values){
  return Object.entries(values||{}).filter(([key])=>!["anki_note_id","srs_note_id","srs_uid","tags"].includes(key))
    .map(([,value])=>searchableText(value)).filter(Boolean).join(" ");
}

// Study days and dates. Day 0 is timing.day_zero.
export function studyDayOfDate(date,timing){return date?Math.round((Date.parse(date)-Date.parse(timing.day_zero))/86400000):null;}
export function dateOfStudyDay(day,timing){return new Date(Date.parse(timing.day_zero)+day*86400000).toISOString().slice(0,10);}

// Study day the card is next due, or null for new cards. Day-based reviews keep
// Anki's day number; learning and FSRS-scheduled cards carry a timestamp.
export function cardDueDay(card,value,timing){
  const state=value?.state,q=state?.queue??card.queue;
  if(q===0)return null;
  const day=state?.anki_due??card.anki_due;
  if(day!==undefined&&q!==1&&q!==4)return day;
  const time=state?.due??card.due_ms;
  return Number.isFinite(time)?dayNumber(time,timing):null;
}

// A card's due day as of the start of study day `today`, from ReviewIndex.morningLatest.
// When the state before today's first answer isn't indexed, the answer's flags tell
// whether the card was new (no due day), not yet due (treated as no due day), or due by
// this morning (counted as due today; how overdue it was is unknown).
export function morningDueDay(card,morning,today,timing){
  const entry=morning.get(card.id);
  if(entry?.unknown)return entry.unknown.was_new||entry.unknown.early?null:today;
  return cardDueDay(card,{state:entry?entry.state:catalogProjection(card)},timing);
}

// Sort order. Statistic sorts put the largest first; ties fall back to card ID.
export function compareBrowserCards(sort,a,b,{label,dueDay,lapses,stats}){
  if(sort==="name")return label(a).localeCompare(label(b));
  if(sort==="due")return (dueDay(a)??Infinity)-(dueDay(b)??Infinity)||a.id.localeCompare(b.id);
  const value=card=>(sort==="lapses"?lapses(card):stats(card)?.[sort])||0;
  return value(b)-value(a)||a.id.localeCompare(b.id);
}

// Row colour: new, learning, review (due) or waiting (a review card not yet due).
// Suspension is drawn separately, so a suspended card keeps its status colour and counts
// as due once its due day has come.
export function browserRowStatus(card,value,manifest,now){
  const fsrs=value?.state?.state??(card.queue===0?State.New:card.card_type===3?State.Relearning:card.card_type===2?State.Review:State.Learning);
  const suspended=cardSuspended(card,value),day=cardDueDay(card,value,manifest.timing);
  const due=suspended?day!==null&&day<=dayNumber(now,manifest.timing):queueKind(card,value,manifest,now);
  return {kind:fsrs===State.New?"new":fsrs!==State.Review?"learning":due?"review":"waiting",suspended,day};
}

// Whether a card is on an intraday learning step (its due is a timestamp, not a day).
export function intradayLearning(card,value){
  const q=value?.state?.queue??card.queue;
  return q===1||q===4;
}

// Cards a "Review these cards" session takes. Due cards and cards on an intraday
// learning step always join (a step beyond the learn-ahead limit waits in the session);
// new, not-yet-due and suspended cards join only when `include` turns them on.
// `unavailable(card)` names why a card can never be answered (retired, content errors…), or returns null.
export function planBrowserSession(cards,{include,unavailable,valueOf,manifest,now}){
  const today=dayNumber(now,manifest.timing),ids=[],suspendedIds=[],skipped=new Map();
  const skip=reason=>skipped.set(reason,(skipped.get(reason)||0)+1);
  for(const card of cards){
    const reason=unavailable(card);
    if(reason){skip(reason);continue;}
    const value=valueOf(card),suspended=cardSuspended(card,value),day=cardDueDay(card,value,manifest.timing);
    if(suspended&&!include.suspended){skip("suspended");continue;}
    if(day===null){if(!include.new){skip("new");continue;}}
    else if(!(suspended?day<=today:queueKind(card,value,manifest,now)||intradayLearning(card,value))&&!include.notDue){skip("not yet due");continue;}
    ids.push(card.id);if(suspended)suspendedIds.push(card.id);
  }
  return {ids,suspended:suspendedIds,skipped};
}

// Order of an on-demand session, like Anki's filtered decks: learning cards whose step
// is due (soonest first), then unanswered cards in list order, then learning cards
// within the learn-ahead limit. Learning cards go by their step time whether or not
// this session answered them, so a session started after an earlier one (say, a wider
// query) shows them when they would have come back had it held them from the start.
// Answered cards that left learning are done. `eligible` lists the cards still allowed
// (not buried, suspended or retired), in session order; `waiting` counts learning cards
// beyond the learn-ahead limit.
export function onDemandOrder(eligible,{done,valueOf,manifest,now}){
  const due=[],ahead=[],remaining=[],dueOf=new Map();let waiting=0;
  for(const card of eligible){
    const value=valueOf(card);
    if(intradayLearning(card,value)){
      const at=value?.state?.due??card.due_ms;dueOf.set(card.id,at);
      if(queueKind(card,value,manifest,now)!=="intraday")waiting++;
      else (at<=now?due:ahead).push(card);
    }else if(!done.has(card.id))remaining.push(card);
  }
  const byDue=(a,b)=>dueOf.get(a.id)-dueOf.get(b.id);
  return {waiting,cards:[...due.sort(byDue),...remaining,...ahead.sort(byDue)]};
}

// The settings a card editor save changes, given what the form shows. Tags are typed
// comma-separated; `profile` is the profile picker's value ("" for automatic), or
// undefined without a study configuration.
export function cardSettingsChanges(card,{suspended,originalSuspended,tagsText,profile}){
  const changes={},tags=[...new Set(tagsText.split(",").map(t=>t.trim()).filter(Boolean))];
  if(profile!==undefined&&profile!==(card.card_settings?.profile||""))changes.profile=profile||null;
  if(suspended!==originalSuspended)changes.suspended=suspended;
  if(canonical(tags)!==canonical(card.card_settings?.tags||[]))changes.tags=tags;
  return changes;
}

// The editor's statistics line: activity in the analytics period (once loaded), lifetime
// lapses, and memory state when the scheduler tracks one.
export function cardStatsText(stats,state,hasReport){
  const lapses=`${state?.lapses||0} lifetime lapses`;
  const memory=Number.isFinite(state?.stability)?` · stability ${state.stability.toFixed(1)} days · difficulty ${state.difficulty.toFixed(1)}`:"";
  return (hasReport?`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${stats?.hard||0} Hard · ${((stats?.duration||0)/60000).toFixed(1)} min in period · ${lapses}`:lapses)+memory;
}

// One line of a card's review history.
export function reviewHistoryLine(event){
  if(event.kind==="reset"||event.kind==="reset_undo")
    return `${new Date(event.review_time_ms).toLocaleString()} · ${event.kind==="reset"?"Reset to new":"Reset undone"} · Local`;
  return `${new Date(event.review_time_ms).toLocaleString()} · ${RATING_LABELS[event.rating-1]} · ${((event.duration_ms||0)/1000).toFixed(1)}s · ${event.kind==="historical_review"?"Anki":"Local"}`;
}

// The status line under a browser row; `day` is the due study day, null for a new card.
export function browserRowText(card,{suspended,day},manifest){
  const tags=card.card_settings?.tags?.length?" · "+card.card_settings.tags.join(", "):"";
  return `${suspended?"Suspended":"Active"} · ${day===null?"New":`Due ${dateOfStudyDay(day,manifest.timing)}`} · ${card.group?card.group+"/":""}${card.template_key||""}${card.cloze?` ${card.cloze}`:""}${tags}`;
}

// One line of plain text for a rendered question or answer, like Anki's browser columns.
// Scripts and styles are dropped, images become [image], simple Markdown (emphasis,
// links) is reduced to its text, and an answer drops the
// question it repeats (Anki's {{FrontSide}}<hr id=answer>).
export function cardSnippet(html,question="",max=160){
  const text=cardAnswerPart(html,question).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi," ").replace(/<img\b[^>]*>/gi," [image] ").replace(/<(br|\/p|\/div|\/li|hr)\b[^>]*>/gi," ")
    .replace(/<[^>]*>/g,"").replace(/&nbsp;/g," ").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,"&")
    .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g,"$2").replace(/!?\[\[([^\]]+)\]\]/g,"$1").replace(/\[([^\]]+)\]\([^)\s]+\)/g,"$1")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g,"$2").replace(/(^|[\s(])[*_](?=\S)([^*_\n]*?\S)[*_](?=[\s.,;:!?)]|$)/g,"$1$2")
    .replace(/\s+/g," ").trim();
  return text.length>max?text.slice(0,max-1)+"…":text;
}

// Whether a rendered answer adds nothing after the question: no text and no media.
// Such a card can't be checked, so it is a content error (fill in the note, or skip
// the template for notes like it with a `when` filter).
export function answerIsEmpty(html,question=""){
  const answer=cardAnswerPart(html,question).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,"");
  return !/<(img|audio|video|svg|iframe)\b|!\[\[|\[sound:/i.test(answer)&&!answer.replace(/<[^>]*>/g,"").replace(/&nbsp;/g," ").trim();
}

// A card's one-line name in the card manager (list rows, preview heading, sort by text):
// its answer, since the question is drawn right beside it and an image question flattens
// to "[image]". Block cards whose answer is in the note use their question instead.
export function cardTitle(card){
  const inNote=card.source?.kind==="block"&&!String(card.fields?.Back||"").trim();
  return (card.backText&&!inNote&&cardSnippet(card.backText,card.frontText,140))||(card.frontText&&cardSnippet(card.frontText,"",140))||card.note_uid||card.id;
}

// The part of an answer after the question it repeats ({{FrontSide}}<hr id=answer>).
export function cardAnswerPart(html,question=""){
  const text=String(html||"");
  const divider=text.search(/<hr[^>]*id=["']?answer/i);
  if(divider>=0)return text.slice(text.indexOf(">",divider)+1);
  return question&&text.startsWith(question)?text.slice(question.length):text;
}
