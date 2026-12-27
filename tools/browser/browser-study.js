import { State } from "./vendor/ts-fsrs-5.2.3.js";
import { SCHEDULER_VERSION, canonical, validateOptions, validateSchedulerConfig } from "./browser-core.js";
import { reviewQueueV2 } from "./browser-v2.js";

// One unowned runtime per vault/root, kept only for this app session. Ownership is
// transferred on reopen so two reviewer views never mutate the same indexes.
// Vault changes made while no view owns the runtime are recorded, not treated as
// invalidation: the next owner replays them through its own incremental checks.
export class ReviewerSessionCache {
  static forVault(vault,metadataCache) {
    const stores=globalThis.__srsReviewerSessionsV2||(globalThis.__srsReviewerSessionsV2=new WeakMap());
    if(!stores.has(vault)){
      const cache=new ReviewerSessionCache();stores.set(vault,cache);
      for(const event of ["create","modify","delete","rename"])vault.on(event,(file,oldPath)=>cache.touch(file?.path,typeof oldPath==="string"?oldPath:null));
      metadataCache?.on("changed",file=>cache.touch(file?.path));
    }
    return stores.get(vault);
  }
  constructor(limit=5000){this.epoch=0;this.entries=new Map();this.limit=limit;}
  invalidate(){this.epoch++;this.entries.clear();}
  touch(...paths){
    for(const [key,entry] of this.entries){
      for(const path of paths)if(path)entry.changes.add(path);
      if(entry.changes.size>this.limit)this.entries.delete(key);
    }
  }
  save(key,epoch,value){if(epoch===this.epoch)this.entries.set(key,{value,changes:new Set()});}
  /** Returns {value, changes} or undefined; changes lists paths touched since save. */
  take(key){const entry=this.entries.get(key);this.entries.delete(key);return entry;}
}
// Disposable device-local metadata cache. Vault files remain authoritative.
export class CatalogCache {
  static async open(name,factory=globalThis.indexedDB) {
    try {
      const db=await new Promise((resolve,reject)=>{
        const request=factory.open(name+":catalog-cache",1);
        request.onupgradeneeded=()=>request.result.createObjectStore("partitions");
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
      db.onversionchange=()=>db.close();return new CatalogCache(db);
    }catch{return new CatalogCache(null);}
  }
  constructor(db){this.db=db;}
  async transaction(mode,fn){
    if(!this.db)return null;
    return new Promise((resolve,reject)=>{
      const tx=this.db.transaction("partitions",mode),request=fn(tx.objectStore("partitions"));
      tx.oncomplete=()=>resolve(request?.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
    });
  }
  async read(key,signature,load) {
    if(signature!==null){
      try{const saved=await this.transaction("readonly",s=>s.get(key));if(saved?.signature===signature&&Array.isArray(saved.cards))return saved.cards;}catch{}
    }
    const cards=await load();
    if(signature!==null)try{await this.transaction("readwrite",s=>s.put({signature,cards},key));}catch{}
    return cards;
  }
  async clear(){try{await this.transaction("readwrite",s=>s.clear());}catch{}}
  close(){this.db?.close();}
}
export async function readCatalogPartitions(paths,read){
  const results=new Array(paths.length);let next=0;
  await Promise.all(Array.from({length:Math.min(4,paths.length)},async()=>{
    while(next<paths.length){const i=next++;results[i]=await read(paths[i]);}
  }));
  return results.flat();
}
// Profile settings the tool generates rather than the user chooses: FSRS weights and
// where they came from. They live in data/weights.json, the rest in config/profiles.json.
const TRAINED_SETTINGS=["weights","parameter_field","parameter_policy","source_anki_version"];
// Runtime profiles back into the two documents (srs_tools/layout.py split_profiles).
export function splitProfiles(profiles,default_profile){
  const chosen={},trained={};
  for(const [id,profile] of Object.entries(profiles)){
    const settings=profile.settings||{};
    chosen[id]={...profile,settings:Object.fromEntries(Object.entries(settings).filter(([k])=>!TRAINED_SETTINGS.includes(k)))};
    trained[id]=Object.fromEntries(TRAINED_SETTINGS.filter(k=>k in settings).map(k=>[k,settings[k]]));
  }
  return {profiles:{format_version:1,profiles:chosen,default_profile},weights:{format_version:1,profiles:trained}};
}
// Each configured profile's settings plus its trained weights.
export function joinProfiles(profilesDoc,weightsDoc){
  const missing=Object.keys(profilesDoc.profiles).find(id=>!Object.hasOwn(weightsDoc.profiles,id));
  if(missing)throw Error(`No FSRS weights for profile ${missing} in data/weights.json`);
  return Object.fromEntries(Object.entries(profilesDoc.profiles).map(([id,p])=>[id,{...p,settings:{...p.settings,...weightsDoc.profiles[id]}}]));
}
// Where each configuration document is stored, relative to the SRS folder.
export const CONFIGURATION_FILES={sources:"config/sources.json",cards:"config/cards.json",decks:"config/decks.json",
  assignments:"config/profile-rules.json",profiles:"config/profiles.json",weights:"data/weights.json"};
// Editable study configuration is independent of imported scheduling baselines.
// Templates in a card's rule whose `when` filter excludes the card's note, so Refresh
// cards generates no card from them for this note. Needs the note's resolved properties.
export function templatesSkippedByFilter(card,templates,rule,manifest){
  if(!card.properties||!rule)return [];
  return (templates?.groups?.[card.group]?.templates||[]).filter(t=>rule.templates.includes(t.key)&&t.enabled!==false&&t.when
    &&!matchesStudyFilter({...card,template_key:t.key},t.when,manifest)).map(t=>t.key);
}
export function composeStudyDocuments(parts) {
  for(const doc of Object.values(parts))if(doc?.format_version!==1)throw Error("Unsupported configuration layout");
  const source_rules={};
  for(const [id,rule] of Object.entries(parts.sources.rules))source_rules[id]={...rule,
    fields:rule.fields.map(f=>{const {name,...rest}=f;return name===undefined?rest:{...rest,anki:name};}),...parts.cards.rules[id]};
  return validateStudy({format_version:1,profiles:joinProfiles(parts.profiles,parts.weights),default_profile:parts.profiles.default_profile,
    source_rules,decks:parts.decks.decks,profile_rules:parts.assignments.rules});
}
export function hydrateCatalog(cards,notes,study) {
  const bindings=new Map(notes.map(n=>[n.id,n]));
  if(bindings.size!==notes.length)throw Error("Duplicate SRS note binding");
  return cards.map(card=>{
    const note=bindings.get(card.note_id);if(!note)throw Error(`Missing SRS note binding: ${card.note_id}`);
    const rule=study?.source_rules[note.rule_id];
    const source=note.locator?{...note.locator}:null;
    if(source){if(!rule)source.error=`Missing source rule: ${note.rule_id}`;
      else {source.fields=rule.fields;if(rule.prepare)source.prepare=rule.prepare;}}
    return {...card,group:note.rule_id,note_uid:note.uid,source};
  });
}
// `due` reads review state, so only deck filters may use it ({deck:true}).
export const STUDY_DUE_OPS=["=","<","<=",">",">="];
export function validateStudyFilter(query,{deck=false}={}) {
  if(!query || typeof query!=="object" || Array.isArray(query))throw Error("Filter must be an object");
  const allowed=["all","any","not","paths","groups","templates","tags","tag_prefixes","properties","card_ids",...(deck?["due"]:[])];
  for(const key of Object.keys(query))if(!allowed.includes(key))throw Error(key==="due"?"Only study decks can filter by due day":`Unknown filter field: ${key}`);
  for(const key of ["all","any"])if(key in query){if(!Array.isArray(query[key])||!query[key].length)throw Error(`Invalid ${key} filter`);query[key].forEach(q=>validateStudyFilter(q,{deck}));}
  if("not" in query)validateStudyFilter(query.not,{deck});
  if("due" in query){
    const due=query.due;
    if(!due||typeof due!=="object"||Array.isArray(due)||Object.keys(due).sort().join()!=="days,op"||!STUDY_DUE_OPS.includes(due.op)||!Number.isSafeInteger(due.days))
      throw Error('Invalid due filter; use {"op": "<=", "days": 0}');
  }
  for(const key of ["paths","groups","templates","tags","tag_prefixes","card_ids"])if(key in query && (!Array.isArray(query[key])||query[key].some(x=>typeof x!=="string"||!x)))throw Error(`Invalid ${key} filter`);
  if("properties" in query){
    if(!query.properties || typeof query.properties!=="object" || Array.isArray(query.properties))throw Error("Invalid properties filter");
    for(const value of Object.values(query.properties))if(value && typeof value==="object" && !Array.isArray(value) && (Object.keys(value).join()!=="exists"||typeof value.exists!=="boolean"))throw Error("Unknown property filter operator");
  }
}
// `due` (optional) is {today, dueDay(card)}: the study day number and each card's due day
// as of the start of that day (null for new cards; see morningDueDay). Without it a due
// constraint matches nothing.
export function matchesStudyFilter(card,query,manifest,due) {
  if(query.all && !query.all.every(q=>matchesStudyFilter(card,q,manifest,due)))return false;
  if(query.any && !query.any.some(q=>matchesStudyFilter(card,q,manifest,due)))return false;
  if(query.not && matchesStudyFilter(card,query.not,manifest,due))return false;
  if(query.due){
    const day=due?.dueDay(card),target=due?.today+query.due.days,op=query.due.op;
    if(day==null||!(op==="<"?day<target:op==="<="?day<=target:op===">"?day>target:op===">="?day>=target:day===target))return false;
  }
  const path=card.source?.path||"";
  if(query.paths && !query.paths.some(p=>path===p||path.startsWith(p.replace(/\/$/,"")+"/")))return false;
  for(const [key,value] of [["groups",card.group],["templates",card.template_key],["card_ids",card.id]])if(query[key] && !query[key].includes(value))return false;
  if(query.tags?.length||query.tag_prefixes?.length){
    const tags=new Set([...(card.source_tags||[]),...(card.card_settings?.tags||[])]);
    if(query.tags && !query.tags.every(tag=>tags.has(tag)))return false;
    if(query.tag_prefixes?.length){
      const normalizedTags=[...tags].map(tag=>tag.replaceAll("::","/"));
      if(!query.tag_prefixes.every(prefix=>{const p=prefix.replaceAll("::","/");return normalizedTags.some(tag=>tag===p||tag.startsWith(p+"/"));}))return false;
    }
  }
  for(const [key,expected] of Object.entries(query.properties||{})) {
    if(expected && typeof expected==="object" && !Array.isArray(expected)){
      if(Object.hasOwn(card.properties||{},key)!==expected.exists)return false;
    }else if(canonical(card.properties?.[key])!==canonical(expected))return false;
  }
  return true;
}
// Three-valued matching: null means source tags/properties can change the result.
// Evaluate catalog-only constraints first, including within nested boolean filters.
export function studyFilterNeedsMetadata(card,query,manifest) {
  function evaluate(q) {
    const {all,any,not,tags,tag_prefixes,properties,due,...catalog}=q;
    if(!matchesStudyFilter(card,catalog,manifest))return false;
    const terms=[];
    // Review state is unknown here; treat it like metadata that could go either way.
    if(due)terms.push(null);
    if(all)terms.push(combine(all.map(evaluate),false));
    if(any)terms.push(combine(any.map(evaluate),true));
    if(not){const value=evaluate(not);terms.push(value===null?null:!value);}
    if(tags?.length||tag_prefixes?.length||Object.keys(properties||{}).length)terms.push(null);
    return combine(terms,false);
  }
  function combine(values,or) {
    if(values.includes(or))return or;
    return values.includes(null)?null:!or;
  }
  return evaluate(query)===null;
}
export function validateStudy(config) {
  if(config?.format_version!==1||!config.profiles||!Object.keys(config.profiles).length||!config.profiles[config.default_profile])throw Error("Invalid study configuration");
  for(const [id,profile] of Object.entries(config.profiles)){
    if(!id)throw Error("Empty profile ID");
    validateOptions(profile.settings,false);validateSchedulerConfig({scheduler_version:SCHEDULER_VERSION,settings:profile.settings});
    for(const key of ["learning_steps","relearning_steps"])if(!Array.isArray(profile.settings[key])||profile.settings[key].some(v=>!Number.isFinite(v)||v<=0))throw Error(`Invalid steps: ${id}`);
  }
  for(const rule of config.profile_rules||[]){if(!config.profiles[rule.profile])throw Error("Unknown assignment profile");validateStudyFilter(rule.filter);}
  for(const [id,deck] of Object.entries(config.decks||{})){
    if(typeof deck.name!=="string"||!deck.name.trim())throw Error("Decks need a nonempty name");
    validateStudyFilter(deck.filter,{deck:true});
    for(const key of ["review_limit","new_limit"])if(deck[key]!=null&&(!Number.isSafeInteger(deck[key])||deck[key]<0))throw Error(`Invalid ${key.replace("_"," ")}: ${id}`);
    const seen=new Set([id]);let parent=deck.parent_id;
    while(parent!=null){if(!config.decks[parent]||seen.has(parent))throw Error("Missing parent or cycle in study decks");seen.add(parent);parent=config.decks[parent].parent_id;}
  }
  for(const rule of Object.values(config.source_rules||{})){
    if(!config.profiles[rule.profile]||!Array.isArray(rule.sources)||!rule.sources.length||rule.sources.some(p=>typeof p!=="string"||!p||p.startsWith("/")||p.split("/").includes("..")))throw Error("Invalid source rule");
    if(rule.filter)validateStudyFilter(rule.filter);
  }
  return config;
}
export function studyProfileId(card,config,manifest) {
  const id=card.card_settings?.profile || (config.profile_rules||[]).find(r=>matchesStudyFilter(card,r.filter,manifest))?.profile || config.source_rules?.[card.group]?.profile || card.profile_id || config.default_profile;
  if(!config.profiles[id])throw Error(`Unknown scheduling profile: ${id}`);
  return id;
}
export function studyDeckMatches(card,id,config,manifest,due) {
  if(card.retired)return false;
  const deck=config.decks[id];if(!deck)throw Error(`Unknown study deck: ${id}`);
  if(matchesStudyFilter(card,deck.filter,manifest,due))return true;
  return Object.entries(config.decks).some(([child,d])=>d.parent_id===id && studyDeckMatches(card,child,config,manifest,due));
}
// Whether any deck filter reads due days (and so needs a due environment).
export function studyUsesDue(config){
  const uses=q=>Boolean(q&&(q.due||q.all?.some(uses)||q.any?.some(uses)||uses(q.not)));
  return Object.values(config?.decks||{}).some(deck=>uses(deck.filter));
}
// The imported catalog metadata plus the editable study configuration.
export function studyRuntimeManifest(original,config) {
  return {...original,study:config};
}
// Daily limits on study decks. Every answer counts against each limited deck holding the
// card, but only the deck being studied decides what is shown: its own limit and its
// parents' block a card, and below it a subdeck's limit blocks one only when every
// subdeck holding the card is out of allowance (an unlimited sibling still shows it).
// Reviews and interday learning use review_limit; new cards use new_limit and,
// unless newCardsIgnoreReviewLimit, also review_limit. Intraday learning is free.
export function studyLimitedDecks(study){
  return new Map(Object.entries(study?.decks||{}).filter(([,d])=>d.review_limit!=null||d.new_limit!=null));
}
// Limited deck ids per card id, from study memberships.
export function studyLimitCardDecks(limited,memberships){
  const result=new Map();
  for(const id of limited.keys())for(const cid of memberships.get(id)||[]){if(!result.has(cid))result.set(cid,[]);result.get(cid).push(id);}
  return result;
}
// What one of today's answers consumed, after the caller drops repeat introductions.
export function studyLimitKind(event){
  return event.was_new?"new":!event.early&&(event.was_review??event.state?.state===State.Review)?"review":null;
}
export function addStudyLimitActivity(studied,decks,kind){
  for(const id of decks||[]){const value=studied.get(id)||{new:0,review:0};value[kind]++;studied.set(id,value);}
}
// Remaining allowance per limited deck; a missing limit is unlimited.
export function studyLimitBudgets(limited,studied,ignoreReviewLimit){
  return new Map([...limited].map(([id,deck])=>{
    const done=studied.get(id)||{new:0,review:0};
    return [id,{review:deck.review_limit==null?Infinity:Math.max(0,deck.review_limit-done.review-(ignoreReviewLimit?0:done.new)),
      new:deck.new_limit==null?Infinity:Math.max(0,deck.new_limit-done.new)}];
  }));
}
export const studyLimitFields=(kind,ignoreReviewLimit)=>kind==="intraday"?[]:kind==="new"?(ignoreReviewLimit?["new"]:["new","review"]):["review"];
const studyChildrenCache=new WeakMap();
// Child deck ids by parent id (null for top-level decks).
function studyDeckChildren(study){
  let children=studyChildrenCache.get(study);
  if(!children){
    children=new Map();
    for(const [id,deck] of Object.entries(study?.decks||{})){const parent=deck.parent_id??null;if(!children.has(parent))children.set(parent,[]);children.get(parent).push(id);}
    if(study)studyChildrenCache.set(study,children);
  }
  return children;
}
// Whether a study deck or any deck above or below it has a daily limit.
export function studyScopeLimited(study,limited,scope){
  if(!limited.size)return false;
  for(let id=scope;id!=null;id=study.decks[id]?.parent_id)if(limited.has(id))return true;
  const children=studyDeckChildren(study),below=id=>(children.get(id)||[]).some(c=>limited.has(c)||below(c));
  return below(scope??null);
}
// Whether studying `scope` (a study deck id, or null for all cards) may show a card now.
// `holds` answers has(deckId) for the study decks containing the card.
export function studyLimitAllows(budgets,study,scope,holds,kind,ignoreReviewLimit){
  const fields=studyLimitFields(kind,ignoreReviewLimit);if(!fields.length)return true;
  const open=id=>{const b=budgets.get(id);return !b||fields.every(f=>b[f]>0);};
  for(let id=scope;id!=null;id=study.decks[id]?.parent_id)if(!open(id))return false;
  const children=studyDeckChildren(study);
  const below=id=>{const held=(children.get(id)||[]).filter(c=>holds.has(c));return !held.length||held.some(c=>open(c)&&below(c));};
  return below(scope??null);
}
// A shown card uses allowance from every limited deck holding it.
export function chargeStudyLimit(budgets,decks,kind,ignoreReviewLimit){
  const fields=studyLimitFields(kind,ignoreReviewLimit);
  for(const id of decks||[]){const b=budgets.get(id);if(b)for(const f of fields)b[f]--;}
}
// Resolve direct filters once, then union children without counting a card twice.
export function studyMemberships(cards,config,manifest,due){
  const result=new Map(),children=new Map();
  for(const [id,deck] of Object.entries(config.decks)){
    result.set(id,new Set());
    if(!children.has(deck.parent_id))children.set(deck.parent_id,[]);
    children.get(deck.parent_id).push(id);
  }
  const active=[],groups=new Map();
  for(const card of cards)if(!card.retired){active.push(card);if(!groups.has(card.group))groups.set(card.group,[]);groups.get(card.group).push(card);}
  for(const [id,deck] of Object.entries(config.decks)){
    const candidates=deck.filter.groups?[...new Set(deck.filter.groups)].flatMap(group=>groups.get(group)||[]):active;
    for(const card of candidates)if(matchesStudyFilter(card,deck.filter,manifest,due))result.get(id).add(card.id);
  }
  const merge=id=>{const target=result.get(id);for(const child of children.get(id)||[])for(const cid of merge(child))target.add(cid);return target;};
  for(const id of children.get(null)||[])merge(id);
  // Root parent_id may be omitted in older documents.
  for(const id of children.get(undefined)||[])merge(id);
  return result;
}
export function studyDeckTree(cards,states,manifest,now,activity,skipped,group,memberships) {
  memberships=memberships||studyMemberships(cards,manifest.study,manifest);
  const kinds=new Map(),nodes=new Map();
  for(const [id,deck] of Object.entries(manifest.study.decks)){
    const queue=reviewQueueV2(cards,states,activity,manifest,now,{group,deckId:id,skipped,memberships,kinds});
    const matching=cards.filter(c=>(!group||c.group===group)&&memberships.get(id).has(c.id));
    nodes.set(id,{id,...deck,children:[],new:queue.fresh,learning:queue.learning,review:queue.review,
      errors:matching.filter(c=>c.content_error).length,total:matching.length});
  }
  const roots=[];for(const node of nodes.values())(nodes.get(node.parent_id)?.children||roots).push(node);
  const sort=nodes=>{nodes.sort((a,b)=>a.name.localeCompare(b.name));nodes.forEach(n=>sort(n.children));};sort(roots);return roots;
}
export function sourceBlocks(text) {
  const pattern=/^[ \t]{0,3}>[ \t]*\[!(?:anki|srs)\](?:-[ \t]*|[ \t]+)([^\r\n]*)\r?\n((?:^[ \t]{0,3}>[ \t]?(?!\[!(?:anki|srs)\](?:-|[ \t]))[^\r\n]*(?:\r?\n|$))+)((?:^[ \t]*(?:<!--[ \t]*(?:ID|SRS-ID)[ \t]*:[ \t]*[^\r\n]+?[ \t]*-->[ \t]*)?(?:\r?\n|$))*)/gmi;
  return [...text.matchAll(pattern)].flatMap(m=>{
    const markers=[...m[3].matchAll(/<!--[ \t]*(ID|SRS-ID)[ \t]*:[ \t]*([^\r\n]+?)[ \t]*-->/gi)];
    const anki=[...new Set(markers.filter(x=>x[1].toUpperCase()==="ID").map(x=>String(BigInt(x[2].trim()))))];
    const local=[...new Set(markers.filter(x=>x[1].toUpperCase()==="SRS-ID").map(x=>x[2].trim().toLowerCase()))];
    if(anki.length>1 || (!anki.length && local.length>1))throw Error("Conflicting block identities");
    if(!anki.length && !local.length)return [];
    return [{identity:anki.length?`anki:${anki[0]}`:`local:${local[0]}`,
      front:m[1].trim(),tags:[...new Set([...m[2].matchAll(/(?<![\w/])#([\p{L}\p{N}_/-]+)/gu)].map(t=>t[1]))],back:m[2].split(/\r?\n/).map(l=>l.replace(/^[ \t]{0,3}>[ \t]?/,"")).filter(l=>!/^\s*(?:#[^\s#]+\s*)+$/.test(l)).join("\n").trim()}];
  });
}
