// Review screen logic: the events an answer or a settings change appends, removing an
// answer from its log on Undo, and which vault changes the reviewer must react to.
// The view (view/60-review.js, 75-undo.js, 80-changes.js) does the I/O around these.
import { State } from "./vendor/ts-fsrs-5.2.3.js";
import { cardSuspended } from "./browser-v2.js";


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

// Reset to new (Anki's Forget). The card joins the end of the new queue at `position`
// and loses its memory state; repetition and lapse counts stay, so leech checks still
// see them. `value` is the card's current {state, parent}; the reset keeps that state as
// `previous_state` so an undo restores it exactly, however it was derived. Review history
// is never removed: training starts the card's history afresh after its last reset.
export function resetEvent({card,value,position,now,deviceId,manifest}){
  const before=value.state;
  return {format_version:2,kind:"reset",id:crypto.randomUUID(),device_id:deviceId,card_id:card.id,import_id:manifest.import_id,
    parent:value.parent,review_time_ms:now,previous_state:before,
    state:{state:State.New,queue:0,due:now,anki_due:position,stability:0,difficulty:0,elapsed_days:0,scheduled_days:0,
      reps:before.reps||0,lapses:before.lapses||0,learning_steps:0}};
}

// Undo of a reset that is still the card's latest event: the state before the reset.
export function resetUndoEvent({reset,now,deviceId}){
  return {format_version:2,kind:"reset_undo",id:crypto.randomUUID(),device_id:deviceId,card_id:reset.card_id,import_id:reset.import_id,
    parent:reset.id,undoes:reset.id,review_time_ms:Math.max(now,reset.review_time_ms+1),state:reset.previous_state};
}

// Which cards a reset changes, and the new-queue position each takes. Cards that are
// already new, retired, or whose state is unknown are left alone. New positions follow
// the highest one in use (`states` covers every card), in the order given.
export function planReset(cards,states){
  let next=0;
  for(const value of states.values())if(value?.state?.state===State.New)next=Math.max(next,(value.state.anki_due??0)+1);
  const chosen=[],skipped=new Map(),skip=reason=>skipped.set(reason,(skipped.get(reason)||0)+1);
  for(const card of cards){
    const state=states.get(card.id)?.state;
    if(card.retired)skip("retired");
    else if(!state)skip("without a schedule");
    else if(state.state===State.New)skip("already new");
    else chosen.push({card,position:next++});
  }
  return {chosen,skipped};
}

// Bulk Suspend (`suspend` true) or Unsuspend (false): the cards whose suspension would change.
export function planSuspension(cards,states,suspend){
  const chosen=[],skipped=new Map(),skip=reason=>skipped.set(reason,(skipped.get(reason)||0)+1);
  for(const card of cards){
    if(card.retired)skip("retired");
    else if(cardSuspended(card,states.get(card.id))===suspend)skip(suspend?"already suspended":"not suspended");
    else chosen.push(card);
  }
  return {chosen,skipped};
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
