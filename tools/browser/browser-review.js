// Review screen logic: the events an answer or a settings change appends, removing an
// answer from its log on Undo, and which vault changes the reviewer must react to.
// The view (view/60-review.js, 75-undo.js, 80-changes.js) does the I/O around these.
import { State } from "./vendor/ts-fsrs-5.2.3.js";


export const RATING_LABELS=["Again","Hard","Good","Easy"];

// Name shown above a card under review.
export function reviewCardName(card){
  return card.template?.name||`${card.group||"Card"} · ${card.template_key||"?"}${card.cloze?` ${card.cloze}`:""}`;
}

// Scheduling state before any local review: the imported baseline, or one derived from Anki's queue.
export function catalogProjection(card){
  return card.baseline||{state:card.queue===0?State.New:card.card_type===3?State.Relearning:card.queue===2?State.Review:State.Learning,due:card.due_ms,queue:card.queue,anki_due:card.anki_due};
}

// What the review screen says once no card is left. `waiting` counts learning cards
// that come back to an on-demand session later.
export function emptyQueueMessage(onDemand,waiting){
  if(!onDemand)return "No cards ready for review in this session.";
  if(waiting)return `${waiting} learning ${waiting===1?"card returns":"cards return"} to this session when due.`;
  return "On-demand session complete.";
}

// Settings merge last-writer-wins by time_ms, so a change is stamped after every value it
// replaces; a slower clock here (or a second change in the same millisecond) must not lose.
// `fields` is the card's current settings row from the review index.
export function cardSettingsEvent(card,changes,{fields,deviceId,now}){
  const newest=Math.max(0,...Object.values(fields||{}).map(field=>field.time_ms));
  return {format_version:2,kind:"card_settings",id:crypto.randomUUID(),device_id:deviceId,card_id:card.id,time_ms:Math.max(now,newest+1),changes};
}

// The event an answer appends. `value` is the card's state before the answer, `next` the
// scheduler's state after it, and `early` marks an on-demand answer before the card was due.
export function answerEvent({card,value,next,rating,now,started,early,schedulerConfigId,deviceId,manifest,profileId}){
  return {format_version:2,kind:"answer",id:crypto.randomUUID(),device_id:deviceId,card_id:card.id,
    ...(profileId!==undefined?{profile_id:profileId}:{}),import_id:manifest.import_id,parent:value.parent,
    review_time_ms:now,duration_ms:Math.max(0,now-started),rating,was_new:value.state.state===State.New,
    was_review:value.state.state===State.Review,...(early?{early:true}:{}),scheduler_config_id:schedulerConfigId,state:next};
}

// Undo: the log text without its last line, which must be the answer being undone.
// Anything else (a partial write, a later event) leaves the log alone.
export function withoutLastLogEvent(text,eventId){
  if(!text?.endsWith("\n"))throw Error("Review log changed; undo is unavailable.");
  const end=text.length-1,start=text.lastIndexOf("\n",end-1)+1;
  if(JSON.parse(text.slice(start,end)).id!==eventId)throw Error("Another event was saved after this review; undo is unavailable.");
  return text.slice(0,start);
}

// What a changed vault path touches: review logs, the imported catalog, or configuration.
export function changedPathEffects(path,root,dataRoot){
  if(path.startsWith(`${dataRoot}/reviews/`))return {reviews:true,catalog:false,config:false};
  return {reviews:false,
    catalog:path===`${dataRoot}/manifest.json`||path===`${dataRoot}/catalog.pending.json`||path.startsWith(`${dataRoot}/cards/`)||path.startsWith(`${dataRoot}/notes/`),
    config:path.startsWith(`${root}/config/`)||path===`${dataRoot}/weights.json`};
}

// Whether a card's content is read from `path`: its source note, a candidate note or
// folder, or the folders its preparation step reads.
export function cardDependsOnPath(card,path){
  const source=card.source;
  return source?.prepare==="prepare_president_notes"&&path.startsWith("wiki/people/us-presidents/")||source?.path===path||source?.candidates?.some(p=>path===p||path.startsWith(p+"/"))||source?.prepare==="prepare_taxonomy_notes"&&path.startsWith("wiki/life/");
}
