// Card browser logic: which cards match the filters, how they sort, and which of them
// a "Review these cards" session takes. The view (view/40-card-browser.js) draws the
// screen and passes card state in, so this file can be tested without a DOM.
// `value` is a card's entry in the review state map (states.get(card.id)).

function blankBrowserFilters(){
  return {text:"",front:"",back:"",path:"",id:"",status:"all",group:"",template:"",tags:[],tagMode:"all",due:"all",dueFrom:"",dueTo:""};
}

// Tags. A picked tag also matches its children (#a picks #a/b and a::b), ignoring case.
function normalizeTag(tag){return String(tag).replace(/^#/,"").replaceAll("::","/").toLocaleLowerCase();}
function tagMatches(tags,pick){const p=normalizeTag(pick);return tags.some(tag=>{const t=normalizeTag(tag);return t===p||t.startsWith(p+"/");});}
// Frontmatter `tags` may be a list or a space- or comma-separated string.
function frontmatterTagList(tags){return (Array.isArray(tags)?tags:String(tags||"").split(/[\s,]+/)).map(String).filter(Boolean);}
function browserCardTags(sourceTags,card){return [...new Set([...sourceTags,...(card.card_settings?.tags||[])].map(tag=>String(tag).replace(/^#/,"")))];}

// The values each text field searches. `text` (Any field) covers all of them and more.
function browserSearchFields(card,tags,deckName){
  const paths=[card.source?.path,...(card.source?.candidates||[])].filter(Boolean).join(" ");
  return {front:card.frontText,back:card.backText,path:paths,id:[card.id,card.note_uid].join(" "),tags,
    text:[card.id,card.note_uid,card.group,card.anki_notetype,card.template_key,paths,deckName,card.frontText,card.backText,card.content_error,...tags].join(" ")};
}

// Text fields and tags: every word of a text field must appear in its value, case-insensitively.
function browserFilterMatches(fields,filter){
  const words=(value,query)=>{const v=String(value||"").toLocaleLowerCase();return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every(w=>v.includes(w));};
  for(const key of ["text","front","back","path","id"])if(filter[key]?.trim()&&!words(fields[key],filter[key]))return false;
  const picks=filter.tags||[],include=picks.filter(p=>!p.exclude).map(p=>p.tag);
  if(picks.some(p=>p.exclude&&tagMatches(fields.tags,p.tag)))return false;
  if(include.length&&!(filter.tagMode==="any"?include.some(t=>tagMatches(fields.tags,t)):include.every(t=>tagMatches(fields.tags,t))))return false;
  return true;
}

// Template group, template and status pickers.
function browserPickersMatch(card,value,filter){
  if(filter.group&&card.group!==filter.group)return false;
  if(filter.template&&card.template_key!==filter.template)return false;
  if(filter.status==="all")return true;
  if(filter.status==="errors")return Boolean(card.content_error);
  return cardSuspended(card,value)===(filter.status==="suspended");
}

// Study days and dates. Day 0 is timing.day_zero.
function studyDayOfDate(date,timing){return date?Math.round((Date.parse(date)-Date.parse(timing.day_zero))/86400000):null;}
function dateOfStudyDay(day,timing){return new Date(Date.parse(timing.day_zero)+day*86400000).toISOString().slice(0,10);}

// Study day the card is next due, or null for new cards. Day-based reviews keep
// Anki's day number; learning and FSRS-scheduled cards carry a timestamp.
function cardDueDay(card,value,timing){
  const state=value?.state,q=state?.queue??card.queue;
  if(q===0)return null;
  const day=state?.anki_due??card.anki_due;
  if(day!==undefined&&q!==1&&q!==4)return day;
  const time=state?.due??card.due_ms;
  return Number.isFinite(time)?dayNumber(time,timing):null;
}

// The Due picker. `day` is cardDueDay's result.
function dueFilterMatches(day,filter,today,timing){
  const due=filter.due;
  if(due==="all")return true;
  if(due==="new")return day===null;
  if(day===null)return false;
  if(due==="overdue")return day<today;if(due==="today")return day<=today;if(due==="tomorrow")return day===today+1;
  if(due==="week")return day<=today+7;if(due==="month")return day<=today+30;
  const from=studyDayOfDate(filter.dueFrom,timing),to=studyDayOfDate(filter.dueTo,timing);
  return (from===null||day>=from)&&(to===null||day<=to);
}

// The Review history picker, plus selections made from analytics charts
// (source:, fail:min:max, week:n). `report` is reviewAnalytics output, `audit` reviewAudit's.
function metricMatches(card,metric,report,audit){
  if(metric==="all")return true;
  // Lapse, stability and duplicate signals apply to cards not reviewed in the period.
  if(metric==="attention")return audit?.has(card.id)||false;
  if(metric.startsWith("attention:"))return audit?.get(card.id)?.includes(metric.slice(10))||false;
  const m=report?.cards.get(card.id);if(!m)return false;
  if(metric==="reviewed")return true;if(metric==="difficult")return m.again>=3;if(metric==="time")return m.duration>0;
  if(metric.startsWith("source:"))return (card.source_id||card.group||card.anki_notetype||"Other")===metric.slice(7);
  if(metric.startsWith("fail:")){const [,min,max]=metric.split(":");return m.again>=Number(min)&&m.again<=Number(max);}
  if(metric.startsWith("week:"))return report.weekCards.get(Number(metric.slice(5)))?.has(card.id)||false;
  return false;
}

// Sort order. Statistic sorts put the largest first; ties fall back to card ID.
function compareBrowserCards(sort,a,b,{label,dueDay,lapses,stats}){
  if(sort==="name")return label(a).localeCompare(label(b));
  if(sort==="due")return (dueDay(a)??Infinity)-(dueDay(b)??Infinity)||a.id.localeCompare(b.id);
  const value=card=>(sort==="lapses"?lapses(card):stats(card)?.[sort])||0;
  return value(b)-value(a)||a.id.localeCompare(b.id);
}

// Row colour: new, learning, review (due) or waiting (a review card not yet due).
// Suspension is drawn separately, so a suspended card keeps its status colour and counts
// as due once its due day has come.
function browserRowStatus(card,value,manifest,now){
  const fsrs=value?.state?.state??(card.queue===0?State.New:card.card_type===3?State.Relearning:card.card_type===2?State.Review:State.Learning);
  const suspended=cardSuspended(card,value),day=cardDueDay(card,value,manifest.timing);
  const due=suspended?day!==null&&day<=dayNumber(now,manifest.timing):queueKind(card,value,manifest,now);
  return {kind:fsrs===State.New?"new":fsrs!==State.Review?"learning":due?"review":"waiting",suspended,day};
}

// Cards a "Review these cards" session takes. Due cards always join; new, not-yet-due and
// suspended cards join only when `include` turns them on. `unavailable(card)` names why a
// card can never be answered (retired, content errors…), or returns null.
function planBrowserSession(cards,{include,unavailable,valueOf,manifest,now}){
  const today=dayNumber(now,manifest.timing),ids=[],suspendedIds=[],skipped=new Map();
  const skip=reason=>skipped.set(reason,(skipped.get(reason)||0)+1);
  for(const card of cards){
    const reason=unavailable(card);
    if(reason){skip(reason);continue;}
    const value=valueOf(card),suspended=cardSuspended(card,value),day=cardDueDay(card,value,manifest.timing);
    if(suspended&&!include.suspended){skip("suspended");continue;}
    if(day===null){if(!include.new){skip("new");continue;}}
    else if(!(suspended?day<=today:queueKind(card,value,manifest,now))&&!include.notDue){skip("not yet due");continue;}
    ids.push(card.id);if(suspended)suspendedIds.push(card.id);
  }
  return {ids,suspended:suspendedIds,skipped};
}

// Name for a session started from the browser, built from the filters in use.
function browserSessionLabel(deckName,filters){
  const path=filters.path.trim(),text=filters.text.trim();
  return [deckName,path&&path.split("/").at(-1),...filters.tags.map(p=>`${p.exclude?"not ":""}#${p.tag}`),text&&`“${text}”`].filter(Boolean).join(" · ")||"Card browser results";
}

// The settings a card editor save changes, given what the form shows. Tags are typed
// comma-separated; `profile` is the profile picker's value ("" for automatic), or
// undefined without a study configuration.
function cardSettingsChanges(card,{suspended,originalSuspended,tagsText,profile}){
  const changes={},tags=[...new Set(tagsText.split(",").map(t=>t.trim()).filter(Boolean))];
  if(profile!==undefined&&profile!==(card.card_settings?.profile||""))changes.profile=profile||null;
  if(suspended!==originalSuspended)changes.suspended=suspended;
  if(canonical(tags)!==canonical(card.card_settings?.tags||[]))changes.tags=tags;
  return changes;
}

// The editor's statistics line: activity in the analytics period (once loaded), lifetime
// lapses, and memory state when the scheduler tracks one.
function cardStatsText(stats,state,hasReport){
  const lapses=`${state?.lapses||0} lifetime lapses`;
  const memory=Number.isFinite(state?.stability)?` · stability ${state.stability.toFixed(1)} days · difficulty ${state.difficulty.toFixed(1)}`:"";
  return (hasReport?`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${stats?.hard||0} Hard · ${((stats?.duration||0)/60000).toFixed(1)} min in period · ${lapses}`:lapses)+memory;
}

// One line of a card's review history.
function reviewHistoryLine(event){
  return `${new Date(event.review_time_ms).toLocaleString()} · ${RATING_LABELS[event.rating-1]} · ${((event.duration_ms||0)/1000).toFixed(1)}s · ${event.kind==="historical_review"?"Anki":"Local"}`;
}

// The status line under a browser row; `day` is the due study day, null for a new card.
function browserRowText(card,{suspended,day},manifest){
  const tags=card.card_settings?.tags?.length?" · "+card.card_settings.tags.join(", "):"";
  return `${suspended?"Suspended":"Active"} · ${day===null?"New":`Due ${dateOfStudyDay(day,manifest.timing)}`} · ${card.group?card.group+"/":""}${card.template_key||card.anki_ordinal} · ${manifest.scheduling?.decks[card.deck_id]?.name||""}${tags}`;
}
