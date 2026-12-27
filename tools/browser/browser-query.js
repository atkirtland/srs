// Card queries: a small search language for the card browser and the deck editor.
// QUERY.md lists the terms. Deck filters stay JSON in config/decks.json; queries are an
// editing surface over them. Deck-legal terms compile to study filter fields, so
// parseQuery → queryToFilter → filterToQuery round-trips every stored filter.
// Browser-only terms read card text or review state and never appear in a deck.
import { AUDIT_REASONS, cardSuspended } from "./browser-v2.js";
import { matchesStudyFilter } from "./browser-study.js";
import { cardDueDay, studyDayOfDate } from "./browser-card-browser.js";


const QUERY_DECK_FIELDS=new Set(["path","group","template","tag","prop","id"]);
const QUERY_BROWSER_FIELDS=new Set(["deck","front","back","is","due","again","attempts","time","lapses","attention","source","week"]);
const QUERY_ALIASES={rule:"group"};
const QUERY_IS=["due","overdue","new","suspended","error","reviewed","attention"];
const QUERY_HISTORY=new Set(["again","attempts","time","source","week","attention"]);
// The study filter that matches no card: decks that only gather their children.
const QUERY_NOTHING=()=>({groups:[]});

function queryError(message,at){const error=Error(at===undefined?message:`${message} (column ${at+1})`);error.column=at;return error;}

// Words are runs of plain and "quoted" parts; parentheses and whitespace separate them.
// A leading - negates. Inside quotes, \" and \\ escape.
export function tokenizeQuery(text){
  const tokens=[];let i=0;
  while(i<text.length){
    const ch=text[i];
    if(/\s/.test(ch)){i++;continue;}
    if(ch==="("||ch===")"){tokens.push({type:ch,at:i++});continue;}
    if(ch==="-"&&i+1<text.length&&!/[\s)]/.test(text[i+1])){tokens.push({type:"-",at:i++});continue;}
    const start=i,parts=[];
    while(i<text.length&&!/[\s()]/.test(text[i])){
      if(text[i]==='"'){
        const open=i++;let value="";
        while(i<text.length&&text[i]!=='"'){if(text[i]==="\\"&&i+1<text.length){value+=text[i+1];i+=2;}else value+=text[i++];}
        if(i>=text.length)throw queryError("Unclosed quote",open);
        i++;parts.push({text:value,quoted:true});
      }else{
        let value="";while(i<text.length&&!/[\s()"]/.test(text[i]))value+=text[i++];
        parts.push({text:value,quoted:false});
      }
    }
    tokens.push({type:"word",parts,at:start,end:i});
  }
  return tokens;
}

const queryKeyword=(token,word)=>token?.type==="word"&&token.parts.length===1&&!token.parts[0].quoted&&token.parts[0].text.toUpperCase()===word;
const QUERY_NUMBER=/^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

// Query text → syntax tree, or null for a blank query. Terms join with AND (implicit
// or written); OR binds looser than AND; - negates; parentheses group.
export function parseQuery(text){
  const tokens=tokenizeQuery(String(text??""));let p=0;
  if(!tokens.length)return null;
  const peek=()=>tokens[p];
  function or(){
    const items=[and()];
    while(queryKeyword(peek(),"OR")){p++;items.push(and());}
    return items.length===1?items[0]:{op:"or",items};
  }
  function and(){
    const items=[],start=peek();
    while(peek()&&peek().type!==")"&&!queryKeyword(peek(),"OR")){
      if(queryKeyword(peek(),"AND")){p++;continue;}
      items.push(unary());
    }
    if(!items.length)throw queryError(peek()?`Expected a search term before ${peek().type===")"?")":"OR"}`:"Expected a search term at the end",peek()?.at??start?.at);
    return items.length===1?items[0]:{op:"and",items};
  }
  function unary(){
    const token=tokens[p++];
    if(token.type==="-")return {op:"not",item:unary()};
    if(token.type==="("){
      const inner=or();
      if(peek()?.type!==")")throw queryError("Missing )",token.at);
      p++;return inner;
    }
    if(token.type===")")throw queryError("Unexpected )",token.at);
    return queryTerm(token);
  }
  const tree=or();
  if(p<tokens.length)throw queryError("Unexpected )",tokens[p].at);
  return tree;
}

function queryTerm(token){
  const [first,...rest]=token.parts,at=token.at;
  if(token.parts.length===1&&!first.quoted&&first.text==="*")return {op:"everything"};
  const colon=first.quoted?-1:first.text.indexOf(":");
  if(colon<=0)return {field:"text",value:token.parts.map(part=>part.text).join(""),at};
  const typed=first.text.slice(0,colon).toLowerCase(),field=QUERY_ALIASES[typed]||typed;
  if(!QUERY_DECK_FIELDS.has(field)&&!QUERY_BROWSER_FIELDS.has(field))
    throw queryError(`Unknown field ${typed}: (put the word in quotes to search for it as text)`,at);
  const parts=[{text:first.text.slice(colon+1),quoted:false},...rest].filter(part=>part.quoted||part.text);
  const value=parts.map(part=>part.text).join("");
  if(!parts.length)throw queryError(`${typed}: needs a value`,at);
  // An unquoted leading = asks for an exact tag.
  const exact=field==="tag"&&!parts[0].quoted&&parts[0].text.startsWith("=");
  if(field==="tag"){
    const name=exact?value.slice(1):value;
    if(!name)throw queryError(`${typed}:= needs a value`,at);
    return {field,value:name,exact,at};
  }
  if(field==="prop")return queryProperty(parts,typed,at);
  if(field==="is"){
    const kind=value.toLowerCase();
    if(!QUERY_IS.includes(kind))throw queryError(`Unknown is:${value}; use one of ${QUERY_IS.map(k=>`is:${k}`).join(", ")}`,at);
    return {field,value:kind,at};
  }
  if(field==="attention"){
    const key=Object.keys(AUDIT_REASONS).find(k=>k.toLowerCase()===value.toLowerCase());
    if(!key)throw queryError(`Unknown attention:${value}; use one of ${Object.keys(AUDIT_REASONS).map(k=>`attention:${k}`).join(", ")}`,at);
    return {field,value:key,at};
  }
  if(["due","again","attempts","time","lapses","week"].includes(field)){
    const [,op="=",amount]=value.match(/^(<=|>=|<|>|=)?(.*)$/);
    if(field==="due"&&/^\d{4}-\d{2}-\d{2}$/.test(amount)&&!Number.isNaN(Date.parse(amount)))return {field,op,date:amount,at};
    const number=Number(amount);
    if(!QUERY_NUMBER.test(amount)||(field!=="due"&&number<0)||(["due","week"].includes(field)&&!Number.isInteger(number)))
      throw queryError(field==="due"?`due: takes days from today (due:<=7) or a date (due:>=2027-01-31)`:`${typed}: takes a number, like ${typed}:>=3`,at);
    if(field==="week"&&op!=="=")throw queryError("week: takes a week number, like week:0 for the past 7 days",at);
    return {field,op,value:number,at};
  }
  return {field,value,at};
}

// prop:name (exists), prop:name=value. Unquoted values that look like JSON numbers,
// true, false or null are those values; quote to compare as text.
function queryProperty(parts,typed,at){
  const name=[],value=[];let seen=false;
  for(const part of parts){
    if(seen||part.quoted){(seen?value:name).push(part);continue;}
    const split=part.text.indexOf("=");
    if(split<0){name.push(part);continue;}
    if(split>0)name.push({text:part.text.slice(0,split),quoted:false});
    if(split+1<part.text.length)value.push({text:part.text.slice(split+1),quoted:false});
    seen=true;
  }
  const key=name.map(part=>part.text).join("");
  if(!key)throw queryError(`${typed}: needs a property name`,at);
  if(!seen)return {field:"prop",name:key,exists:true,at};
  if(!value.length)throw queryError(`prop:${key}= needs a value; write prop:${key}="" for empty text`,at);
  const text=value.map(part=>part.text).join("");
  if(value.some(part=>part.quoted))return {field:"prop",name:key,value:text,at};
  const literal=text==="true"?true:text==="false"?false:text==="null"?null:QUERY_NUMBER.test(text)?Number(text):text;
  return {field:"prop",name:key,value:literal,at};
}

function queryTermText(term){
  if(term.field==="text")return `"${term.value}"`;
  if(term.field==="prop")return `prop:${term.name}${term.exists?"":"="+JSON.stringify(term.value)}`;
  if(term.date)return `due:${term.op==="="?"":term.op}${term.date}`;
  if("op" in term)return `${term.field}:${term.op==="="?"":term.op}${term.value}`;
  return `${term.field}:${term.exact?"=":""}${term.value}`;
}

function queryWalk(tree,fn){
  if(!tree)return;
  if(tree.op==="and"||tree.op==="or")tree.items.forEach(item=>queryWalk(item,fn));
  else if(tree.op==="not")queryWalk(tree.item,fn);
  else fn(tree);
}

// Why a term can't be in a deck, or null when every term is deck-legal.
export function queryDeckProblem(tree){
  let problem=null;
  queryWalk(tree,term=>{
    if(problem||term.op==="everything"||QUERY_DECK_FIELDS.has(term.field)||term.field==="due"&&!term.date)return;
    const text=queryTermText(term);
    problem=term.field==="due"?`${text} is a calendar date, so a deck would empty for good once it passes; use days from today, like due:0 or due:>=-3`:
      term.field==="text"||term.field==="front"||term.field==="back"?`${text} searches card text, which decks can't use`:
      term.field==="deck"?`${text} depends on another deck's filter (a child deck's filter is not limited to its parent); use that deck's terms instead`:
      `${text} changes as you review, so decks can't use it`;
  });
  return problem;
}

// True when any term needs review statistics for the analytics period.
export function queryNeedsReport(tree){
  let needs=false;
  queryWalk(tree,term=>{if(QUERY_HISTORY.has(term.field)||term.field==="is"&&(term.value==="reviewed"||term.value==="attention"))needs=true;});
  return needs;
}

// The study deck a query is scoped to: a deck: term the whole query requires.
export function queryDeckScope(tree,resolveDeck){
  const items=tree?.op==="and"?tree.items:[tree];
  const term=items.find(item=>item?.field==="deck");
  try{return term?resolveDeck(term.value):"";}catch{return "";}
}

const QUERY_ANY_OF=["paths","groups","templates","card_ids"];
const queryUnique=values=>[...new Set(values)];
const isNothingFilter=filter=>QUERY_ANY_OF.some(key=>Array.isArray(filter[key])&&!filter[key].length);

// AND of study filters: one object holds several constraints, so filters merge
// unless they constrain the same field (all-of tag lists concatenate).
function queryAllOf(filters){
  const flat=filters.flatMap(filter=>Object.keys(filter).length===1&&filter.all?filter.all:[filter]).filter(filter=>Object.keys(filter).length);
  const merged=[];
  for(const filter of flat){
    const target=merged.find(other=>Object.keys(filter).every(key=>!(key in other)||
      (key==="tags"||key==="tag_prefixes")||key==="properties"&&Object.keys(filter.properties).every(name=>!(name in other.properties))));
    if(!target){merged.push({...filter});continue;}
    for(const [key,value] of Object.entries(filter)){
      if(key==="tags"||key==="tag_prefixes")target[key]=queryUnique([...(target[key]||[]),...value]);
      else if(key==="properties")target.properties={...target.properties,...value};
      else target[key]=value;
    }
  }
  return !merged.length?{}:merged.length===1?merged[0]:{all:merged};
}

// OR of study filters: single-field any-of lists with the same field union.
function queryAnyOf(filters){
  const flat=filters.flatMap(filter=>Object.keys(filter).length===1&&filter.any?filter.any:[filter]);
  if(flat.some(filter=>!Object.keys(filter).length))return {};
  const merged=[];
  for(const filter of flat.filter(filter=>!isNothingFilter(filter))){
    const keys=Object.keys(filter),key=keys.length===1&&QUERY_ANY_OF.includes(keys[0])&&keys[0];
    const target=key&&merged.find(other=>Object.keys(other).length===1&&key in other);
    if(target)target[key]=queryUnique([...target[key],...filter[key]]);
    else merged.push({...filter});
  }
  return !merged.length?QUERY_NOTHING():merged.length===1?merged[0]:{any:merged};
}

// Syntax tree → study filter.
export function queryToFilter(tree){
  if(!tree)return QUERY_NOTHING();
  const problem=queryDeckProblem(tree);if(problem)throw Error(problem);
  const compile=node=>{
    if(node.op==="everything")return {};
    if(node.op==="not"){const item=compile(node.item);return Object.keys(item).length?{not:item}:QUERY_NOTHING();}
    if(node.op==="and")return queryAllOf(node.items.map(compile));
    if(node.op==="or")return queryAnyOf(node.items.map(compile));
    switch(node.field){
      case "path":return {paths:[node.value]};
      case "group":return {groups:[node.value]};
      case "template":return {templates:[node.value]};
      case "id":return {card_ids:[node.value]};
      case "tag":return node.exact?{tags:[node.value]}:{tag_prefixes:[node.value]};
      case "prop":return {properties:{[node.name]:node.exists?{exists:true}:node.value}};
      case "due":return {due:{op:node.op,days:node.value}};
    }
  };
  return compile(tree);
}

const queryBare=value=>typeof value==="string"&&value!==""&&!/[\s()"\\]/.test(value)&&!/^[=<>]/.test(value);
const queryQuote=value=>`"${String(value).replace(/[\\"]/g,c=>"\\"+c)}"`;
export const queryValue=value=>queryBare(value)?value:queryQuote(value);
function queryPropertyValue(name,value){
  if(value===null||typeof value==="boolean")return String(value);
  if(typeof value==="number"){if(!Number.isFinite(value))throw Error(`Property ${name} has a value queries can't write`);return String(value);}
  if(typeof value!=="string")throw Error(`Property ${name} compares a list or object, which queries can't write; edit config/decks.json`);
  return queryBare(value)&&!QUERY_NUMBER.test(value)&&!["true","false","null"].includes(value)?value:queryQuote(value);
}

// Study filter → query text. A blank result means the filter matches no card;
// "*" means every card.
export function filterToQuery(filter){
  if(isNothingFilter(filter))return "";
  const join=(items,separator)=>items.map(item=>item.text).join(separator);
  // Each node prints as a list of AND-ed items; an item made of OR-ed parts is marked.
  const conjuncts=node=>{
    if(isNothingFilter(node))return [{text:"-*"}];
    const items=[];
    const anyOf=values=>items.push(values.length===1?{text:values[0]}:{text:values.join(" OR "),or:true});
    for(const [key,field] of [["paths","path"],["groups","group"],["templates","template"],["card_ids","id"]])
      if(node[key])anyOf(node[key].map(value=>`${field}:${queryValue(value)}`));
    for(const tag of node.tags||[])items.push({text:`tag:=${queryValue(tag)}`});
    for(const tag of node.tag_prefixes||[])items.push({text:`tag:${queryValue(tag)}`});
    for(const [name,value] of Object.entries(node.properties||{})){
      const key=queryBare(name)&&!name.includes("=")?name:queryQuote(name);
      items.push({text:value&&typeof value==="object"&&!Array.isArray(value)?`${value.exists?"":"-"}prop:${key}`:`prop:${key}=${queryPropertyValue(name,value)}`});
    }
    if(node.due)items.push({text:`due:${node.due.op==="="?"":node.due.op}${node.due.days}`});
    for(const child of node.all||[])items.push(...conjuncts(child));
    if(node.any){
      const parts=node.any.map(child=>{const inner=conjuncts(child);return inner.length===1?inner[0]:{text:`(${join(inner.map(wrapOr)," ")})`};});
      items.push(parts.length===1?parts[0]:{text:join(parts.map(wrapOr)," OR "),or:true});
    }
    if(node.not){
      const inner=conjuncts(node.not);
      const single=inner.length===1&&!inner[0].or&&!inner[0].text.startsWith("-");
      items.push({text:single?`-${inner[0].text}`:inner.length===1&&inner[0].or?`-(${inner[0].text})`:`-(${join(inner.map(wrapOr)," ")})`});
    }
    if(!items.length)items.push({text:"*"});
    return items;
  };
  // Inside a larger AND or OR, an OR-ed item needs parentheses.
  const wrapOr=item=>item.or?{text:`(${item.text})`}:item;
  const items=conjuncts(filter);
  return items.length===1?items[0].text:join(items.map(wrapOr)," ");
}

// A predicate over cards for the card browser. Deck-legal terms evaluate exactly as
// a deck would (matchesStudyFilter), so Save as deck keeps the same cards.
// env: manifest, studyCard(card) (card with source_tags and properties), fields(card)
// ({text,front,back}), value(card) (review state entry), resolveDeck(name)→id,
// inDeck(card,id), today, timing, report, audit, morningDueDay(card) (optional; due day as
// of the start of today, defaulting to the current one).
export function queryPredicate(tree,env){
  if(!tree)return ()=>true;
  const lower=value=>String(value||"").toLocaleLowerCase();
  const compare=(actual,op,expected)=>op==="<"?actual<expected:op==="<="?actual<=expected:op===">"?actual>expected:op===">="?actual>=expected:actual===expected;
  const build=node=>{
    if(node.op==="everything")return ()=>true;
    if(node.op==="not"){const item=build(node.item);return card=>!item(card);}
    if(node.op==="and"||node.op==="or"){const items=node.items.map(build);return node.op==="and"?card=>items.every(f=>f(card)):card=>items.some(f=>f(card));}
    if(QUERY_DECK_FIELDS.has(node.field)){
      const filter=queryToFilter(node);
      return card=>matchesStudyFilter(env.studyCard(card),filter,env.manifest);
    }
    const stats=card=>env.report?.cards.get(card.id);
    const dueDay=card=>cardDueDay(card,env.value(card),env.timing);
    // due: reads the due day as of the start of today, as decks do (env.morningDueDay);
    // is:due and is:overdue read the current one.
    const morningDay=env.morningDueDay||dueDay;
    switch(node.field){
      case "text":case "front":case "back":{const value=lower(node.value);const key=node.field;return card=>lower(env.fields(card)[key]).includes(value);}
      case "deck":{const id=env.resolveDeck(node.value);return card=>env.inDeck(card,id);}
      case "is":switch(node.value){
        case "new":return card=>dueDay(card)===null;
        case "due":return card=>{const day=dueDay(card);return day!==null&&day<=env.today;};
        case "overdue":return card=>{const day=dueDay(card);return day!==null&&day<env.today;};
        case "suspended":return card=>cardSuspended(card,env.value(card));
        case "error":return card=>Boolean(card.content_error);
        case "reviewed":return card=>Boolean(stats(card));
        case "attention":return card=>env.audit?.has(card.id)||false;
      }
      case "due":{
        const target=node.date?studyDayOfDate(node.date,env.timing):env.today+node.value;
        return card=>{const day=morningDay(card);return day!=null&&compare(day,node.op,target);};
      }
      case "again":case "attempts":return card=>{const m=stats(card);return Boolean(m)&&compare(m[node.field]||0,node.op,node.value);};
      case "time":return card=>{const m=stats(card);return Boolean(m)&&compare((m.duration||0)/60000,node.op,node.value);};
      case "lapses":return card=>compare(env.value(card)?.state?.lapses||0,node.op,node.value);
      case "attention":return card=>env.audit?.get(card.id)?.includes(node.value)||false;
      case "source":return card=>Boolean(stats(card))&&(card.source_id||card.group||card.anki_notetype||"Other")===node.value;
      case "week":return card=>env.report?.weekCards.get(node.value)?.has(card.id)||false;
    }
  };
  return build(tree);
}

// The review-history choices the analytics screen links to, as queries.
export function metricQuery(metric){
  if(!metric||metric==="all")return "";
  if(metric==="reviewed")return "is:reviewed";
  if(metric==="attention")return "is:attention";
  if(metric==="difficult")return "again:>=3";
  if(metric==="time")return "time:>0";
  if(metric.startsWith("attention:"))return `attention:${metric.slice(10)}`;
  if(metric.startsWith("week:"))return `week:${metric.slice(5)}`;
  if(metric.startsWith("source:"))return `source:${queryValue(metric.slice(7))}`;
  if(metric.startsWith("fail:")){const [,min,max]=metric.split(":");return [`again:>=${min}`,max==="Infinity"?"":`again:<=${max}`].filter(Boolean).join(" ");}
  return "";
}

// Adds a term, or removes it when the query already has it as a word of its own.
export function toggleQueryTerm(text,term){
  const pattern=new RegExp(`(^|\\s)${term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}(?=\\s|$)`);
  return pattern.test(text)?text.replace(pattern,"$1").replace(/\s+/g," ").trim():`${text.trim()} ${term}`.trim();
}

// Completions for the word at the cursor. `vocab` maps a field to its known values,
// as strings or [value, detail] pairs. Returns the span to replace and the choices.
export function querySuggestions(text,cursor,vocab,limit=12){
  let start=cursor;while(start>0&&!/[\s(]/.test(text[start-1]))start--;
  let end=cursor;while(end<text.length&&!/[\s)]/.test(text[end]))end++;
  const word=text.slice(start,cursor),negated=word.startsWith("-"),body=negated?word.slice(1):word;
  const sign=negated?"-":"",colon=body.indexOf(":");
  if(colon<0){
    if(!body)return {start,end,items:[]};
    const fields=[...[...QUERY_DECK_FIELDS].sort(),...[...QUERY_BROWSER_FIELDS].sort()].filter(field=>field.startsWith(body.toLowerCase())&&field!==body.toLowerCase());
    return {start,end,items:fields.slice(0,limit).map(field=>({label:`${field}:`,insert:`${sign}${field}:`,detail:QUERY_DECK_FIELDS.has(field)||field==="due"?"deck-legal":"browser only"}))};
  }
  const typed=body.slice(0,colon).toLowerCase(),field=QUERY_ALIASES[typed]||typed;
  let partial=body.slice(colon+1);const exact=field==="tag"&&partial.startsWith("=")?"=":"";
  partial=partial.slice(exact.length).replace(/^"/,"").toLocaleLowerCase();
  const values=(field==="is"?QUERY_IS:field==="attention"?Object.keys(AUDIT_REASONS):vocab[field]||[]).map(v=>Array.isArray(v)?v:[v,""]);
  const starts=values.filter(([v])=>String(v).toLocaleLowerCase().startsWith(partial));
  const contains=values.filter(([v])=>!String(v).toLocaleLowerCase().startsWith(partial)&&String(v).toLocaleLowerCase().includes(partial));
  return {start,end,items:[...starts,...contains].slice(0,limit).map(([value,detail])=>({label:String(value),insert:`${sign}${typed}:${exact}${queryValue(String(value))}`,detail}))};
}

// Decks in queries go by name when the name is unique, otherwise by ID.
export function queryDeckRef(decks,id){
  const name=decks[id]?.name;
  return name&&Object.values(decks).filter(deck=>deck.name===name).length===1?name:id;
}
export function resolveQueryDeck(decks,value,kind="study"){
  if(decks[value])return value;
  const ids=Object.entries(decks).filter(([,deck])=>deck.name===value).map(([id])=>id);
  if(ids.length===1)return ids[0];
  throw Error(ids.length?`Several ${kind} decks are named ${value}; use its ID`:`No ${kind} deck named ${value}`);
}

// The term reference shown in the card browser and deck editor (QUERY.md has the full table).
export const QUERY_HELP=[
  ["path:wiki/bio","Cards from this source file, or any file under this folder",true],
  ["group:chinese-vocab","Cards from this source rule (rule: works too)",true],
  ["template:recognition","Cards made by this template key",true],
  ["tag:oa/math","Cards with this tag or a child tag (oa/math/…, oa::math::…)",true],
  ["tag:=proof","Cards with exactly this tag",true],
  ["prop:year=2020","Source property equals a value; quote to compare text (prop:year=\"2020\")",true],
  ["prop:url","Source property is present (-prop:url: absent)",true],
  ["id:<card id>","This card",true],
  ["due:0, due:>=-3, due:<=0","Due day as of this morning, relative to today (= < <= > >=)",true],
  ["word, \"two words\"","Card text, path, tags or IDs contain this, ignoring case",false],
  ["front:word, back:word","Question or answer text contains this",false],
  ["deck:<name>","Cards in this study deck, including its children",false],
  ["is:due, is:overdue, is:new","Due today or earlier; due before today; never studied",false],
  ["is:suspended, is:error","Suspended; content error",false],
  ["due:>=2027-01-31","Due on a date, as of this morning (= < <= > >=)",false],
  ["lapses:>=4","Lifetime lapses",false],
  ["again:>=3, attempts:>5, time:>2","Again answers, attempts, minutes spent: cards reviewed in the analytics period",false],
  ["is:reviewed, is:attention, attention:leech","Reviewed in the period; flagged by review analytics",false],
  ["source:<name>, week:0","Analytics chart selections",false],
];
