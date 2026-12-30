const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {indexedDB}=require('fake-indexeddb');
const SRS=require('../browser/index.js');
const {run:runReviewer}=require('../browser/reviewer.js');
// Start a reviewer as ../../view.js does. Globals the context stands in for (Date,
// localStorage, indexedDB, ...) stay replaced until the test ends. The view context
// throws when a module reads a name no module has set yet, which catches install order.
function startReviewer(t,{dv,input,...globals}){
  for(const [name,value] of Object.entries(globals)){
    if(globalThis[name]===value)continue;
    const saved=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
    t.after(()=>{if(saved)Object.defineProperty(globalThis,name,saved);else delete globalThis[name];});
  }
  const ctx=new Proxy({},{get(target,name){if(typeof name==='string'&&!(name in target))throw Error(`ctx.${name} read before it was set`);return target[name];}});
  return runReviewer(dv,input,ctx);
}
const viewDir=require('node:path').join(__dirname,'../browser/view');
const viewSource=()=>fs.readdirSync(viewDir).filter(f=>f.endsWith('.js')).sort().map(f=>fs.readFileSync(require('node:path').join(viewDir,f),'utf8')).join('');
const timing={timezone:'America/Chicago',rollover_hour:3,day_zero:'2000-01-01'};
const now=Date.parse('2026-11-14T16:00:00Z');
const day=SRS.dayNumber(now,timing);
const options={algorithm:'FSRS-6',desired_retention:.85,maximum_interval:36500,new_cards_per_day:20,enable_fuzz:false,
  parameter_policy:'anki-25.09',learning_steps:[1,10],relearning_steps:[10],weights:[0.4,0.6,2.4,5.8,4.9,0.9,0.8,0.01,1.5,0.1,0.9,2.0,0.1,0.3,1.6,0.2,2.9,0.5,0.6]};
function manifest(){return {format_version:2,import_id:'import',timing,scheduling:{source_anki_version:'25.9.2',parameter_policy:'anki-25.09',collection:{collapseTime:1200,lastUnburied:day,newCardsIgnoreReviewLimit:false}}};}
// Study decks over test cards: Parent gathers A (group a, even cards) and B (group b, odd cards).
function studied(m,decks){
  m.study={format_version:1,profiles:{default:{settings:options}},default_profile:'default',decks:decks||{
    parent:{name:'Parent',parent_id:null,filter:{groups:[]}},
    a:{name:'Parent::A',parent_id:'parent',filter:{groups:['a']}},
    b:{name:'Parent::B',parent_id:'parent',filter:{groups:['b']}}}};
  return m;
}
const deckCounts=(cs,m,at=now,activity=[])=>{const flatten=t=>t.flatMap(n=>[n,...flatten(n.children)]);
  return Object.fromEntries(flatten(SRS.studyDeckTree(cs,states(cs),m,at,activity,new Set(),'')).map(n=>[n.id,n]));};
function state(q=0){return {state:q===0?0:q===2?2:1,queue:q,due:q===1?now-1000:now,anki_due:day,
  stability:q?5:0,difficulty:q?7:0,elapsed_days:0,scheduled_days:q?5:0,reps:q?2:0,lapses:0,learning_steps:0,
  ...(q?{last_review:now-5*86400000}: {})};}
function cards(qs){return qs.map((q,i)=>({id:`card-${i}`,group:i%2?'b':'a',queue:q,card_type:q===0?0:q===2?2:1,
  anki_due:day,due_ms:q===1?now-1000:now,baseline:state(q),active:true,supported:true}));}
const states=cs=>new Map(cs.map(c=>[c.id,{state:c.baseline}]));

test('content errors and disabled/missing templates never reduce deck counts',()=>{
  const m=studied(manifest()),cs=cards([0,0,1,2,2]);
  cs.forEach(c=>{c.content_error='Missing source';c.active=false;c.supported=false;});
  const {parent}=deckCounts(cs,m);
  assert.deepEqual([parent.new,parent.learning,parent.review,parent.errors],[2,1,2,5]);
});
test('study-deck limits on parents and children, today\'s answers and historical observations',()=>{
  const m=studied(manifest()),cs=cards([0,0,0,0,2,2,2,2]);
  m.study.decks.parent.new_limit=1;m.study.decks.a.new_limit=0;
  let counts=deckCounts(cs,m);
  assert.deepEqual([counts.parent.new,counts.a.new,counts.b.new],[1,0,1],'B inherits the parent limit; A is parked');
  delete m.study.decks.parent.new_limit;counts=deckCounts(cs,m);
  assert.deepEqual([counts.parent.new,counts.a.new,counts.b.new],[2,0,2],'studying Parent, A\'s limit holds back only A\'s cards');
  m.study.decks.parent.new_limit=1;
  const historical={kind:'historical_review',review_time_ms:now,card_id:cs[1].id,was_new:true};
  assert.equal(deckCounts(cs,m,now,[historical]).parent.new,1,'imported history is not today\'s study');
  const answered={kind:'answer',review_time_ms:now,card_id:cs[1].id,was_new:true};
  assert.equal(deckCounts(cs,m,now,[answered]).parent.new,0);
  assert.equal(deckCounts(cs,m,now+86400000,[answered]).parent.new,1,'limits reset at rollover');
});
test('learning availability, interday learning, suspended and buried rollover',()=>{
  const m=studied(manifest()),cs=cards([1,1,3,-1,-2]);
  cs[1].baseline.due=now+1200001;
  cs[4].card_type=2;
  assert.deepEqual([deckCounts(cs,m).parent].map(n=>[n.learning,n.review]),[[2,0]]);
  assert.deepEqual([deckCounts(cs,m,now+86400000).parent].map(n=>[n.learning,n.review]),[[3,1]]);
  m.study.decks.parent.review_limit=1;
  const index=new SRS.SchedulingIndex(cs,states(cs),m,[],now+86400000);
  assert.deepEqual([index.counts('parent').intraday,index.counts('parent').interday,index.counts('parent').review],[2,1,0],'interday learning uses the review limit first');
});
test('study rollover observes DST and computes due boundaries',()=>{
  assert.equal(SRS.studyDay(Date.parse('2026-11-01T08:59:00Z'),timing),'2026-10-31');
  assert.equal(SRS.studyDay(Date.parse('2026-11-01T09:00:00Z'),timing),'2026-11-01');
  assert.equal(new Date(SRS.studyDayStart(SRS.dayNumber(now,timing),timing)).toISOString(),'2026-11-14T09:00:00.000Z');
});
test('cloze, media, nested sections, arbitrary field names and unsupported filters',()=>{
  const fields={'Example Sentence':'{{c1::one::hint}} and {{c2::two}}',image:'![[media/a.png]]',yes:'yes',no:''};
  assert.equal(SRS.renderV2('{{cloze:Example Sentence}}',fields,1,false),'[hint] and two');
  assert.equal(SRS.renderV2('{{cloze:Example Sentence}}',fields,2,true),'one and two');
  assert.equal(SRS.renderV2('{{#yes}}{{^no}}{{image}}{{/no}}{{/yes}}',fields),'![[media/a.png]]');
  assert.throws(()=>SRS.renderV2('{{unknown:image}}',fields),/Unsupported/);
  assert.throws(()=>SRS.renderV2('{{Missing field}}',fields),/Missing/);
  assert.equal(SRS.transformField('image',['[[media/A.png]]','[[media/B.png]]'],{}),'![[media/A.png]]\n![[media/B.png]]');
  assert.equal(SRS.transformField('sound','[[media/audio.mp3]]',{}),'![[media/audio.mp3]]');
});
test('saved memory, trained presets, study-day elapsed time and Anki learning steps',()=>{
  const m=manifest();
  const fresh=state(0);
  assert.equal(SRS.nextStateV2({},fresh,options,m,now,2).due-now,330000);
  assert.equal(SRS.nextStateV2({},fresh,options,m,now,3).remaining_steps,1);
  const learning={...state(1),remaining_steps:1,learning_steps:1};
  assert.equal(SRS.nextStateV2({},learning,options,m,now,2).due-now,600000);
  assert.equal(SRS.nextStateV2({},learning,options,m,now,3).state,2);
  const different={...options,weights:[...options.weights]};different.weights[2]=4;
  assert.notEqual(SRS.nextStateV2({},fresh,options,m,now,3).stability,SRS.nextStateV2({},fresh,different,m,now,3).stability);
  assert.throws(()=>SRS.schedulerV2({...options,parameter_policy:null}),/unconfirmed/);
  assert.equal(SRS.effectiveSettings({},studied(m)).weights.length,19);
  assert.equal(SRS.effectiveSettings({},m).preset_id,'default');
});
test('FSRS elapsed days use Anki cutoff arithmetic across DST',()=>{
  const m=manifest(), stamp=Date.parse('2026-03-09T16:00:00Z');
  const previous={...state(2),last_review:Date.parse('2026-03-07T08:30:00Z')};
  const result=SRS.nextStateV2({},previous,options,m,stamp,3);
  assert.equal(SRS.dayNumber(stamp,timing)-SRS.dayNumber(previous.last_review,timing),3);
  assert.equal(result.elapsed_days,2);
  const expected=SRS.schedulerV2(options).next_state(previous,2,3);
  assert.equal(result.stability,expected.stability);
});
const eventId='11111111-1111-4111-8111-111111111111', device='22222222-2222-4222-8222-222222222222';
function answer(id=eventId,stamp=now){return {format_version:2,kind:'answer',id,device_id:device,card_id:'card-0',import_id:'import',parent:'import:import:card-0',review_time_ms:stamp,duration_ms:100,rating:3,was_new:true,
  scheduler_version:'ts-fsrs@5.2.3/FSRS-6',scheduler_config:options,state:{...state(1),last_review:stamp}};}
test('incremental index preserves both branches, imports do not replace answers, rebuild is deterministic',async()=>{
  const index=await SRS.ReviewIndex.open('test-index','import',timing,indexedDB);
  const known=new Set(['card-0']);
  const historical={format_version:2,kind:'historical_review',id:'anki:col:1',collection_key:'col',anki_revlog_id:'1',device_id:device,card_id:'card-0',review_time_ms:1,original_review:{id:1}};
  const baseline={format_version:2,kind:'scheduling_baseline',id:'baseline:import:card-0',import_id:'import',device_id:device,card_id:'card-0',review_time_ms:now+500,state:state(2)};
  const first=answer(),second=answer('33333333-3333-4333-8333-333333333333',now+1);
  let text=[historical,first,baseline,second].map(x=>JSON.stringify(x)+'\n').join('');
  let reads=0;
  const read=()=>{reads++;return text;};
  const descriptor=()=>[{path:'file',stat:{mtime:text.length,size:text.length}}];
  await index.sync(descriptor(),read,known);
  assert.equal((await index.latest()).get('card-0').id,second.id);
  assert.equal((await index.historyFor('card-0')).length,1);
  assert.equal((await index.activityToday(now)).length,2);
  assert.equal(await index.introducedToday(now),1);
  let result=await index.sync(descriptor(),read,known);assert.equal(result.readFiles,0);assert.equal(reads,1);
  text+=JSON.stringify(answer('44444444-4444-4444-8444-444444444444',now+2))+'\n';
  result=await index.sync(descriptor(),read,known);assert.equal(result.parsed,1);
  await assert.rejects(()=>index.ingest([{...first,rating:4}],known),/Conflicting/);
  await index.clear();await index.sync(descriptor(),read,known);
  assert.equal((await index.latest()).get('card-0').review_time_ms,now+2);
  await index.sync([],read,known);assert.equal((await index.latest()).size,0);
  index.close();
});
test('monthly writer uses UTC month and rotates at 32 MiB',async()=>{
  const files=new Map();
  const store={list:async()=>[...files.keys()].map(path=>({path})),read:async p=>files.get(p)??null,
    create:async(p,t)=>files.set(p,t),append:async(p,t)=>files.set(p,files.get(p)+t)};
  const first=answer(eventId,Date.parse('2026-11-01T00:00:00Z'));
  const path=await SRS.appendReview(store,'reviews',first);
  assert.match(path,/-2026-11.jsonl$/);
  files.set(path,' '.repeat(32*1024*1024-2)+'\n');
  const next=await SRS.appendReview(store,'reviews',answer('33333333-3333-4333-8333-333333333333',first.review_time_ms));
  assert.match(next,/-2026-11-002.jsonl$/);
});
test('named devices write readable logs while UUID device records remain valid',async()=>{
  const files=new Map();
  const store={read:async p=>files.get(p)??null,create:async(p,t)=>files.set(p,t),append:async(p,t)=>files.set(p,files.get(p)+t)};
  for(const name of ['computer','android']) {
    const event={...answer(),device_id:name};
    SRS.validateEvent(event,'import');
    assert.equal(await SRS.appendReview(store,'reviews',event),`reviews/${name}-2026-11.jsonl`);
  }
  SRS.validateEvent(answer(),'import');
  assert.throws(()=>SRS.validateEvent({...answer(),device_id:'../other'},'import'),/Invalid/);
});
test('scheduler archives deduplicate effective settings by canonical hash and never overwrite files',async()=>{
  const files=new Map();let creates=0;
  const store={read:async p=>files.get(p)??null,create:async(p,t)=>{creates++;files.set(p,t);}};
  const id=await SRS.saveSchedulerConfig(store,'configs',options);
  const path=`configs/${id}.json`, bytes=files.get(path);
  const reordered=Object.fromEntries(Object.entries(options).reverse());
  assert.equal(await SRS.saveSchedulerConfig(store,'configs',{...reordered,new_cards_per_day:99,preset_id:'other'}),id);
  assert.equal(creates,1);assert.equal(files.size,1);assert.equal(files.get(path),bytes);
  const saved=await SRS.verifySchedulerConfig(id,bytes);
  assert.deepEqual(saved.settings.weights,options.weights);
  assert.equal(saved.settings.parameter_policy,options.parameter_policy);
  assert.ok(!('new_cards_per_day' in saved.settings));assert.ok(!('preset_id' in saved.settings));
  const changed=await SRS.saveSchedulerConfig(store,'configs',{...options,desired_retention:.9});
  assert.notEqual(changed,id);assert.equal(files.get(path),bytes);
  const weights=[...options.weights];weights[0]+=.01;
  assert.notEqual(await SRS.saveSchedulerConfig(store,'configs',{...options,weights}),id);
  await assert.rejects(()=>SRS.saveSchedulerConfig(store,'configs',options,'unknown scheduler'),/Unsupported scheduler version/);
  files.set(path,JSON.stringify({...saved,settings:{...saved.settings,desired_retention:.95}}));
  const corrupt=files.get(path);
  await assert.rejects(()=>SRS.saveSchedulerConfig(store,'configs',options),/hash mismatch/);
  assert.equal(files.get(path),corrupt);
  await assert.rejects(()=>SRS.verifySchedulerConfig(id,null),/Missing scheduler configuration/);
  await assert.rejects(()=>SRS.verifySchedulerConfig(id,'{'),/Malformed scheduler configuration/);
  // A concurrent writer may create the identical immutable file first.
  const raced=new Map();
  const racingStore={read:async p=>raced.get(p)??null,create:async(p,t)=>{raced.set(p,t);throw Error('Already exists');}};
  assert.equal(await SRS.saveSchedulerConfig(racingStore,'configs',options),id);
});
test('hashed scheduler references coexist with inline reviews and validate before indexing or checkpointing',async()=>{
  const files=new Map(), store={read:async p=>files.get(p)??null,create:async(p,t)=>files.set(p,t)};
  const id=await SRS.saveSchedulerConfig(store,'configs',options);
  const indexed=await SRS.ReviewIndex.open(`config-refs-${crypto.randomUUID()}`,'import',timing,indexedDB);
  const known=new Set(['card-0']);
  const ref=(eventId,stamp,configId=id)=>{
    const {scheduler_config,scheduler_version,...event}=answer(eventId,stamp);
    return {...event,scheduler_config_id:configId};
  };
  const first=ref('33333333-3333-4333-8333-333333333333',now);
  SRS.validateEvent(first,'import');
  assert.throws(()=>SRS.validateEvent({...first,scheduler_config:options},'import'),/reference/);
  assert.throws(()=>SRS.validateEvent({...first,scheduler_version:'anything'},'import'),/reference/);
  assert.throws(()=>SRS.validateEvent({...first,scheduler_config_id:'../config'},'import'),/reference/);
  assert.throws(()=>SRS.validateEvent({...first,scheduler_config_id:[id]},'import'),/reference/);
  assert.throws(()=>SRS.validateEvent({...first,format_version:1},'import'),/reference/);
  let text=JSON.stringify(first)+'\n';
  const descriptors=()=>[{path:'reviews/computer-2026-11.jsonl',stat:{mtime:text.length,size:text.length}}];
  await assert.rejects(()=>indexed.sync(descriptors(),()=>text,known,{readSchedulerConfig:()=>null}),/Missing scheduler configuration/);
  assert.equal((await indexed.latest()).size,0);
  assert.equal(await indexed.get('files',descriptors()[0].path),undefined,'missing configs leave the file uncheckpointed');
  await assert.rejects(()=>indexed.sync(descriptors(),()=>text,known,{readSchedulerConfig:()=>JSON.stringify({})}),/hash mismatch/);
  await assert.rejects(()=>indexed.ingest([first],known),/configuration reader/);
  const legacy={...answer(),format_version:1};delete legacy.kind;
  const events=[legacy,...Array.from({length:501},(_,i)=>ref(`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,now+i+1))];
  text=events.map(e=>JSON.stringify(e)+'\n').join('');
  let configReads=0;
  const readSchedulerConfig=id=>{configReads++;return files.get(`configs/${id}.json`)??null;};
  await indexed.sync(descriptors(),()=>text,known,{readSchedulerConfig});
  assert.equal(configReads,1,'one config read across multiple ingest batches');
  const winner=(await indexed.latest()).get('card-0');
  assert.equal(winner.scheduler_config_id,id);assert.ok(!('scheduler_config' in winner));
  assert.equal(winner.review_time_ms,now+501);
  assert.equal((await indexed.activityToday(now)).length,502);
  assert.equal((await indexed.sync(descriptors(),()=>{throw Error('Unchanged log read');},known,{readSchedulerConfig})).parsed,0);
  assert.equal(configReads,1);
  await indexed.clear();await indexed.sync(descriptors(),()=>text,known,{readSchedulerConfig});
  assert.deepEqual((await indexed.latest()).get('card-0'),winner);
  indexed.close();
});
test('card settings merge per field across offline branches, resets and index rebuilds without study activity',async()=>{
  const name=`settings-${crypto.randomUUID()}`, index=await SRS.ReviewIndex.open(name,'import',timing,indexedDB);
  const setting=(id,time_ms,changes)=>({format_version:2,kind:'card_settings',id,device_id:'android',card_id:'card-0',time_ms,changes});
  const first=setting(eventId,now,{suspended:true,tags:['first']});
  const tags=setting('33333333-3333-4333-8333-333333333333',now+1,{tags:['focused']});
  const restore=setting('44444444-4444-4444-8444-444444444444',now+2,{suspended:false});
  await index.ingest([restore,tags,first],new Set(['card-0']));
  assert.deepEqual((await index.cardSettings()).get('card-0'),{suspended:false,tags:['focused']});
  const reset=setting('55555555-5555-4555-8555-555555555555',now+3,{tags:null});
  await index.ingest([reset,first],new Set(['card-0']));
  assert.deepEqual((await index.cardSettings()).get('card-0'),{suspended:false});
  // A timestamp tie uses the event ID, independently for each field.
  const tied=setting('66666666-6666-4666-8666-666666666666',now+2,{suspended:true});
  await index.ingest([tied],new Set(['card-0']));
  const expected={suspended:true};
  assert.deepEqual((await index.cardSettings()).get('card-0'),expected);
  assert.equal((await index.latest()).size,0);
  assert.equal((await index.activityToday(now)).length,0);
  assert.equal(await index.introducedToday(now),0);
  const files=new Map(),store={read:async p=>files.get(p)??null,create:async(p,t)=>files.set(p,t),append:async(p,t)=>files.set(p,files.get(p)+t)};
  for(const event of [first,tags,restore,reset,tied])assert.equal(await SRS.appendReview(store,'reviews',event),'reviews/android-2026-11.jsonl');
  const descriptors=[...files].map(([path,text])=>({path,stat:{mtime:1,size:text.length}}));
  await index.clear();
  await index.sync(descriptors,f=>files.get(f.path),new Set(['card-0']));
  assert.deepEqual((await index.cardSettings()).get('card-0'),expected);
  assert.equal((await index.sync(descriptors,()=>{throw Error('Unchanged log read');},new Set(['card-0']))).parsed,0);
  index.close();
  const reopened=await SRS.ReviewIndex.open(name,'changed-baseline',timing,indexedDB);
  await reopened.sync(descriptors,f=>files.get(f.path),new Set(['card-0']));
  assert.deepEqual((await reopened.cardSettings()).get('card-0'),expected,'settings survive a changed import identity');
  reopened.close();
  for(const changes of [{suspended:'yes'},{tags:['x','x']},{tags:['']},{unrecognized:true},{}])
    assert.throws(()=>SRS.validateEvent(setting(eventId,now,changes),'import'));
});
test('suspension applies to individual card UIDs and restores native suspended cards without changing saved state',()=>{
  const m=manifest(),cs=cards([0,2,-1]);
  cs[0].note_uid=cs[1].note_uid='same-note';
  cs[0].card_settings={suspended:true};
  cs[2].card_type=2;cs[2].baseline.state=2;
  const saved=JSON.stringify(cs.map(c=>c.baseline));
  let queue=SRS.reviewQueueV2(cs,states(cs),[],m,now);
  assert.deepEqual(queue.cards.map(c=>c.id),['card-1']);
  cs[2].card_settings={suspended:false};
  queue=SRS.reviewQueueV2(cs,states(cs),[],m,now);
  assert.deepEqual(new Set(queue.cards.map(c=>c.id)),new Set(['card-1','card-2']));
  assert.equal(JSON.stringify(cs.map(c=>c.baseline)),saved);
  cs[2].card_settings={};
  assert.equal(SRS.cardSuspended(cs[2],states(cs).get(cs[2].id)),true);
});
test('adding card settings upgrades the local database without rebuilding historical log checkpoints',async()=>{
  const name=`upgrade-${crypto.randomUUID()}`;
  const old=await new Promise((resolve,reject)=>{
    const opening=indexedDB.open(name,2);
    opening.onupgradeneeded=()=>{
      const db=opening.result;
      for(const store of ['meta','files','seen','latest','baselines'])db.createObjectStore(store);
      db.createObjectStore('observations',{keyPath:'id'}).createIndex('card_id','card_id');
      db.createObjectStore('activity',{keyPath:'id'}).createIndex('day','day');
      db.createObjectStore('introduced',{keyPath:['day','card_id']}).createIndex('day','day');
    };
    opening.onsuccess=()=>resolve(opening.result);opening.onerror=()=>reject(opening.error);
  });
  await new Promise((resolve,reject)=>{
    const tx=old.transaction(['meta','files','latest'],'readwrite');
    tx.objectStore('meta').put('import','import');tx.objectStore('meta').put(2,'schema');
    tx.objectStore('files').put({mtime:1,size:100},'historical-log');
    tx.objectStore('latest').put(answer(),'card-0');
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });old.close();
  const upgraded=await SRS.ReviewIndex.open(name,'import',timing,indexedDB);
  assert.equal((await upgraded.get('files','historical-log')).size,100);
  assert.equal((await upgraded.latest()).get('card-0').id,eventId);
  assert.equal((await upgraded.cardSettings()).size,0);
  upgraded.close();
});
test('reviewer scopes content errors, reuses resolved content, and Bury writes nothing; live edits preserve identity',async t=>{
  class Element {
    addEventListener(){}
    showModal(){this.open=true;}
    close(){this.open=false;}
    remove(){this.removed=true;}
    constructor(tag='div',options={}) {this.style={setProperty(){}};this.tag=tag;this.children=[];this.textContent=options.text||'';this.value=options.value||'';this.type=options.type;this.attr=options.attr||{};this.className=options.cls||'';}
    createEl(tag,options){const e=new Element(tag,options);this.children.push(e);return e;}
    setAttribute(key,value){this.attr[key]=value;}
    createDiv(options){return this.createEl('div',options);}
    createSpan(options){return this.createEl('span',options);}
    appendChild(e){this.children.push(e);return e;}
    empty(){this.children=[];this.textContent='';}
    querySelectorAll(tag){return this.children.flatMap(e=>[...(e.tag===tag?[e]:[]),...e.querySelectorAll(tag)]);}
  }
  const root=new Element(), files=new Map(), cleanups=[];
  const m=manifest(), cs=cards([0,0,0]);m.partition_count=1;m.revision='r';
  delete cs[1].baseline; // Exercise lazy initialization through the scheduler adapter.
  const config={format_version:1,scheduler:options,groups:{test:{templates:[{key:'recognition',enabled:true,required_fields:['word','definition'],front:'{{word}}',back:'{{definition}}'}]}}};
  cs.forEach((c,i)=>Object.assign(c,{group:'test',note_uid:`anki:${i+1}`,template_key:'recognition',
    source:{candidates:['vocab.csv'],kind:'csv',fields:[{anki:'word',source:'word',transform:'text'},{anki:'definition',source:'definition',transform:'text'}]}}));
  const put=(path,text)=>files.set(path,{path,extension:path.split('.').at(-1),text,stat:{mtime:Date.now()+files.size,size:text.length}});
  let cardPath='srs/data/imports/r/cards-00000.json';
  put('srs/data/manifest.json',JSON.stringify(m));put(cardPath,JSON.stringify(cs));
  const liveStudy=studyConfiguration(m);
  liveStudy.decks.a.filter={card_ids:['card-0']};liveStudy.decks.b.filter={card_ids:['card-1']};
  liveStudy.decks.other={name:'Other',parent_id:null,filter:{card_ids:['card-2']}};
  const putConfig=()=>{
    put('srs/config/sources.json',JSON.stringify({format_version:1,rules:{test:{sources:['vocab.csv'],fields:cs[0].source.fields.map(({anki,...f})=>({...f,name:anki}))}}}));
    put('srs/config/cards.json',JSON.stringify({format_version:1,groups:config.groups,rules:{test:{templates:['recognition'],profile:'main'}}}));
    put('srs/config/decks.json',JSON.stringify({format_version:1,decks:liveStudy.decks}));
    put('srs/config/profile-rules.json',JSON.stringify({format_version:1,rules:liveStudy.profile_rules}));
    const profileDocs=SRS.splitProfiles(liveStudy.profiles,'main');
    put('srs/config/profiles.json',JSON.stringify(profileDocs.profiles));put('srs/data/weights.json',JSON.stringify(profileDocs.weights));
  };
  putConfig();
  put('vocab.csv','anki_note_id,word,definition\n1,broken,\n2,ready,answer\n');
  let scans=0;const reads=[];const listeners=new Map();
  const vaultName=`test-ui-${crypto.randomUUID()}`;
  const vault={getName:()=>vaultName,getFiles:()=>{scans++;return [...files.values()].filter(f=>f.stat);},getAbstractFileByPath:p=>files.get(p),read:async f=>{reads.push(f.path);return f.text;},
    create:async(p,t)=>put(p,t),modify:async(f,t)=>put(f.path,t),createFolder:async p=>files.set(p,{path:p}),append:async(f,t)=>{f.text+=t;f.stat.mtime++;f.stat.size=f.text.length;},on:(name,fn)=>{listeners.set(name,fn);return ()=>{};}};
  const component={register:f=>cleanups.push(f),registerEvent:()=>{},registerInterval:()=>{}};
  class FixedDate extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  const context={dv:{app:{vault,metadataCache:{getFileCache:()=>({}),on:()=>()=>{}},workspace:{openLinkText:()=>{}}},component,container:root,
    el:(tag,text,{container})=>container.createEl(tag,{text})},input:{root:'srs'},localStorage:{getItem:()=>device,setItem:()=>{}},
    indexedDB,crypto,TextEncoder,console,Date:FixedDate,setTimeout,clearTimeout,setInterval:()=>0};
  startReviewer(t,{...context,confirm:()=>true});
  const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
  const button=text=>root.querySelectorAll('button').find(b=>b.textContent===text);
  for(let i=0;i<100&&!button('Review');i++)await tick();
  assert.ok(button('Review'),'default deck homepage appears');
  {
  const copies=new Map(), folders=new Set();
  const paths=()=>[...files.keys(),...copies.keys()];
  const adapter=vault.adapter={
    list:async p=>{
      const children=paths().filter(k=>k.startsWith(p+'/'));
      const direct=children.filter(k=>!k.slice(p.length+1).includes('/'));
      return {files:direct,folders:[...new Set(children.filter(k=>!direct.includes(k)).map(k=>k.slice(0,k.indexOf('/',p.length+1))))]};
    },
    stat:async p=>({type:'file',...(copies.has(p)?{size:copies.get(p).byteLength}:files.get(p).stat)}),
    exists:async p=>folders.has(p)||copies.has(p),mkdir:async p=>folders.add(p),
    rename:async(a,b)=>{copies.set(b,copies.get(a));copies.delete(a);},
    remove:async p=>copies.delete(p),
    rmdir:async p=>{
      for(const entries of [folders,copies])for(const k of entries.keys())if(k===p||k.startsWith(p+'/'))entries.delete(k);
    },
    readBinary:async p=>copies.get(p)??new TextEncoder().encode(files.get(p).text).buffer,
    writeBinary:async(p,b)=>copies.set(p,b.slice(0)),write:async(p,t)=>copies.set(p,t)
  };
  const history='srs/data/reviews/anki-2020-01.jsonl';
  put(history,JSON.stringify(answer()));
  const manager=root.querySelectorAll('div').find(e=>e.className==='srs-backups');
  assert.equal(manager.hidden,true);
  await button('Backup manager').onclick();
  assert.equal(manager.hidden,false);
  const reviewer=root.querySelectorAll('div').find(e=>e.className==='ankobs-srs');
  assert.equal(reviewer.attr['data-backups'],'true');
  const backup=button('Backup');
  for(const label of ['Backup','Full backup']){
    assert.deepEqual(root.querySelectorAll('button').filter(b=>b.textContent===label),[button(label)]);
    assert.ok(manager.querySelectorAll('button').includes(button(label)));
  }
  await backup.onclick();
  const archives=()=>[...copies.keys()].filter(k=>k.endsWith('.zip'));
  assert.equal(copies.size,1);
  assert.ok(manager.querySelectorAll('div').some(e=>e.textContent.includes('Full backup saved')));
  const path=archives()[0];
  assert.match(path,/^srs\/\.backups\/srs-full-2026-11-14T16-00-00\.000Z-[a-f0-9]{16}-[a-f0-9]{16}\.zip$/);
  const zip=Buffer.from(copies.get(path));
  function unpack(zip){
  const extracted=new Map();
  let pos=0;
  while(zip.readUInt32LE(pos)===0x04034b50){
    const size=zip.readUInt32LE(pos+18),nameLength=zip.readUInt16LE(pos+26);
    const key=zip.toString('utf8',pos+30,pos+30+nameLength);
    pos+=30+nameLength+zip.readUInt16LE(pos+28);
    extracted.set(key,require('node:zlib').inflateRawSync(zip.subarray(pos,pos+size)).toString());
    pos+=size;
  }
  assert.equal(zip.readUInt32LE(pos),0x02014b50);
  assert.equal(zip.readUInt32LE(zip.length-22),0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length-12),extracted.size);
  return extracted;
  }
  const extracted=unpack(zip);
  for(const [key,file] of files)if(key.startsWith('srs/'))
    assert.equal(extracted.get(key.slice(4)),file.text);
  assert.equal(extracted.size,files.size,'excludes external CSV and adds one completion marker');
  assert.equal(JSON.parse(extracted.get('complete.json')).created,new Date(now).toISOString());
  const write=adapter.writeBinary;
  adapter.writeBinary=async(p,b)=>{await write(p,b);new Uint8Array(copies.get(p))[0]^=1;};
  await backup.onclick();
  assert.equal(copies.size,1);
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent.includes('verification failed')));
  adapter.writeBinary=async(p,b)=>{await write(p,b);files.get(cardPath).stat.mtime++;};
  await backup.onclick();
  assert.equal(copies.size,1);
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent.includes('changed during backup')));
  assert.equal(backup.disabled,false);
  adapter.writeBinary=write;
  await backup.onclick();
  assert.equal(archives().length,2);
  assert.deepEqual(Buffer.from(copies.get(path)),zip);
  const increment=archives()[1];
  assert.ok(increment.startsWith(path.slice(0,-4)+'-inc-'));
  const delta=unpack(Buffer.from(copies.get(increment)));
  assert.equal(delta.has(history.slice(4)),false);
  assert.equal(delta.get(cardPath.slice(4)),files.get(cardPath).text);
  assert.equal(JSON.parse(delta.get('complete.json')).base,path.split('/').pop());
  const rows=manager.querySelectorAll('div').filter(e=>e.className==='srs-backup-row');
  assert.equal(rows.length,2);
  for(const row of rows){
    assert.deepEqual(row.children.map(e=>e.className),['srs-backup-details','srs-backup-actions']);
    assert.deepEqual(row.children[1].children.map(e=>e.textContent),['Verify','Restore','Delete']);
  }
  const verifyButtons=root.querySelectorAll('button').filter(b=>b.textContent==='Verify');
  assert.equal(verifyButtons.length,2);
  for(const verify of verifyButtons)await verify.onclick();
  assert.equal(root.querySelectorAll('div').filter(e=>e.textContent.startsWith('Verified ')).length,2);
  assert.ok(root.querySelectorAll('button').some(b=>b.textContent==='Delete'&&b.disabled));
  const restoreRequest=button('Restore').onclick();
  for(let i=0;i<100&&!button('Restore backup');i++)await tick();
  const preview=root.querySelectorAll('dialog').find(d=>d.open);
  assert.ok(preview);
  assert.ok(preview.querySelectorAll('p').some(p=>p.textContent.includes('3 cards')));
  preview.querySelectorAll('button').find(b=>b.textContent==='Cancel').onclick();
  await restoreRequest;
  assert.equal(copies.size,2);
  const deleteRequest=root.querySelectorAll('button').find(b=>b.textContent==='Delete'&&!b.disabled).onclick();
  for(let i=0;i<20&&!button('Delete backup');i++)await tick();
  const dialog=root.querySelectorAll('dialog').find(d=>d.open);
  assert.ok(dialog);
  dialog.querySelectorAll('button').find(b=>b.textContent==='Cancel').onclick();
  await deleteRequest;
  assert.equal(archives().length,2);
  copies.delete(increment);
  await backup.onclick();
  assert.ok(archives()[1].startsWith(path.slice(0,-4)+'-inc-'));
  new Uint8Array(copies.get(path))[0]^=1;
  await backup.onclick();
  assert.equal(archives().length,3);
  assert.ok(!archives()[2].includes('-inc-'));
  put(history,'modified');
  await backup.onclick();
  assert.equal(unpack(Buffer.from(copies.get(archives()[3]))).get(history.slice(4)),'modified');
  files.get(history).stat.mtime++;
  await button('Full backup').onclick();
  assert.equal(archives().length,5);
  assert.ok(!archives()[4].includes('-inc-'));
  assert.ok(!manager.querySelectorAll('button').some(b=>b.textContent==='Close'));
  assert.equal(button('Decks').attr['aria-pressed'],'false');
  button('Decks').onclick();
  assert.equal(manager.hidden,true);
  assert.equal(reviewer.attr['data-backups'],'false');
  for(let i=0;i<100&&!button('New deck');i++)await tick();
  files.delete(history);
  }

  assert.equal(reads.filter(p=>p==='vocab.csv').length,0,'homepage does not read or render source content');
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent.includes('3 unchecked')));
  for(const cleanup of cleanups.splice(0))cleanup();root.empty();
  startReviewer(t,context);
  for(let i=0;i<100&&!button('Review');i++)await tick();
  button('Performance details').onclick();
  const restored=JSON.parse(root.querySelectorAll('div').find(e=>e.textContent.startsWith('{"fileReads"')).textContent.split(' · ')[0]);
  assert.equal(restored.sessionRestores,1,'reopening transfers the prepared runtime');
  assert.equal(restored.schedulingBuilds,0,'reopening does not rebuild scheduling');
  assert.equal(restored.cardPreparations,0,'reopening does not prepare the catalog');
  assert.equal(restored.sourceReads,0,'reopening does not reread source metadata');

  const beforeUnrelated=reads.length;
  listeners.get('modify')({path:'unrelated.md'});await tick();
  assert.equal(reads.length,beforeUnrelated,'unrelated edits cause no data reads');
  const deckDetails=name=>root.querySelectorAll('details').find(e=>e.children[0]?.attr?.['aria-label']===name);
  const hasCards=name=>deckDetails(name).children[0].querySelectorAll('span').some(s=>/^srs-(new|learning|review)\b/.test(s.className)&&Number(s.textContent)>0);
  assert.equal(deckDetails('Parent').open,['Parent::A','Parent::B'].some(hasCards),'a deck opens by default while a subdeck has cards left today');
  assert.ok(!deckDetails('Other').open,'decks without subdecks stay closed');
  button('Expand all').onclick();
  assert.ok(deckDetails('Parent').open,'expand all opens decks with subdecks');
  button('Collapse all').onclick();
  assert.ok(!root.querySelectorAll('details').some(e=>e.className==='srs-deck'&&e.open),'collapse all overrides the default');
  const deckSearch=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Find a deck');
  deckSearch.value='Parent::A';deckSearch.oninput();
  assert.ok(!root.querySelectorAll('summary').some(e=>e.attr['aria-label']==='Other'));
  assert.ok(root.querySelectorAll('summary').some(e=>e.attr['aria-label']==='Parent'));
  assert.ok(root.querySelectorAll('summary').some(e=>e.attr['aria-label']==='Parent::A'));
  assert.ok(root.querySelectorAll('details').some(e=>e.open),'search expands matching ancestors');
  deckSearch.value='nonexistent';deckSearch.oninput();
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==='No decks match. Try another name.'));
  button('Collapse all').onclick();
  const browse=root.querySelectorAll('button').find(e=>e.attr['aria-label']==='Browse cards in Parent');
  const scansBeforeBrowse=scans,readsBeforeBrowse=reads.length;
  browse.onclick({preventDefault(){}});
  for(let i=0;i<100&&!root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Search cards');i++)await tick();
  const answers=()=>root.querySelectorAll('div').filter(e=>e.className.startsWith('srs-row-answer'));
  for(let i=0;i<100&&!answers().some(e=>e.textContent);i++)await tick();
  assert.equal(scans-scansBeforeBrowse,1,'visible rows locate their source lazily');
  assert.deepEqual(reads.slice(readsBeforeBrowse),['vocab.csv'],'visible rows read only their source');
  const rowEls=()=>root.querySelectorAll('div').filter(e=>e.className.startsWith('srs-card-row'));
  const sides=row=>row.children[1].querySelectorAll('div').filter(e=>e.className==='srs-row-side').map(e=>e.children.map(c=>c.textContent).join(''));
  assert.equal(rowEls()[0].children[1].textContent,'Content error: Missing required field: definition');
  assert.deepEqual(sides(rowEls()[1]),['ready','answer'],'rows render each card\'s question and answer without a click');
  const cardList=root.querySelectorAll('div').find(e=>e.className==='srs-card-list');
  const pressed=()=>root.querySelectorAll('div').filter(e=>e.className.startsWith('srs-card-row')).map(e=>e.children[0].attr['aria-pressed']);
  cardList.onkeydown({key:'ArrowDown',preventDefault(){}});for(let i=0;i<10;i++)await tick();
  assert.deepEqual(pressed(),['true','false'],'Down selects the first row');
  cardList.onkeydown({key:'ArrowDown',preventDefault(){}});for(let i=0;i<10;i++)await tick();
  assert.deepEqual(pressed(),['false','true'],'Down moves to the next row');
  assert.ok(root.querySelectorAll('h4').some(e=>e.textContent==='answer'),'the preview follows the selection, titled by its answer');
  cardList.onkeydown({key:'ArrowUp',preventDefault(){}});for(let i=0;i<10;i++)await tick();
  assert.deepEqual(pressed(),['true','false'],'Up moves back');
  rowEls()[1].onclick();for(let i=0;i<10;i++)await tick();
  assert.deepEqual(pressed(),['false','true'],'clicking anywhere on a row selects it');
  assert.equal(root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Search cards').value,'deck:Parent','browsing a deck starts from a deck: query');
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='2 matching cards'));
  button('Decks').onclick();
  for(let i=0;i<100&&!button('Review');i++)await tick();
  const scansAtHome=scans;const readsAtHome=reads.length;
  // Other sorts before Parent, so open the Parent root explicitly.
  root.querySelectorAll('button').filter(b=>b.textContent==='Review')[1].onclick({preventDefault(){}});
  for(let i=0;i<100&&!button('Rating unavailable');i++)await tick();
  assert.ok(button('Rating unavailable'),'missing fields remain accessible');
  assert.equal(scans-scansAtHome,0,'the browser already located the source');
  assert.deepEqual(reads.slice(readsAtHome),[],'deck opening reuses content the browser rendered');
  assert.ok(root.querySelectorAll('span').some(e=>e.textContent===' · 1 content errors'));
  assert.ok(root.querySelectorAll('summary').some(e=>e.textContent==='Inspect 1 content errors'));
  assert.ok(!root.querySelectorAll('span').some(e=>e.textContent===' · 2 content errors'));
  const scansBeforeBury=scans;
  button('Bury').onclick();
  for(let i=0;i<100&&!button('Show answer');i++)await tick();
  assert.ok(button('Show answer'));
  assert.equal(scans-scansBeforeBury,0,'burying reuses source and review snapshots');
  const warmReads=reads.length;
  button('Performance details').onclick();
  assert.equal(reads.length,warmReads,'performance inspection performs no file reads');
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent.includes('Render selected card')));
  assert.equal([...files.keys()].filter(p=>p.endsWith('.jsonl')).length,0);
  const priorIds=JSON.parse(files.get(cardPath).text).map(c=>c.id);
  config.groups.test.templates[0].front='Edited {{word}}';putConfig();
  button('Reload reviewer').onclick();await tick();
  for(let i=0;i<100&&!button('Show answer');i++)await tick();
  button('Show answer').onclick();
  const rate=root.querySelectorAll('button').find(b=>b.textContent.startsWith('Good ('));
  assert.ok(rate);
  const performanceCounts=()=>{button('Performance details').onclick();const notice=root.querySelectorAll('div').find(e=>e.textContent.startsWith('{"fileReads"'));return JSON.parse(notice.textContent.split(' · ')[0]);};
  const beforeAnswer=performanceCounts();await rate.onclick();
  assert.ok(root.querySelectorAll('span').some(e=>e.textContent==='Saved: Good'));
  assert.ok(button('Undo'));
  const afterAnswer=performanceCounts();
  assert.equal(afterAnswer.schedulingBuilds,beforeAnswer.schedulingBuilds,'answer updates the existing scheduling index');
  assert.equal(afterAnswer.cardPreparations,beforeAnswer.cardPreparations,'answer does not prepare the catalog again');
  assert.equal(afterAnswer.scheduling.catalogCards,beforeAnswer.scheduling.catalogCards,'answer does not scan catalog cards');
  assert.deepEqual(JSON.parse(files.get(cardPath).text).map(c=>c.id),priorIds);
  const logs=[...files.values()].filter(f=>f.path.endsWith('.jsonl'));
  assert.equal(logs.length,1);const event=JSON.parse(logs[0].text);
  assert.match(logs[0].path,/\/computer-2026-11.jsonl$/);assert.equal(event.device_id,'computer');
  assert.equal(event.card_id,'card-1');assert.equal(event.kind,'answer');
  const adapter=SRS.createScheduler(SRS.effectiveSettings(cs[1],SRS.studyRuntimeManifest(m,liveStudy)));
  const initial=adapter.initialize({card:cs[1],history:[],now});
  assert.deepEqual(event.state,adapter.nextState({card:cs[1],state:initial,manifest:m,now,rating:3}));
  assert.match(event.scheduler_config_id,/^[0-9a-f]{64}$/);
  assert.ok(!('scheduler_config' in event));assert.ok(!('scheduler_version' in event));
  const savedConfig=JSON.parse(files.get(`srs/data/scheduler-configs/${event.scheduler_config_id}.json`).text);
  assert.deepEqual(savedConfig.settings.weights,options.weights);
  assert.equal(savedConfig.scheduler_version,'ts-fsrs@5.2.3/FSRS-6');
  assert.ok(!('preset_id' in savedConfig.settings));assert.ok(!('new_cards_per_day' in savedConfig.settings));
  assert.equal(button('Undo review').disabled,false);
  const beforeUndo=performanceCounts();
  await button('Undo').onclick();
  assert.equal(performanceCounts().cardPreparations,beforeUndo.cardPreparations,'undo retracts the answer without rebuilding the review index');
  assert.ok(!root.querySelectorAll('span').some(e=>e.textContent==='Saved: Good'));
  assert.equal(files.get(logs[0].path).text,'','undo removes the answer rather than introducing a training observation');
  assert.ok(button('Show answer'),'undone card is available again');
  assert.equal(button('Undo review').disabled,true);
  assert.deepEqual(JSON.parse(files.get(cardPath).text).map(c=>c.id),priorIds);
  button('Show answer').onclick();
  await root.querySelectorAll('button').find(b=>b.textContent.startsWith('Good (')).onclick();
  logs[0]=files.get(logs[0].path);
  const beforeRemote=performanceCounts();
  const remote={...event,id:'99999999-9999-4999-8999-999999999999',card_id:'card-0',review_time_ms:now+1,state:{...event.state,last_review:now+1},parent:`import:import:card-0`};
  logs[0].text+=JSON.stringify(remote)+'\n';logs[0].stat.mtime++;logs[0].stat.size=logs[0].text.length;
  listeners.get('modify')(logs[0]);await new Promise(resolve=>setTimeout(resolve,450));
  const afterRemote=performanceCounts();
  assert.equal(afterRemote.schedulingBuilds,beforeRemote.schedulingBuilds,'remote answers update the existing scheduling index');
  assert.equal(afterRemote.cardPreparations,beforeRemote.cardPreparations,'remote answers do not prepare catalog metadata');
  const logBeforeRefusedUndo=logs[0].text;
  await button('Undo review').onclick();
  assert.equal(logs[0].text,logBeforeRefusedUndo,'undo preserves a log with a subsequent event');
  assert.equal(button('Undo review').disabled,true,'a refused undo drops older answers too, since they are no longer at the end of the log');
  const liveHost=root.children[0],restoresBefore=performanceCounts().sessionRestores;root.empty();
  startReviewer(t,context);
  assert.deepEqual(root.children,[liveHost],'a Dataview re-run on the same component reattaches the live reviewer');
  assert.equal(performanceCounts().sessionRestores,restoresBefore,'reattaching does not reload the runtime');
  button('Analytics').onclick();
  for(let i=0;i<200&&!root.querySelectorAll('h2').some(e=>e.textContent==='Review analytics');i++)await tick();
  assert.ok(root.querySelectorAll('h2').some(e=>e.textContent==='Review analytics'),JSON.stringify(root.querySelectorAll('div').map(e=>e.textContent).filter(Boolean)));
  assert.ok(root.querySelectorAll('h3').some(e=>e.textContent==='Again answers per card'));
  button('Browse analyzed cards').onclick();
  for(let i=0;i<100&&!root.querySelectorAll('input').length;i++)await tick();
  assert.ok(root.querySelectorAll('div').some(e=>/matching cards/.test(e.textContent)));
  button('Cards').onclick();
  for(let i=0;i<100&&!root.querySelectorAll('input').length;i++)await tick();
  const searchBox=root.querySelectorAll('input').find(e=>e.type==='search');
  assert.ok(searchBox,JSON.stringify(root.querySelectorAll("div").map(e=>e.textContent).filter(Boolean)));
  assert.equal(searchBox.value,'is:reviewed','analytics links open as queries');
  searchBox.value='ready';searchBox.oninput();
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='1 matching cards'));
  await button('answer').onclick();
  assert.ok(root.querySelectorAll('h5').some(e=>e.textContent==='Question'));
  assert.ok(root.querySelectorAll('h5').some(e=>e.textContent==='Answer'));
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='answer'),'editor shows the answer preview');
  const suspendedBox=()=>root.querySelectorAll('label').find(e=>e.textContent==='Suspended ').querySelectorAll('input')[0];
  let checkbox=suspendedBox();
  const tagsInput=root.querySelectorAll('input').find(e=>e.type==='text');
  checkbox.checked=true;checkbox.onchange();tagsInput.value='focused, focused, hard';tagsInput.oninput();
  button('Decks').onclick();
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent.includes('You have unsaved changes')));
  assert.ok(button('Save card settings'),'navigation preserves the unsaved editor');
  await button('Save card settings').onclick();
  let events=logs[0].text.trim().split('\n').map(JSON.parse);
  assert.equal(events.length,3);assert.equal(events[2].kind,'card_settings');
  assert.equal(events[2].card_id,'card-1');assert.deepEqual(events[2].changes,{suspended:true,tags:['focused','hard']});
  assert.ok(!('state' in events[2]));assert.ok(!('import_id' in events[2]));
  const query=()=>root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Search cards');
  const search=text=>{const input=query();input.value=text;input.oninput();input.onkeydown({key:'Enter',preventDefault(){}});};
  const before=root.querySelectorAll('div').find(e=>/matching cards$/.test(e.textContent)).textContent;
  query().value='is:suspended';query().oninput();
  assert.equal(root.querySelectorAll('div').find(e=>/matching cards$/.test(e.textContent)).textContent,before,'typing alone does not search');
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==='Press Enter or Search to update the results.'));
  button('Search').onclick();
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='1 matching cards'));
  search('is:suspended focused');
  assert.ok(button('answer'),'card-specific tags are searchable');
  checkbox=suspendedBox();checkbox.checked=false;checkbox.onchange();
  await button('Save card settings').onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  assert.deepEqual(events[3].changes,{suspended:false});
  assert.equal(events.filter(e=>e.kind==='answer').length,2,'settings do not create answers');
  // Reset to new from the card editor, then undo it.
  for(let i=0;i<100&&!button('Reset to new');i++)await tick();
  const lastAnswer=events.filter(e=>e.kind==='answer'&&e.card_id==='card-1').at(-1);
  button('Reset to new').onclick();
  assert.equal(events.length,logs[0].text.trim().split('\n').length,'the first click only asks for confirmation');
  await button('Confirm reset to new').onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  const resetEvent=events.at(-1);
  assert.equal(resetEvent.kind,'reset');assert.equal(resetEvent.card_id,'card-1');
  assert.equal(resetEvent.parent,lastAnswer.id);assert.deepEqual(resetEvent.previous_state,lastAnswer.state);
  assert.deepEqual([resetEvent.state.state,resetEvent.state.queue,resetEvent.state.reps],[0,0,lastAnswer.state.reps]);
  assert.equal(root.querySelectorAll('div').find(e=>e.attr?.role==='status'&&/^Reset 1 card to new/.test(e.textContent))?.textContent,'Reset 1 card to new.');
  for(let i=0;i<100&&!button('Undo reset');i++)await tick();
  await button('Undo reset').onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  const undoEvent=events.at(-1);
  assert.equal(undoEvent.kind,'reset_undo');assert.equal(undoEvent.undoes,resetEvent.id);assert.equal(undoEvent.parent,resetEvent.id);
  assert.deepEqual(undoEvent.state,lastAnswer.state,'undo restores the schedule from before the reset');
  assert.ok(undoEvent.review_time_ms>resetEvent.review_time_ms);
  for(let i=0;i<100&&!button('Reset to new');i++)await tick();
  assert.ok(!button('Undo reset'),'nothing left to undo');
  // Reset every matching card from the browser, then undo the whole batch.
  search('');
  const bulkSelect=()=>root.querySelectorAll("select").find(e=>e.attr["aria-label"]==="Bulk action");
  bulkSelect().value="reset";bulkSelect().onchange();
  const resetAll=button("Apply…");resetAll.onclick();
  assert.equal(resetAll.textContent,'Confirm: reset 2 cards to new','new cards are left out');
  assert.match(root.querySelectorAll('div').find(e=>e.className.includes('srs-bulk-status')).textContent,/Skipped: 1 already new\.$/);
  const logLength=events.length;
  await resetAll.onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  const batch=events.slice(logLength);
  assert.deepEqual(batch.map(e=>[e.kind,e.card_id]).sort(),[['reset','card-0'],['reset','card-1']]);
  assert.deepEqual(batch.map(e=>e.state.anki_due).sort(),[day+1,day+2],'reset cards join the end of the new queue');
  for(let i=0;i<100&&!root.querySelectorAll('span').some(e=>e.textContent.startsWith('Last reset: 2 cards'));i++)await tick();
  await root.querySelectorAll('div').find(e=>e.className.includes('srs-bulk-status')).querySelectorAll('button')[0].onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  const undone=events.slice(logLength+2);
  assert.deepEqual(undone.map(e=>e.kind),['reset_undo','reset_undo']);
  for(const e of undone)assert.deepEqual(e.state,batch.find(r=>r.id===e.undoes).previous_state);
  // Suspend every matching card as one batch of settings events, then undo it.
  const bulkStatusText=()=>{const e=root.querySelectorAll('div').find(e=>e.className.includes('srs-bulk-status'));return e.textContent+e.children.map(c=>c.textContent).join('');};
  for(let i=0;i<100&&!button('Apply…');i++)await tick();
  assert.equal(bulkSelect().value,'reset','the chosen action survives a redraw');
  bulkSelect().value='suspend';bulkSelect().onchange();
  const suspendAll=button('Apply…');suspendAll.onclick();
  assert.equal(suspendAll.textContent,'Confirm: suspend 3 cards');
  assert.equal(logs[0].text.trim().split('\n').length,events.length,'the first click only asks for confirmation');
  const beforeBulkSuspend=events.length,priorSetting=new Map([['card-1',false]]);
  await suspendAll.onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  const suspensions=events.slice(beforeBulkSuspend);
  assert.deepEqual(suspensions.map(e=>[e.kind,e.card_id,e.changes]).sort(),['card-0','card-1','card-2'].map(id=>['card_settings',id,{suspended:true}]));
  for(let i=0;i<100&&!button('Apply…');i++)await tick();
  button('Apply…').onclick();
  assert.match(bulkStatusText(),/^No matching cards to change \(3 already suspended\)\.$/);
  bulkSelect().value='unsuspend';bulkSelect().onchange();
  assert.equal(bulkStatusText(),'Last bulk action: 3 cards suspended. Undo suspend','changing the action cancels its plan');
  await button('Undo suspend').onclick();
  events=logs[0].text.trim().split('\n').map(JSON.parse);
  const unsuspended=events.slice(beforeBulkSuspend+3);
  assert.deepEqual(unsuspended.map(e=>[e.card_id,e.changes.suspended]).sort(),['card-0','card-1','card-2'].map(id=>[id,priorSetting.get(id)??null]),
    'undo restores each previous setting, null for the imported default');
  for(let i=0;i<100&&!button('Apply…');i++)await tick();
  assert.ok(!button('Undo suspend'),'the suspension undo is gone once used');
  assert.ok(!root.querySelectorAll('span').some(e=>e.textContent.startsWith('Last reset')),'the batch undo is gone once used');
  assert.deepEqual(JSON.parse(files.get(cardPath).text).map(c=>c.id),priorIds);
  search('is:error');
  const cancelledCheck=button('Check content').onclick();
  await tick();button('Cancel content check').onclick();await cancelledCheck;
  await button('Check content').onclick();
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='2 matching cards'));
  search('is:error "not present"');
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==='No cards match this search.'));
  search('is:error (tag:x');
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==='Missing ) (column 10)'),'a broken query explains itself');
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==='No cards match this search.'),'and the last good results stay');
  liveStudy.decks.all={name:'All cards',parent_id:null,filter:{}};
  Object.assign(liveStudy.decks.parent,{new_limit:50,review_limit:40});liveStudy.decks.a.new_limit=60;
  // Upgrade the open reviewer to separate note bindings, adding a deck.
  putConfig();
  const bindings=cs.map((c,i)=>({id:`note-${i}`,uid:c.note_uid,rule_id:c.group,locator:{kind:'csv',path:'vocab.csv'}}));
  const separated=cs.map(({source,group,note_uid,...c},i)=>({...c,note_id:`note-${i}`}));
  cardPath='srs/data/cards/cards-00000.json';
  put(cardPath,JSON.stringify(separated));put('srs/data/notes/notes-00000.json',JSON.stringify(bindings));
  put('srs/data/manifest.json',JSON.stringify({...m,revision:'r2',catalog_layout:'flat',note_partition_count:1}));
  button('Reload reviewer').onclick();
  for(let i=0;i<100&&!button('Profiles');i++)await tick();
  await tick();button('Profiles').onclick();
  for(let i=0;i<100&&!button('Save profile');i++)await tick();
  const retention=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Main: Desired retention (0–1)');
  assert.ok(retention);retention.value='.91';retention.oninput();
  await button('Save profile').onclick();
  const savedProfiles=JSON.parse(files.get('srs/config/profiles.json').text).profiles.main.settings;
  assert.equal(savedProfiles.desired_retention,.91);
  assert.equal(savedProfiles.weights,undefined,'trained weights stay out of the configuration');
  assert.deepEqual(JSON.parse(files.get('srs/data/weights.json').text),SRS.splitProfiles(liveStudy.profiles,'main').weights,'a profile save leaves the weights file untouched');
  assert.deepEqual(JSON.parse(files.get(cardPath).text).map(c=>c.id),priorIds);
  button('Decks').onclick();
  for(let i=0;i<100&&!button('Review');i++)await tick();
  assert.ok(root.querySelectorAll('summary').some(e=>e.attr['aria-label']==='All cards'));
  // Daily limits show after the counts: bright on the deck that sets them, muted where inherited.
  const limitsOf=name=>root.querySelectorAll('summary').find(e=>e.attr['aria-label']===name).querySelectorAll('span')
    .filter(e=>e.className.startsWith('srs-limit')).map(e=>[e.textContent,e.className.split('-').at(-1)]);
  assert.deepEqual(limitsOf('Parent'),[['/50','own'],['/40','own']]);
  assert.deepEqual(limitsOf('Parent::A'),[['/50','inherited'],['/40','inherited']],'the stricter parent limit wins');
  assert.deepEqual(limitsOf('Other'),[]);
  button('New deck').onclick();
  for(let i=0;i<100&&!button('Save deck');i++)await tick();
  const deckName=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck name');
  const deckQuery=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck query');
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==='Selects 0 cards of its own.'),'a blank query selects nothing');
  deckName.value='Vocabulary practice';deckName.oninput();deckQuery.value='is:due';deckQuery.oninput();
  assert.ok(root.querySelectorAll('p').some(e=>e.textContent==="is:due changes as you review, so decks can't use it"));
  deckQuery.value='path:vocab.csv';deckQuery.oninput();
  assert.ok(root.querySelectorAll('p').some(e=>/^Selects \d+ cards of its own \(every card\)\.$/.test(e.textContent)));
  await button('Save deck').onclick();
  assert.deepEqual(JSON.parse(files.get('srs/config/decks.json').text).decks['vocabulary-practice'].filter,{paths:['vocab.csv']});
  assert.equal(files.has('srs/study.json'),false,'UI saves never recreate the legacy combined configuration');
  assert.ok(root.querySelectorAll('summary').some(e=>e.attr['aria-label']==='Vocabulary practice'),root.querySelectorAll('div').map(e=>e.textContent).join(' | '));
  const reviewVocabulary=async()=>{
    const deck=()=>root.querySelectorAll('button').find(b=>b.attr['aria-label']==='Review Vocabulary practice');
    button('Decks').onclick();for(let i=0;i<100&&!deck();i++)await tick();
    deck().onclick({preventDefault(){}});for(let i=0;i<100&&!button('Suspend');i++)await tick();
  };
  // Card settings opens the editor at once; review statistics fill in afterwards.
  await reviewVocabulary();
  button('Card settings').onclick();
  for(let i=0;i<100&&!button('Save card settings');i++)await tick();
  assert.ok(button('Save card settings'));
  const statsReady=()=>root.querySelectorAll('span').some(e=>/^Review statistics: last 30/.test(e.textContent));
  for(let i=0;i<100&&!statsReady();i++)await tick();
  assert.ok(statsReady(),'statistics arrive in the background');
  // Suspending from the review screen stays in the session and can be undone.
  await reviewVocabulary();
  const reviewLog=()=>[...files.values()].filter(f=>f.path.endsWith('.jsonl')).flatMap(f=>f.text.trim().split('\n')).filter(Boolean).map(JSON.parse);
  const beforeSuspend=reviewLog().length,countsBeforeSuspend=performanceCounts();
  await button('Suspend').onclick();
  const countsAfterSuspend=performanceCounts();
  assert.equal(countsAfterSuspend.settingsUpdates,countsBeforeSuspend.settingsUpdates+1);
  assert.equal(countsAfterSuspend.schedulingBuilds,countsBeforeSuspend.schedulingBuilds,'suspending updates the existing scheduling index');
  assert.equal(countsAfterSuspend.cardPreparations,countsBeforeSuspend.cardPreparations,'suspending does not prepare the catalog again');
  let settingsEvent=reviewLog().at(-1);
  assert.equal(reviewLog().length,beforeSuspend+1);
  assert.equal(settingsEvent.kind,'card_settings');assert.deepEqual(settingsEvent.changes,{suspended:true});
  const suspendedId=settingsEvent.card_id;
  assert.ok(root.querySelectorAll('span').some(e=>e.textContent==='Card suspended'));
  assert.ok(!button('Save card settings'),'suspending stays on the review screen');
  await button('Undo').onclick();
  settingsEvent=reviewLog().at(-1);
  assert.equal(reviewLog().length,beforeSuspend+2);
  assert.equal(settingsEvent.card_id,suspendedId);assert.deepEqual(settingsEvent.changes,{suspended:null},'undo restores the imported default');
  assert.ok(settingsEvent.time_ms>reviewLog().at(-2).time_ms,'undo is stamped after the suspension even when the clock has not moved');
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='Suspension undone.'));
  assert.ok(!root.querySelectorAll('span').some(e=>e.textContent==='Card suspended'));
  assert.equal(performanceCounts().schedulingBuilds,countsBeforeSuspend.schedulingBuilds,'undoing a suspension updates the index in place');
  const openCards=async()=>{
    button('Cards').onclick();for(let i=0;i<100&&!root.querySelectorAll('input').some(e=>e.type==='search');i++)await tick();
    search('');
  };
  await openCards();
  search('is:suspended');
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='0 matching cards'),'every suspension in this test was undone, whatever the event ids');
  // Tag edits stay incremental unless they move a card into or out of a deck.
  button('Decks').onclick();for(let i=0;i<100&&!button('New deck');i++)await tick();
  button('New deck').onclick();for(let i=0;i<100&&!button('Save deck');i++)await tick();
  const focusName=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck name');focusName.value='Focus';focusName.oninput();
  const focusTags=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck query');focusTags.value='tag:focus';focusTags.oninput();
  await button('Save deck').onclick();
  await openCards();
  const tagCard=async tags=>{
    search('card-1');
    const rows=root.querySelectorAll('button').filter(b=>b.attr['aria-label']?.startsWith('Edit '));
    assert.equal(rows.length,1);await rows[0].onclick();
    for(let i=0;i<100&&!button('Save card settings');i++)await tick();
    const input=root.querySelectorAll('input').find(e=>e.type==='text');input.value=tags;input.oninput();
    const before=performanceCounts();await button('Save card settings').onclick();return [before,performanceCounts()];
  };
  let [beforeTag,afterTag]=await tagCard('unrelated');
  assert.deepEqual(reviewLog().at(-1).changes,{tags:['unrelated']});
  assert.equal(afterTag.schedulingBuilds,beforeTag.schedulingBuilds,'a tag outside every deck filter updates in place');
  assert.equal(afterTag.settingsUpdates,beforeTag.settingsUpdates+1);
  [beforeTag,afterTag]=await tagCard('focus');
  assert.equal(afterTag.schedulingBuilds,beforeTag.schedulingBuilds+1,'a tag that changes deck membership rebuilds the index');
  assert.equal(afterTag.settingsUpdates,beforeTag.settingsUpdates,'the rebuild replaces the in-place update');
  button('Decks').onclick();
  for(let i=0;i<100&&!root.querySelectorAll('button').some(b=>b.attr['aria-label']==='Browse cards in Focus');i++)await tick();
  root.querySelectorAll('button').find(b=>b.attr['aria-label']==='Browse cards in Focus').onclick({preventDefault(){}});
  for(let i=0;i<100&&!root.querySelectorAll('div').some(e=>/^\d+ matching cards$/.test(e.textContent));i++)await tick();
  assert.ok(root.querySelectorAll('div').some(e=>e.textContent==='1 matching cards'),'the newly tagged card joins the tag-filtered deck');
  // On-demand review: the note filter narrows the browser and its results become a session.
  await openCards();
  const select=label=>root.querySelectorAll('select').find(e=>e.attr['aria-label']===label);
  const matching=()=>Number(root.querySelectorAll('div').find(e=>/^\d+ matching cards$/.test(e.textContent)).textContent.split(' ')[0]);
  const allCards=matching();
  search('path:vo');
  const suggestion=root.querySelectorAll('button').find(b=>b.attr.role==='option'&&b.querySelectorAll('span')[0]?.textContent==='vocab.csv');
  assert.ok(suggestion,'notes that produce cards are suggested');
  search('path:missing.md');
  assert.equal(matching(),0);
  const sessionButton=()=>root.querySelectorAll('button').find(b=>/^(Review these|Confirm: review) /.test(b.textContent));
  assert.equal(sessionButton().textContent,'Review these 0 cards');assert.equal(sessionButton().disabled,true);
  search('path:vo');root.querySelectorAll('button').find(b=>b.attr.role==='option'&&b.querySelectorAll('span')[0]?.textContent==='vocab.csv').onclick();
  assert.equal(query().value,'path:vocab.csv','choosing a suggestion completes the word');
  button('Search').onclick();
  assert.equal(matching(),allCards,'every card in this test comes from vocab.csv');
  const sessionSize=()=>Number(sessionButton().textContent.match(/\d+/)[0]);
  const toggle=text=>root.querySelectorAll('label').find(l=>l.querySelectorAll('span').some(s=>s.textContent===text)).querySelectorAll('input')[0];
  for(const text of ['New cards','Not yet due','Suspended'])assert.equal(toggle(text).checked,false,'sessions take only due cards by default');
  const dueOnly=sessionSize();
  for(const text of ['New cards','Not yet due']){toggle(text).checked=true;toggle(text).onchange();}
  assert.ok(sessionSize()>=dueOnly,'toggles add cards to the session');
  assert.ok(sessionSize()>0,'the filtered results include a card that can be answered');
  const logBefore=reviewLog().length;
  sessionButton().onclick();
  for(let i=0;i<100&&!root.querySelectorAll('h2').some(e=>e.textContent.startsWith('On demand: '));i++)await tick();
  assert.ok(root.querySelectorAll('h2').some(e=>e.textContent==='On demand: path:vocab.csv'));
  for(let i=0;i<100&&!button('Show answer')&&!button('Rating unavailable');i++)await tick();
  if(button('Show answer')){
    button('Show answer').onclick();
    await root.querySelectorAll('button').find(b=>b.textContent.startsWith('Good (')).onclick();
    const event=reviewLog().at(-1);
    assert.equal(reviewLog().length,logBefore+1);assert.equal(event.kind,'answer');
    assert.ok(event.early===undefined||event.early===true);
    assert.ok(root.querySelectorAll('h2').some(e=>e.textContent==='On demand: path:vocab.csv'),'the session continues after an answer');
  }
  button('End session').onclick();
  for(let i=0;i<100&&!button('New deck');i++)await tick();
  assert.ok(button('New deck'),'ending the session returns to the decks');
  // Save as deck: only deck-legal queries, prefilled into a new deck.
  await openCards();
  search('path:vocab.csv is:due');
  assert.equal(button('Save as deck').disabled,true);
  assert.match(button('Save as deck').title,/is:due changes as you review/);
  search('path:vocab.csv -tag:focus');
  assert.equal(button('Save as deck').disabled,false);
  button('Save as deck').onclick();
  for(let i=0;i<100&&!button('Save deck');i++)await tick();
  assert.equal(root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck query').value,'path:vocab.csv -tag:focus');
  const savedName=root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck name');savedName.value='Unfocused';savedName.oninput();
  await button('Save deck').onclick();
  assert.deepEqual(JSON.parse(files.get('srs/config/decks.json').text).decks.unfocused.filter,{paths:['vocab.csv'],not:{tag_prefixes:['focus']}});
  // Editing a deck shows its stored filter as a query and keeps it untouched unless the query changes.
  for(let i=0;i<100&&!root.querySelectorAll('button').some(b=>b.attr['aria-label']==='Edit deck Unfocused');i++)await tick();
  root.querySelectorAll('button').find(b=>b.attr['aria-label']==='Edit deck Unfocused').onclick({preventDefault(){}});
  for(let i=0;i<100&&!button('Save deck');i++)await tick();
  assert.equal(root.querySelectorAll('input').find(e=>e.attr['aria-label']==='Deck query').value,'path:vocab.csv -tag:focus');
  const control=label=>['input','textarea','select'].flatMap(tag=>root.querySelectorAll(tag)).find(e=>e.attr['aria-label']===label);
  const doc=name=>JSON.parse(files.get('srs/config/'+name+'.json').text);
  const openPanel=async(name,ready)=>{
    button(name).onclick();
    for(let i=0;i<100&&!button(ready);i++)await tick();
    assert.ok(button(ready),ready);
  };
  const advanced=control('Use advanced JSON filter');
  advanced.checked=true;advanced.onchange();
  const raw=control('Deck filter JSON');
  raw.value='{"bad":42}';raw.oninput();await button('Save deck').onclick();
  assert.ok(button('Save deck'),'invalid filter stays open');
  raw.value='{"properties":{"names":["one","two"]}}';raw.oninput();await button('Save deck').onclick();
  assert.deepEqual(doc('decks').decks.unfocused.filter,{properties:{names:['one','two']}});
  root.querySelectorAll('button').find(b=>b.attr['aria-label']==='Edit deck Unfocused').onclick({preventDefault(){}});
  for(let i=0;i<100&&!button('Delete deck');i++)await tick();
  assert.equal(control('Use advanced JSON filter').checked,true);
  await button('Delete deck').onclick();
  assert.equal(doc('decks').decks.unfocused,undefined);
  await openPanel('Profiles','New profile');
  button('New profile').onclick();
  control('Profile name').value='Personal';
  await button('Create profile').onclick();
  const newId=Object.keys(doc('profiles').profiles).find(id=>id!=='main');
  assert.equal(doc('profiles').profiles[newId].name,'Personal');
  const weights=()=>JSON.parse(files.get('srs/data/weights.json').text).profiles;
  assert.deepEqual(weights()[newId],weights().main);
  control('Personal: Maximum interval in days').value='750';
  control('Personal: Allow short-term scheduling with steps').checked=true;
  control('Personal: Default profile').checked=true;
  await root.querySelectorAll('button').filter(b=>b.textContent==='Save profile').at(-1).onclick();
  assert.equal(doc('profiles').default_profile,newId);
  assert.equal(doc('profiles').profiles[newId].settings.maximum_interval,750);
  assert.equal(doc('profiles').profiles[newId].settings.short_term_with_steps,true);
  control('Main: Default profile').checked=true;
  await button('Save profile').onclick();
  assert.equal(doc('profiles').default_profile,'main');
  button('Assignment rules').onclick();button('Add assignment').onclick();
  root.querySelectorAll('select').at(-1).value=newId;
  root.querySelectorAll('input').at(-1).value='tag:personal';
  await button('Save assignments').onclick();
  assert.deepEqual(doc('profile-rules').rules.at(-1),{profile:newId,filter:{tag_prefixes:['personal']}});
  await root.querySelectorAll('button').filter(b=>b.textContent==='Delete profile').at(-1).onclick();
  assert.ok(doc('profiles').profiles[newId],'cannot delete a referenced profile');
  button('Assignment rules').onclick();
  root.querySelectorAll('select').at(-1).value='main';
  await button('Save assignments').onclick();
  await root.querySelectorAll('button').filter(b=>b.textContent==='Delete profile').at(-1).onclick();
  assert.equal(doc('profiles').profiles[newId],undefined);
  assert.equal(weights()[newId],undefined);
  await openPanel('Sources','New source');
  button('New source').onclick();
  control('Source ID').value='personal';
  control('Read from').value='block';control('Read from').onchange();
  control('Vault paths, one per line').value='wiki/personal';
  control('Back').value='{{Missing}}';
  await button('Save source and templates').onclick();
  assert.equal(doc('sources').rules.personal,undefined);
  control('Back').value='{{Back}}';
  control('Generate when').value='prop:personal=true';
  const modify=vault.modify;
  vault.modify=async(f,text)=>{if(f.path.endsWith('/sources.json'))throw Error('write failure');await modify(f,text);};
  await button('Save source and templates').onclick();
  assert.equal(doc('cards').rules.personal,undefined,'failed save rolls back the template document');
  vault.modify=modify;
  await button('Save source and templates').onclick();
  assert.equal(doc('sources').rules.personal.kind,'block');
  assert.deepEqual(doc('sources').rules.personal.fields.map(f=>f.source),['$front','$back']);
  assert.deepEqual(doc('cards').groups.personal.templates[0].when,{properties:{personal:true}});
  assert.equal(doc('cards').rules.personal.profile,'main');
  const sourceRow=root.querySelectorAll('details').find(d=>d.querySelectorAll('span').some(e=>e.textContent==='personal'));
  sourceRow.open=true;sourceRow.ontoggle();
  button('Edit source and templates').onclick();
  assert.equal(control('Source ID').disabled,true);
  control('Source query').value='tag:personal';
  await button('Save source and templates').onclick();
  assert.deepEqual(doc('sources').rules.personal.filter,{tag_prefixes:['personal']});
  assert.deepEqual(doc('cards').groups.personal.templates[0].when,{properties:{personal:true}});
  button('New source').onclick();
  control('Source ID').value='csv-test';
  control('Vault paths, one per line').value='data/test.csv';
  control('CSV duplicate columns (comma-separated)').value='front, back';
  await button('Save source and templates').onclick();
  assert.deepEqual(doc('sources').rules['csv-test'].duplicate_fields,['front','back']);
  assert.deepEqual(doc('cards').rules['csv-test'].templates,['basic']);
  button('New source').onclick();
  control('Source ID').value='another';
  control('Vault paths, one per line').value='data/another.csv';
  const external=doc('cards');external.groups.personal.templates[0].front='Externally edited';
  put('srs/config/cards.json',JSON.stringify(external));
  await button('Save source and templates').onclick();
  assert.equal(doc('sources').rules.another,undefined,'stale form cannot overwrite template edits');
  assert.deepEqual(doc('cards'),external);
  cleanups.forEach(f=>f());
});

function studyConfiguration() {
  return {format_version:1,default_profile:'main',profiles:{main:{name:'Main',settings:{...options,minimum_interval:1}}},
    profile_rules:[{profile:'main',filter:{groups:['a','b']}}],source_rules:{},decks:{
      parent:{name:'Parent',parent_id:null,filter:{groups:[]}},
      a:{name:'Parent::A',parent_id:'parent',filter:{groups:['a']}},
      b:{name:'Parent::B',parent_id:'parent',filter:{groups:['b']}}}};
}
test('filter study decks union overlapping selections; limits bind the studied deck and its parents',()=>{
  const cs=cards([0,1,2,0,2]),m=manifest(),config=studyConfiguration(m);
  config.decks.all={name:'All cards',parent_id:null,filter:{}};
  config.decks.overlap={name:'Overlapping',parent_id:null,filter:{any:[{groups:['test']},{templates:['front']}]}};
  cs.forEach((c,i)=>Object.assign(c,{group:'test',template_key:'front',source:{path:i%2?'wiki/b/item.md':'wiki/a/item.md'},card_settings:{tags:i%2?['hard']:[]},properties:{production:i%2===0}}));
  const runtime=SRS.studyRuntimeManifest(m,SRS.validateStudy(config));
  const tree=SRS.studyDeckTree(cs,states(cs),runtime,now,[],new Set(),'');
  const all=tree.find(n=>n.id==='all'),overlap=tree.find(n=>n.id==='overlap');
  assert.deepEqual([all.new,all.learning,all.review],[2,1,2]);
  assert.deepEqual([all.new,all.learning,all.review],[overlap.new,overlap.learning,overlap.review],'overlapping filters do not duplicate cards');
  assert.equal(SRS.matchesStudyFilter(cs[1],{all:[{paths:['wiki/b']},{tags:['hard']}],not:{properties:{production:true}}},runtime),true);
  assert.equal(SRS.matchesStudyFilter(cs[1],{properties:{absent:{exists:true}}},runtime),false);
  const sameDeck=cards([0,0,0]);
  const limited=SRS.studyRuntimeManifest(m,{...config,decks:{
    shared:{name:'Shared',parent_id:null,filter:{groups:['a','b']},new_limit:1},
    one:{name:'Shared::One',parent_id:'shared',filter:{card_ids:[sameDeck[2].id]}},
    parked:{name:'Parked',parent_id:null,filter:{card_ids:[sameDeck[2].id]},new_limit:0}}});
  const activity=[{kind:'answer',card_id:sameDeck[0].id,review_time_ms:now,was_new:true,state:state(1)}];
  const fresh=deck=>SRS.reviewQueueV2(sameDeck,states(sameDeck),activity,limited,now,{deckId:deck}).fresh;
  assert.equal(fresh('one'),0,'an answer outside the selected deck still uses its parent\'s allowance');
  delete limited.study.decks.shared.new_limit;
  assert.equal(fresh('one'),1,'a limited deck outside the studied deck\'s line does not hold its cards back');
  assert.equal(fresh('parked'),0);
  assert.deepEqual(m,manifest(),'editable profiles do not mutate the imported manifest');
});
test('profile assignment, explicit card overrides and cloze variants preserve identity and saved memory',()=>{
  const m=manifest(),config=studyConfiguration(m),[card]=cards([2]);
  config.profiles.other={name:'Other',settings:{...options,desired_retention:.95}};
  config.profile_rules.unshift({profile:'other',filter:{tags:['hard']}});
  card.card_settings={tags:['hard']};const runtime=SRS.studyRuntimeManifest(m,SRS.validateStudy(config));
  assert.equal(SRS.studyProfileId(card,config,runtime),'other');
  assert.equal(SRS.effectiveSettings(card,runtime).desired_retention,.95);
  card.card_settings.profile='main';assert.equal(SRS.effectiveSettings(card,runtime).desired_retention,.85);
  assert.equal(card.id,'card-0');assert.equal(card.baseline.stability,5);
  assert.throws(()=>SRS.validateStudyFilter({typo:['x']}),/Unknown filter/);
  assert.throws(()=>SRS.validateStudy({...config,decks:{a:{name:'A',parent_id:'a',filter:{}}}}),/cycle/);
  const cloze={...card,group:'test',template_key:'cloze',cloze:3};
  const templates={format_version:1,groups:{test:{templates:[{key:'cloze',enabled:true,required_fields:[],front:'{{cloze:Text}}',back:'{{cloze:Text}}'}]}}};
  assert.equal(SRS.configuredCards([cloze],templates)[0].id,card.id);
  assert.equal(SRS.configuredCards([cloze],templates)[0].template.key,'cloze');
  assert.equal(SRS.renderV2('{{cloze:Text}}',{Text:'{{c1::one}} and {{c3::three}}'},3,false),'one and […]');
  assert.equal(SRS.renderV2('{{cloze:Text}}',{Text:'{{c1::one}} and {{c3::three}}'},3,true),'one and three');
  const event={format_version:2,kind:'card_settings',id:crypto.randomUUID(),device_id:'computer',card_id:card.id,time_ms:now,changes:{profile:'other'}};
  assert.equal(SRS.validateEvent(event,'import'),event);
  assert.throws(()=>SRS.validateEvent({...event,changes:{profile:7}},'import'),/Invalid profile/);
});

test('local and imported Markdown callouts resolve stable block identities',()=>{
  const uuid=crypto.randomUUID();
  const text=`> [!srs] Local question\n> Local answer\n> #tag\n<!-- SRS-ID: ${uuid} -->\n\n> [!anki] Old question\n> Old answer\n<!-- ID: 123 -->\n`;
  const blocks=SRS.sourceBlocks(text);
  assert.deepEqual(blocks,[{identity:`local:${uuid}`,front:'Local question',back:'Local answer',tags:['tag']},{identity:'anki:123',front:'Old question',back:'Old answer',tags:[]}]);
});

test('separate configuration and note bindings reproduce scheduling and render multiple cards',()=>{
  const m=manifest(),combined=studyConfiguration(m);
  const parts={...SRS.splitProfiles(combined.profiles,combined.default_profile),
    sources:{format_version:1,rules:{words:{sources:['words.csv'],fields:[{name:'Front',source:'word',transform:'text',required:true},{name:'Back',source:'definition',transform:'text',required:true}]}}},
    cards:{format_version:1,groups:{},rules:{words:{templates:['forward','reverse'],profile:'main'}}},
    decks:{format_version:1,decks:combined.decks},assignments:{format_version:1,rules:combined.profile_rules}};
  const config=SRS.composeStudyDocuments(parts);
  assert.deepEqual(config.profiles,combined.profiles,'profiles and weights recombine exactly');
  assert.equal(parts.profiles.profiles.main.settings.weights,undefined);
  assert.throws(()=>SRS.composeStudyDocuments({...parts,weights:{format_version:1,profiles:{}}}),/No FSRS weights for profile main in data\/weights.json/);
  const original=cards([0,1,2]);
  const raw=original.map((c,i)=>({...c,note_id:'note',template_key:i===0?'forward':'reverse'}));
  const notes=[{id:'note',uid:'anki:12',rule_id:'words',locator:{path:'words.csv',kind:'csv'}}];
  const hydrated=SRS.hydrateCatalog(raw,notes,config);
  assert.deepEqual(hydrated.map(c=>c.id),original.map(c=>c.id));
  const counts=cs=>{const q=SRS.reviewQueueV2(cs,states(cs),[],m,now);return [q.fresh,q.learning,q.review];};
  assert.deepEqual(counts(hydrated),counts(original));
  assert.equal(hydrated[0].source.fields[0].anki,'Front');
  const fields=SRS.fieldsFromNote({...hydrated[0],template:{required_fields:['Front','Back']}},{metadata:{word:'spume',definition:'foam'},body:'',filename:'words',lookups:{}});
  assert.equal(SRS.renderV2('{{Front}}',fields,0,false),'spume');
  parts.sources.rules.words.fields[0].source='another';
  const changed=SRS.hydrateCatalog(raw,notes,SRS.composeStudyDocuments(parts));
  assert.equal(changed[0].source.fields[0].source,'another');
  assert.equal(changed[0].id,raw[0].id);
  assert.equal(raw[0].source,undefined);
  assert.throws(()=>SRS.hydrateCatalog(raw,[],config),/Missing SRS note binding/);
  const broken=SRS.hydrateCatalog(raw,notes,{source_rules:{}});
  assert.match(broken[0].source.error,/Missing source rule/);
  assert.equal(SRS.reviewQueueV2(broken,states(broken),[],m,now).review,1);
});

test('blocks prefer existing Anki IDs across blank lines and inserted SRS IDs',()=>{
  const text=' > [!anki]- Question\n > #oa/example-topic\n<!-- SRS-ID: 33333333-3333-4333-8333-333333333333 -->\n \n<!--ID: 1002-->\n';
  const blocks=SRS.sourceBlocks(text);
  assert.equal(blocks.length,1);
  assert.equal(blocks[0].identity,'anki:1002');
  assert.equal(blocks[0].front,'Question');
  assert.equal(blocks[0].back,'');
});


test('retired conversion cards stay out of queues, counts and template validation',()=>{
  const cs=cards([0,1,2]),m=manifest(),config=studyConfiguration(m);
  config.decks.all={name:'All',parent_id:null,filter:{}};
  cs.forEach(c=>Object.assign(c,{retired:true,group:'old',template_key:'front',content_error:'Retired template'}));
  const template={key:'front',enabled:true,required_fields:[],front:'front',back:'back'};
  assert.doesNotThrow(()=>SRS.configuredCards(cs,{format_version:1,groups:{old:{templates:[template]}}}));
  assert.ok(SRS.configuredCards(cs,{format_version:1,groups:{}}).every(c=>!c.active));
  const runtime=SRS.studyRuntimeManifest(m,config);
  const tree=SRS.studyDeckTree(cs,states(cs),runtime,now,[],new Set(),'');
  for(const id of ['parent','all']){
    const node=tree.find(n=>n.id===id);
    assert.deepEqual([node.new,node.learning,node.review,node.total,node.errors],[0,0,0,0,0]);
  }
  assert.equal(SRS.reviewQueueV2(cs,states(cs),[],runtime,now).cards.length,0);
});

test('membership index equals recursive filters for parents, overlaps and retired cards',()=>{
  const m=manifest(),config=studyConfiguration(m),cs=cards([0,1,2,0]);
  config.decks.first={name:'First',parent_id:null,filter:{groups:['one']}};
  config.decks.second={name:'Second',parent_id:'first',filter:{tags:['special']}};
  cs.forEach((c,i)=>Object.assign(c,{group:i%2?'two':'one',card_settings:{tags:i===1?['special']:[]}}));
  cs[3].retired=true;
  const members=SRS.studyMemberships(cs,config,m);
  for(const id of Object.keys(config.decks))for(const card of cs)assert.equal(members.get(id).has(card.id),SRS.studyDeckMatches(card,id,config,m));
  const runtime=SRS.studyRuntimeManifest(m,config),states=new Map(cs.map(c=>[c.id,{state:c.baseline}]));
  assert.deepEqual(SRS.studyDeckTree(cs,states,runtime,now,[],new Set(),'',members),SRS.studyDeckTree(cs,states,runtime,now,[],new Set(),''));
});

test('catalog reads are limited to four, preserve partition order and reject incomplete snapshots',async()=>{
  let active=0,peak=0;
  const paths=Array.from({length:11},(_,i)=>i);
  const result=await SRS.readCatalogPartitions(paths,async i=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,(11-i)%4));active--;return [i];});
  assert.deepEqual(result,paths);assert.equal(peak,4);assert.equal(active,0);
  await assert.rejects(SRS.readCatalogPartitions(paths,async i=>{if(i===2)throw Error('missing partition');return [i];}),/missing partition/);
  assert.deepEqual(await SRS.readCatalogPartitions([],async()=>assert.fail('unexpected read')),[]);
});

 test('vault image embeds render inside HTML templates using source-relative Obsidian resolution',()=>{
  const source='wiki/places/jp/regions/Okinawa.md',image={path:'attachments/japanese-region-maps/Okinawa.png'};
  const resolve=(target,from)=>{assert.equal(target,image.path);assert.equal(from,source);return image;};
  const fields={Map:SRS.transformField('image','![[attachments/japanese-region-maps/Okinawa.png]]',{})};
  const front=SRS.renderV2('<div class="map">{{Map}}</div>',fields);
  assert.equal(SRS.resolveImageEmbeds(front,source,resolve,()=> 'app://vault/Okinawa.png?a=1&b=2'),
    '<div class="map"><img src="app://vault/Okinawa.png?a=1&amp;b=2" alt="Okinawa.png"></div>');
  assert.equal(SRS.resolveImageEmbeds('![[photo.png|200x100]]',source,()=>image,()=> 'vault:image'),
    '<img src="vault:image" alt="photo.png" width="200" height="100">');
  assert.equal(SRS.resolveImageEmbeds('![[sound.mp3]] ![[note#block]]',source,()=>{throw Error('unexpected lookup');}), '![[sound.mp3]] ![[note#block]]');
  assert.throws(()=>SRS.resolveImageEmbeds('![[missing.png]]',source,()=>null),/Missing vault image: missing.png/);
 });

test('maintained counts and next-card queries match the reference across filters, limits and queue states',()=>{
  let seed=8191;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let trial=0;trial<20;trial++){
    const m=manifest();m.scheduling.collection.newCardsIgnoreReviewLimit=Boolean(trial%3);
    const limit=()=>trial%2&&!rand(2)?rand(30):null;
    const cs=Array.from({length:100},(_,i)=>{
      const q=[0,1,2,3,-1,-2,4][rand(7)],c=cards([q])[0];c.id=`c-${i}`;c.group=['x','y','z'][rand(3)];c.template_key=['t1','t2'][rand(2)];
      c.baseline={...state(q),queue:q,anki_due:day+rand(3)-1,due:now+(rand(7)-3)*600000};c.anki_due=rand(100);c.retired=i===0;
      if(i%17===0)c.content_error='Missing field';if(i%13===0)c.card_settings={suspended:true};return c;
    });
    m.study={decks:{all:{name:'All',parent_id:null,filter:{groups:[]},new_limit:limit(),review_limit:limit()},x:{name:'X',parent_id:'all',filter:{groups:['x']},review_limit:limit()},
      subset:{name:'Subset',parent_id:null,filter:{templates:['t1']},new_limit:limit()},other:{name:'Other',parent_id:null,filter:{groups:['z']}}}};
    const st=states(cs),memberships=SRS.studyMemberships(cs,m.study,m),idx=new SRS.SchedulingIndex(cs,st,m,[],now,memberships);
    const flatten=tree=>tree.flatMap(n=>[n,...flatten(n.children)]);
    for(const group of ['', 'x','y']){
      const reference=flatten(SRS.studyDeckTree(cs,st,m,now,[],new Set(),group,memberships));
      const actual=new Map(flatten(idx.tree(group)).map(n=>[n.id,n]));
      for(const n of reference){
        assert.deepEqual(['new','learning','review','total','errors'].map(k=>actual.get(n.id)[k]),['new','learning','review','total','errors'].map(k=>n[k]),`counts ${trial}/${group}/${n.id}`);
        const expected=SRS.reviewQueueV2(cs,st,[],m,now,{group,deckId:n.id,memberships});
        assert.equal(idx.queue(n.id,group).cards[0]?.id,expected.cards[0]?.id,`next ${trial}/${group}/${n.id}`);
      }
      const everything=SRS.reviewQueueV2(cs,st,[],m,now,{group,memberships});
      assert.deepEqual(['new','learning','review'].map(k=>idx.counts(null,group)[k]),[everything.fresh,everything.learning,everything.review],`all cards ${trial}/${group}`);
      assert.equal(idx.queue(null,group).cards[0]?.id,everything.cards[0]?.id,`all cards next ${trial}/${group}`);
    }
    // Once built, navigation and one-card changes cannot enumerate the catalog.
    const scans=idx.stats.catalogCards;
    idx.cards[Symbol.iterator]=()=>{throw Error('catalog iteration');};
    const changed=cs.find(c=>!c.retired),next={state:{...changed.baseline,queue:2,anki_due:day+10,due:now+10*86400000}};
    st.set(changed.id,next);idx.update(changed,next);
    idx.tree();idx.queue('all');assert.equal(idx.stats.catalogCards,scans);
    const ref=flatten(SRS.studyDeckTree(cs,st,m,now,[],new Set(),'',memberships));
    for(const n of ref)assert.deepEqual(['new','learning','review'].map(k=>idx.counts(n.id)[k]),['new','learning','review'].map(k=>n[k]));
  }
});

test('incremental answers, shared allowances, Bury and availability boundaries preserve counts',()=>{
  const m=manifest(),cs=cards([0,0,1,2]);cs.forEach(c=>c.group='x');
  cs[2].baseline.due=now+1200001;
  m.study={decks:{all:{name:'All',parent_id:null,filter:{groups:['x']},new_limit:1},
    a:{name:'A',parent_id:'all',filter:{card_ids:[cs[0].id,cs[2].id]}},b:{name:'B',parent_id:'all',filter:{card_ids:[cs[1].id,cs[3].id]}}}};
  const st=states(cs),memberships=SRS.studyMemberships(cs,m.study,m),idx=new SRS.SchedulingIndex(cs,st,m,[],now,memberships);
  assert.deepEqual([idx.counts('a').new,idx.counts('b').new,idx.counts('all').new],[1,1,1],'A and B share All\'s new card');
  const unchanged={...idx.counts('all')};const first=idx.queue('all').cards[0];idx.bury(first.id);
  assert.deepEqual(idx.counts('all'),unchanged);assert.notEqual(idx.queue('all').cards[0]?.id,first.id);
  assert.ok(idx.advance(now+2));assert.equal(idx.counts('all').learning,1);
  idx.clearBuried();
  const next={...cs[0].baseline,state:1,queue:1,due:now+60000};
  const event={...answer('77777777-7777-4777-8777-777777777777',now+2),card_id:cs[0].id,state:next,was_new:true};
  idx.update(cs[0],{state:next,parent:event.id},event);
  assert.equal(idx.counts('b').new,0,'an answer in A uses All\'s allowance for B too');
  const reference=SRS.studyDeckTree(cs,st,m,now+2,[event],new Set(),'',memberships);
  const flatten=tree=>tree.flatMap(n=>[n,...flatten(n.children)]);
  for(const n of flatten(reference))assert.deepEqual(['new','learning','review'].map(k=>idx.counts(n.id)[k]),['new','learning','review'].map(k=>n[k]),n.id);
  assert.equal(idx.advance(now+86400000),false,'rollover requests a scheduling rebuild');
});

test('block topic filters partition nested Obsidian and Anki tags',()=>{
  const math={any:[{tag_prefixes:['oa/math']},{tag_prefixes:['oa/cs']}]};
  const proof={tag_prefixes:['proof']};
  const filters=[{all:[math,{not:proof}]},proof,{all:[{not:math},{not:proof}]}];
  for(const [tags,expected] of [
    [['oa/math/categories'],0],[['oa::cs::algorithms'],0],[['oa/math','proof'],1],
    [['proof/subtype'],1],[['oa/example-topic'],2],[['oa/mathematics'],2],[[],2]]){
    const card={source_tags:tags};
    assert.deepEqual(filters.map(f=>SRS.matchesStudyFilter(card,f,{})),[0,1,2].map(i=>i===expected));
    filters.forEach(f=>SRS.validateStudyFilter(f));
  }
});

test('template JavaScript requires explicit opt-in and runs on the displayed side',()=>{
  const template='<div id="sentence">{{Sentence}}</div><script>document.getElementById("sentence").textContent += "!";</script>';
  assert.throws(()=>SRS.renderV2(template,{Sentence:'hello'}),/JavaScript/);
  assert.throws(()=>SRS.renderV2(template,{Sentence:'hello'},0,false,{allow_javascript:'true'}),/JavaScript/);
  const rendered=SRS.renderV2(template,{Sentence:'hello'},0,false,{allow_javascript:true});
  assert.throws(()=>SRS.templateScriptParts(rendered),/disabled/);
  const {html,scripts}=SRS.templateScriptParts(rendered,true);
  assert.equal(html,'<div id="sentence">hello</div>');
  const node={id:'sentence',textContent:'hello'};
  const side={querySelectorAll:()=>[node]};
  SRS.runTemplateScripts(side,scripts,{});
  assert.equal(node.textContent,'hello!');
  assert.throws(()=>SRS.templateScriptParts('<script src="a.js"></script>',true),/External/);
});

test('Chinese template highlighting handles blank and quoted target words',()=>{
  const template={front:`<div id="exampleSentence">{{Example Sentence}}</div>
<span class="srs-highlight-word" hidden>{{Word}}</span>
<script>
const word = document.querySelector('.srs-highlight-word').textContent;
const sentence = document.getElementById('exampleSentence');
if (word && sentence) sentence.textContent = sentence.textContent.replace(word, () => '（' + word + '）');
</script>`};
  for(const word of ['', '他', '"$&']) {
    const sentence={id:'exampleSentence',textContent:`${word}說${word}`};
    const target={textContent:word};
    const fields={Word:word,'Example Sentence':sentence.textContent,Deck:'',Tags:''};
    const {scripts}=SRS.templateScriptParts(SRS.renderV2(template.front,fields,0,false,{allow_javascript:true}),true);
    const side={querySelector:()=>target,querySelectorAll:()=>[sentence]};
    SRS.runTemplateScripts(side,scripts,{});
    assert.equal(sentence.textContent,word?`（${word}）說${word}`:'說');
  }
});

test('background redraws wait for content checking to finish without cancelling the scan',async()=>{
  const source=viewSource();
  const scan=source.slice(source.indexOf('    async function checkContent('),source.indexOf('    checkButton.onclick='));
  const draw=source.slice(source.indexOf('    async function guardedDraw()'),source.indexOf('\n',source.indexOf('    async function guardedDraw()')));
  const sandbox={setTimeout,checked:[],draws:0};
  vm.createContext(sandbox);
  vm.runInContext(`const ctx={checking:false,busy:false,managerDirty:false,disposed:false,operation:0,pending:false,selectedDeck:null,managing:false,
      async readSources(){return Array.from({length:80},(_,id)=>({id}));},
      message(e){throw e;},scheduleRefresh(){throw Error('Unexpected repeated redraw');}};
    const activeGroup=null,notice={};
    const scanProgress={active:false,results:new Map(),save(){}};function bindScanProgress(){}
    function inScope(){return true;}
    async function rendered(card){checked.push(card.id);await guardedDraw();return card;}
    async function draw(){draws++;}
    function message(e){throw e;}function clearCard(){}
    ${scan}\n${draw}\n ctx.guardedDraw=guardedDraw;globalThis.run=checkContent;`,sandbox);
  await sandbox.run();
  assert.equal(sandbox.checked.length,80);
  assert.equal(sandbox.draws,1);
  assert.equal(vm.runInContext('ctx.checking',sandbox),false);
});

test('scheduled wakeups preserve a running scan and unsaved edits, then refresh when idle',()=>{
  const source=viewSource();
  const timer=source.split('\n').find(line=>line.includes('component.registerInterval(setInterval('));
  const sandbox={Date,callbacks:[],draws:0,setInterval:fn=>{sandbox.callbacks.push(fn);},component:{registerInterval(){}},dayNumber:()=>1};
  vm.createContext(sandbox);
  vm.runInContext(`const ctx={manifest:{timing:{}},shown:null,checking:true,busy:false,managerDirty:false,nextWake:0,timeKey:'1'};function guardedDraw(){draws++;}${timer.slice(0,timer.indexOf('await guardedDraw();'))}`,sandbox);
  sandbox.callbacks[0]();assert.equal(sandbox.draws,0);
  assert.equal(vm.runInContext('ctx.nextWake',sandbox),0);
  vm.runInContext('ctx.checking=false;ctx.managerDirty=true',sandbox);
  sandbox.callbacks[0]();assert.equal(sandbox.draws,0);
  vm.runInContext('ctx.managerDirty=false',sandbox);
  sandbox.callbacks[0]();assert.equal(sandbox.draws,1);
  sandbox.callbacks[0]();assert.equal(sandbox.draws,1);
});

test('content errors group by category, card type and exact error with deterministic card order',()=>{
 const input=[
  {id:'3',group:'z',template_key:'basic',content_error:'Missing field'},
  {id:'2',note_uid:'anki:2',group:'a',template_key:'basic',content_error:'Missing field'},
  {id:'1',note_uid:'anki:1',group:'a',template_key:'basic',content_error:'Missing field'},
  {id:'4',group:'a',template_key:'cloze',content_error:'Missing field'},
  {id:'5',group:'a',template_key:'basic',content_error:'Missing image'},
  {id:'6',group:'a'}];
 const grouped=SRS.groupContentErrors(input);
 assert.deepEqual(grouped.map(c=>c.category),['a','z']);
 assert.deepEqual(grouped[0].groups.map(g=>[g.type,g.error,g.cards.length]),[['basic','Missing field',2],['basic','Missing image',1],['cloze','Missing field',1]]);
 assert.deepEqual(grouped[0].groups[0].cards.map(c=>c.id),['1','2']);
 assert.equal(input[0].id,'3');
});

test('president terms provide fields, preserve multiple terms and derive adjacent presidents',()=>{
 const notes=[{path:'washington.md',filename:'washington',metadata:{name:'George Washington',terms:[{order:1}]}},
 {path:'adams.md',filename:'adams',metadata:{name:'John Adams',hometown:'Massachusetts',terms:[{order:2,dates:'1797-03-04–1801-03-04',term_years:'1797–1801',party:'Federalist',vice_presidents:['Thomas Jefferson']}]}},
 {path:'jefferson.md',filename:'jefferson',metadata:{name:'Thomas Jefferson',terms:[{order:3},{order:4}]}}];
 const prepared=SRS.preparePresidents(notes),adams=prepared.get('adams.md');
 assert.equal(adams.Order,'2');assert.equal(adams['Vice President(s)'],'Thomas Jefferson');
 assert.equal(adams.Term,'1797-03-04–1801-03-04');assert.equal(adams['Term Years'],'1797–1801');
 assert.equal(adams.Party,'Federalist');assert.equal(adams.Predecessor,'George Washington');assert.equal(adams.Successor,'Thomas Jefferson');
 assert.equal(prepared.get('jefferson.md').Order,'3, 4');
 assert.equal(prepared.get('washington.md').Predecessor,'None');
 assert.equal(prepared.get('jefferson.md').Successor,'None');
 assert.equal(notes[1].metadata.Order,undefined);
 assert.throws(()=>SRS.preparePresidents([...notes,{path:'bad.md',metadata:{name:'Other',terms:[{order:2}]}}]),/Duplicate president order/);
});

test('poetry uses its filename without an alias; Chinese CSV preserves a genuinely blank answer',()=>{
 assert.equal(SRS.transformField('title_or_filename',undefined,{filename:'憫農'}),'憫農');
 assert.equal(SRS.transformField('title_or_filename',[],{filename:'憫農'}),'憫農');
 assert.equal(SRS.transformField('title_or_filename',['Other title'],{filename:'憫農'}),'Other title');
 const rows=SRS.indexRows(SRS.parseCSV('anki_note_id,tags,name_en,name_zh,pronunciation,definition\n1003,example oa::managed::list,example-term,,,example definition\n1004,chinese,example root,示例,,\n'));
 assert.equal(rows.get('anki:1004').name_zh,'示例');
 assert.throws(()=>SRS.fieldsFromNote({source:{fields:[{anki:'word2',source:'name_zh',transform:'comma_separated_labels',required:true}]},template:{required_fields:['word2']}},{metadata:rows.get('anki:1003')}),/Missing required field: word2/);
});

test('content check checkpoints survive view replacement, resume unfinished work and invalidate changed sources',()=>{
 const data=new Map(),storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
 let progress=new SRS.ContentCheckProgress(storage,'scan');progress.bind('catalog/config/source-versions');
 progress.active=true;progress.deck='deck';progress.group='vocab';
 progress.results.set('valid',null);progress.results.set('broken','Missing required field: definition');progress.save();
 progress=new SRS.ContentCheckProgress(storage,'scan');progress.bind('catalog/config/source-versions');
 assert.equal(progress.active,true);assert.equal(progress.deck,'deck');assert.equal(progress.group,'vocab');
 assert.equal(progress.results.has('valid'),true);assert.equal(progress.results.get('broken'),'Missing required field: definition');
 assert.equal(progress.results.has('unfinished'),false);
 progress.active=false;progress.save();
 assert.equal(new SRS.ContentCheckProgress(storage,'scan').active,false);
 progress.bind('changed-source-version');assert.equal(progress.results.size,0);assert.equal(progress.active,false);
 progress.results.set('old',null);progress.invalidate();
 assert.equal(new SRS.ContentCheckProgress(storage,'scan').results.size,0);
 const denied=new SRS.ContentCheckProgress({getItem(){throw Error('Denied');},setItem(){throw Error('Denied');}},'scan');
 denied.bind('version');denied.save();
});

test('an interrupted content scan resumes from completed cards after the view is recreated',async()=>{
 const source=viewSource();
 const scan=source.slice(source.indexOf('    async function checkContent('),source.indexOf('    checkButton.onclick='));
 const saved=new Map(),storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)},checked=[];
 async function run(interrupt){
  const progress=new SRS.ContentCheckProgress(storage,'resume');progress.bind('same-sources');
  const sandbox={setTimeout,scanProgress:progress,checked,interrupt};vm.createContext(sandbox);
  vm.runInContext(`const ctx={checking:false,busy:false,managerDirty:false,disposed:false,operation:0,pending:false,selectedDeck:null,managing:false,
      async readSources(){return Array.from({length:60},(_,id)=>({id}));},
      message(e){throw e;},async guardedDraw(){}};
    const activeGroup=null,notice={};
    function bindScanProgress(){}function inScope(){return true;}
    async function rendered(card){
      if(interrupt&&card.id===20){scanProgress.save();ctx.disposed=true;ctx.operation++;return card;}
      checked.push(card.id);return card.id===5?{...card,content_error:'Missing field'}:card;
    }
    ${scan}\nglobalThis.run=checkContent;`,sandbox);
  await sandbox.run();return progress;
 }
 const first=await run(true);assert.equal(first.active,true);assert.equal(first.results.size,20);
 const resumed=await run(false);assert.equal(resumed.active,false);assert.equal(resumed.results.size,60);
 assert.equal(checked.length,60);assert.equal(new Set(checked).size,60);
 assert.equal(resumed.results.get(5),'Missing field');
});

test('content search re-renders cards whose text was dropped even when the scan already recorded them',async()=>{
 const source=viewSource();
 const scan=source.slice(source.indexOf('    async function checkContent('),source.indexOf('    checkButton.onclick='));
 const saved=new Map(),storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
 const progress=new SRS.ContentCheckProgress(storage,'search');progress.bind('same-sources');
 for(let id=0;id<10;id++)progress.results.set(id,null);
 const checked=[],contentCache=new Map([[3,{frontText:'cached'}]]);
 const sandbox={setTimeout,scanProgress:progress,checked,contentCache};vm.createContext(sandbox);
 vm.runInContext(`const ctx={checking:false,busy:false,managerDirty:false,disposed:false,operation:0,pending:false,selectedDeck:null,contentCache,
     async readSources(){return Array.from({length:10},(_,id)=>({id}));},
     message(e){throw e;},async guardedDraw(){}};
   const activeGroup=null,notice={};function bindScanProgress(){}function inScope(){return true;}
   async function rendered(card){checked.push(card.id);contentCache.set(card.id,{frontText:'x'});return card;}
   ${scan}\nglobalThis.run=checkContent;`,sandbox);
 await sandbox.run(null);assert.equal(checked.length,0);
 await sandbox.run(null,true);assert.deepEqual(checked,[0,1,2,4,5,6,7,8,9]);
});

test('metadata loading is restricted by catalog constraints and nested boolean filters',()=>{
 const c={id:'c',group:'vocab',template_key:'read',source:{path:'words.csv'}};
 const needs=q=>SRS.studyFilterNeedsMetadata(c,q,manifest());
 assert.equal(needs({groups:['blocks'],tags:['proof']}),false);
 assert.equal(needs({all:[{groups:['blocks']},{tags:['proof']}]}),false);
 assert.equal(needs({all:[{groups:['vocab']},{tags:['proof']}]}),true);
 assert.equal(needs({any:[{groups:['vocab']},{tags:['proof']}]}),false);
 assert.equal(needs({not:{all:[{groups:['blocks']},{properties:{x:1}}]}}),false);
 assert.equal(needs({not:{tags:['proof']}}),true);
 assert.equal(needs({paths:['elsewhere'],properties:{x:1}}),false);
 assert.equal(needs({groups:['vocab']}),false);
 assert.equal(needs({tags:[],properties:{}}),false);
});

test('catalog cache survives reopening, invalidates changed files, and tolerates unavailable storage',async()=>{
 const name=`catalog-${crypto.randomUUID()}`;
 let reads=0;const load=async()=>{reads++;return [{id:String(reads)}];};
 let cache=await SRS.CatalogCache.open(name,indexedDB);
 assert.equal((await cache.read('cards','mtime-1',load))[0].id,'1');cache.close();
 cache=await SRS.CatalogCache.open(name,indexedDB);
 assert.equal((await cache.read('cards','mtime-1',load))[0].id,'1');assert.equal(reads,1);
 assert.equal((await cache.read('cards','mtime-2',load))[0].id,'2');
 await assert.rejects(cache.read('cards','mtime-3',async()=>{throw Error('missing partition');}),/missing partition/);
 assert.equal((await cache.read('cards','mtime-2',load))[0].id,'2');
 await cache.clear();await cache.read('cards','mtime-2',load);assert.equal(reads,3);cache.close();
 const unavailable=await SRS.CatalogCache.open(name,{open(){throw Error('denied');}});
 await unavailable.read('cards','same',load);await unavailable.read('cards','same',load);assert.equal(reads,5);
 const noStats=await SRS.CatalogCache.open(name,indexedDB);
 await noStats.read('cards',null,load);await noStats.read('cards',null,load);assert.equal(reads,7);noStats.close();
});

test('session cache transfers ownership and records vault/metadata changes for the next owner',()=>{
 const events=new Map(),metadataEvents=new Map();
 const vault={on:(event,fn)=>events.set(event,fn)},metadata={on:(event,fn)=>metadataEvents.set(event,fn)};
 const cache=SRS.ReviewerSessionCache.forVault(vault,metadata);
 assert.equal(SRS.ReviewerSessionCache.forVault(vault,metadata),cache);
 const value={index:'prepared'};cache.save('srs',cache.epoch,value);
 assert.equal(cache.take('srs').value,value);assert.equal(cache.take('srs'),undefined);
 cache.save('srs',cache.epoch,value);
 events.get('modify')({path:'a.md'});events.get('rename')({path:'b.md'},'old.md');
 metadataEvents.get('changed')({path:'c.md'},'file text is not a path');
 assert.deepEqual([...cache.take('srs').changes].sort(),['a.md','b.md','c.md','old.md']);
 const stale=cache.epoch;cache.invalidate();cache.save('srs',stale,value);
 assert.equal(cache.take('srs'),undefined,'explicit invalidation still discards saved runtimes');
 const small=new SRS.ReviewerSessionCache(2);small.save('srs',small.epoch,value);
 small.touch('1');small.touch('2');small.touch('3');
 assert.equal(small.take('srs'),undefined,'too many changes discard the runtime');
});

test('retracting the final answer keeps the index and restores the previous latest state',async()=>{
 const index=await SRS.ReviewIndex.open(`retract-${crypto.randomUUID()}`,'import',timing,indexedDB);
 const first=answer('11111111-1111-4111-8111-111111111111',now-1000);
 const second={...answer('22222222-2222-4222-8222-222222222222',now),was_new:false,parent:first.id};
 const path='reviews/computer-2026-11.jsonl',one=JSON.stringify(first)+'\n',both=one+JSON.stringify(second)+'\n';
 await index.sync([{path,stat:{mtime:1,size:both.length}}],()=>both,new Set(['card-0']));
 assert.equal((await index.latest()).get('card-0').id,second.id);
 assert.equal(await index.retract(second,path,one+JSON.stringify({...second,rating:1})+'\n',one,{mtime:2,size:one.length}),false,'refuses a log the index does not describe');
 const latest=await index.retract(second,path,both,one,{mtime:2,size:one.length});
 assert.equal(latest.id,first.id);assert.equal(latest.day,undefined);
 assert.equal((await index.latest()).get('card-0').id,first.id);
 assert.deepEqual((await index.activityToday(now)).map(e=>e.id),[first.id]);
 const resync=await index.sync([{path,stat:{mtime:2,size:one.length}}],()=>{throw Error('unchanged log reread');},new Set(['card-0']));
 assert.equal(resync.rebuilt,false);assert.equal(resync.readFiles,0);
 assert.equal(await index.retract(first,path,one,'',{mtime:3,size:0}),null);
 assert.equal((await index.latest()).has('card-0'),false);
 assert.equal(await index.introducedToday(now),0);
 index.close();
});

test('reused scheduling index advances learning availability and clears session buries',()=>{
 const m=manifest(),cs=cards([0,0,1]);
 const states=new Map(cs.map(c=>[c.id,{state:c.baseline}]));
 const index=new SRS.SchedulingIndex(cs,states,m,[],now);
 const first=index.queue().cards[0];assert.ok(first);
 const counts=index.counts();index.bury(first.id);index.clearBuried();
 assert.equal(index.queue().cards[0].id,first.id);
 assert.deepEqual(index.counts(),counts);
 const later=now+60*60*1000;assert.equal(index.advance(later),true);
 const fresh=new SRS.SchedulingIndex(cs,states,m,[],later);
 assert.deepEqual(index.counts(),fresh.counts());
 assert.deepEqual(index.queue().cards.map(c=>c.id),fresh.queue().cards.map(c=>c.id));
 assert.equal(index.advance(now+86400000),false,'rollover requires a rebuild');
});

function importedHistory(count){
  return Array.from({length:count},(_,i)=>({format_version:2,kind:'historical_review',id:`anki:col:${i+1}`,collection_key:'col',anki_revlog_id:String(i+1),device_id:device,card_id:'card-0',review_time_ms:i+1,original_review:{id:i+1}}));
}
test('interrupted review indexing resumes inside a log after reopening without replaying committed batches',async()=>{
  const name=`resume-${crypto.randomUUID()}`,events=importedHistory(1200),text=events.map(e=>JSON.stringify(e)+'\n').join('');
  const files=[{path:'history',stat:{mtime:1,size:text.length}}],known=new Set(['card-0']);
  let index=await SRS.ReviewIndex.open(name,'import',timing,indexedDB);
  await assert.rejects(()=>index.sync(files,()=>text,known,{progress:n=>{if(n===500)throw Error('view reloaded');}}),/view reloaded/);
  assert.equal((await index.historyFor('card-0')).length,500);
  assert.equal((await index.get('files','history')).complete,false);
  index.close();index=await SRS.ReviewIndex.open(name,'import',timing,indexedDB);
  const resumed=await index.sync(files,()=>text,known);
  assert.equal(resumed.parsed,700);
  assert.equal((await index.historyFor('card-0')).length,1200);
  assert.equal((await index.sync(files,()=>assert.fail('unchanged file read'),known)).readFiles,0);
  index.close();
});
test('partial review checkpoints detect rewritten prefixes and retain full rebuild behavior',async()=>{
  const index=await SRS.ReviewIndex.open(`rewrite-${crypto.randomUUID()}`,'import',timing,indexedDB);
  const events=importedHistory(600),known=new Set(['card-0']);
  let text=events.map(e=>JSON.stringify(e)+'\n').join('');
  const files=()=>[{path:'history',stat:{mtime:1,size:text.length}}];
  await assert.rejects(()=>index.sync(files(),()=>text,known,{progress:()=>{throw Error('interrupted');}}),/interrupted/);
  events[0].review_time_ms=99;text=events.map(e=>JSON.stringify(e)+'\n').join('');
  const result=await index.sync(files(),()=>text,known);
  assert.equal(result.rebuilt,true);assert.equal(result.parsed,600);
  assert.equal((await index.historyFor('card-0')).find(e=>e.id===events[0].id).review_time_ms,99);
  index.close();
});
test('bulk historical indexing still rejects conflicts atomically and preserves deduplication',async()=>{
  const index=await SRS.ReviewIndex.open(`bulk-${crypto.randomUUID()}`,'import',timing,indexedDB),known=new Set(['card-0']);
  const [one,two]=importedHistory(2),different={...one,review_time_ms:99};
  await assert.rejects(()=>index.ingest([one,different],known),/Conflicting/);
  assert.equal((await index.historyFor('card-0')).length,0);
  await index.ingest([one,one],known);
  assert.equal((await index.historyFor('card-0')).length,1);
  await assert.rejects(()=>index.ingest([two,different],known),/Conflicting/);
  assert.equal((await index.historyFor('card-0')).length,1);
  index.close();
});

test('catalog journal recovers interrupted writes and rejects conflicting manifests',async()=>{
  const files=new Map([['data/manifest.json',JSON.stringify({revision:'a'})]]);
  let fail=true;
  const storage={read:async p=>files.get(p)??null,remove:async p=>files.delete(p),write:async(p,t)=>{if(p.includes('cards/')&&fail){fail=false;throw Error('interrupted');}files.set(p,t);}};
  const publisher=new SRS.CatalogPublisher(storage,'data');
  await assert.rejects(publisher.publish({revision:'a'},{revision:'b'},{'notes/notes-00000.json':[{id:'n'}],'cards/cards-00000.json':[{id:'c',note_id:'n'}]}),/interrupted/);
  assert.equal(JSON.parse(files.get('data/manifest.json')).revision,'a');
  assert.equal(await publisher.recover(),true);
  assert.equal(JSON.parse(files.get('data/manifest.json')).revision,'b');
  assert.equal(await publisher.recover(),false);
  await assert.rejects(publisher.publish({revision:'a'},{revision:'c'},{}),/changed/);
  await assert.rejects(publisher.publish({revision:'b'},{revision:'c'},{'../bad':[]}),/partition/);
});

function maintenanceFixture(){
  const files=new Map(),reads=[],writes=[];let clock=1;
  const put=(path,text)=>files.set(path,{text:typeof text==='string'?text:JSON.stringify(text),mtime:clock++});
  const rule={sources:['words.csv'],profile:'p',templates:['read'],fields:[{name:'Front',source:'word',transform:'text'}]};
  const template={key:'read',enabled:true,front:'{{Front}}',back:'',required_fields:['Front']};
  put('srs/config/sources.json',{format_version:1,rules:{words:rule}});
  put('srs/config/cards.json',{format_version:1,rules:{words:{profile:'p',templates:['read']}},groups:{words:{templates:[template]}}});
  put('srs/config/decks.json',{format_version:1,decks:{}});put('srs/config/profile-rules.json',{format_version:1,rules:[]});
  const profileDocs=SRS.splitProfiles({p:{settings:options,reviews_per_day:200}},'p');
  put('srs/config/profiles.json',profileDocs.profiles);put('srs/data/weights.json',profileDocs.weights);
  put('srs/data/manifest.json',{...manifest(),revision:'initial',catalog_layout:'flat',partition_count:1,note_partition_count:1});put('srs/data/cards/cards-00000.json',[]);put('srs/data/notes/notes-00000.json',[]);
  put('words.csv','anki_note_id,word\n1,one\n');
  const info=(path,f)=>({path,file:true,mtime:f.mtime,size:f.text.length});
  const io={read:async path=>{reads.push(path);return files.get(path)?.text??null;},write:async(path,text)=>{writes.push(path);put(path,text);},remove:async path=>files.delete(path),files:()=>[...files].map(([p,f])=>info(p,f)),stat:path=>files.has(path)?info(path,files.get(path)):[...files.keys()].some(p=>p.startsWith(path+'/'))?{path,file:false}:null,
    metadata:async(path,text)=>JSON.parse(text.match(/^---\n([\s\S]*?)\n---/)[1]),
    replace:async(path,expected,text)=>{assert.equal(files.get(path).text,expected);writes.push(path);put(path,text);}};
  const cache={rows:new Map(),async get(key){return this.rows.get(key);},async put(key,value){this.rows.set(key,structuredClone(value));}};
  const engine=opts=>new SRS.CardMaintenance(io,'srs',cache,{now:()=>now,...opts});
  const json=path=>JSON.parse(files.get(path).text);
  return {files,put,io,cache,engine,json,reads,writes,rule,template};
}

test('maintenance refresh preserves identities and baseline, and unchanged checkpoint skips catalog/source reads',async()=>{
  const f=maintenanceFixture(),engine=f.engine(),plan=await engine.plan();assert.equal(plan.result.added,1);await engine.apply(plan);
  const card=f.json('srs/data/cards/cards-00000.json')[0],note=f.json('srs/data/notes/notes-00000.json')[0];
  assert.equal(card.note_id,note.id);assert.equal(note.uid,'anki:1');assert.equal(card.added_at,new Date(now).toISOString());assert.equal(card.baseline.reps,0);
  assert.equal(card.id,await SRS.maintenanceCardId('words','anki:1','read'));
  assert.equal(card.source,undefined);assert.equal(note.locator.fields,undefined);
  const second=f.engine(),noChange=await second.plan();assert.equal(noChange.result.added,0);await second.apply(noChange);
  f.reads.length=0;const warm=await f.engine().plan();assert.equal(warm.result.scan.parsed_files,0);
  assert.ok(!f.reads.includes('words.csv'));assert.ok(!f.reads.some(p=>p.includes('/cards/')||p.includes('/notes/')));
  assert.deepEqual(f.json('srs/data/cards/cards-00000.json')[0],card);
});

test('maintenance seeds CSV IDs, opts structural notes in, and puts block markers immediately below quote',async()=>{
  const f=maintenanceFixture();f.put('words.csv','anki_note_id,word\n,new\n');let e=f.engine();await e.apply(await e.plan());assert.match(f.files.get('words.csv').text,/srs_note_id/);
  const first=f.json('srs/data/cards/cards-00000.json')[0].id;await f.engine().apply(await f.engine().plan());assert.equal(f.json('srs/data/cards/cards-00000.json')[0].id,first);
  f.put('srs/config/sources.json',{format_version:1,rules:{words:{...f.rule,sources:['notes']}}});
  f.put('notes/no.md','---\n{"word":"not opted in"}\n---\n');f.put('notes/yes.md','---\n{"anki_note_id":2,"word":"yes"}\n---\n');
  const plan=await f.engine().plan();assert.equal(plan.result.added,1);assert.equal(plan.files['notes/notes-00000.json'].length,2);
  const g=maintenanceFixture();g.put('srs/config/sources.json',{format_version:1,rules:{words:{...g.rule,sources:['blocks'],kind:'block',fields:[{name:'Front',source:'$front',transform:'text'}]}}});
  g.put('blocks/a.md','> [!anki]- Question\n> #tag\n\n');g.io.metadata=async()=>({});await g.engine().plan();assert.match(g.files.get('blocks/a.md').text,/> #tag\n<!-- SRS-ID: [^\n]+ -->\n\n/);
});

test('delete retired lists only retired cards, flags deleted notes and history, and rejects incomplete roots',async()=>{
  const f=maintenanceFixture();f.put('words.csv','anki_note_id,word\n,one\n,two\n,three\n');let e=f.engine();await e.apply(await e.plan());const cards=f.json('srs/data/cards/cards-00000.json');
  assert.equal((await f.engine().plan('delete')).result.candidates.length,0,'active cards are never candidates');
  const csv=f.files.get('words.csv').text.split(/\r?\n/);
  f.put('srs/data/reviews/computer-2026-11.jsonl',JSON.stringify({kind:'card_settings',card_id:cards[0].id})+'\n');
  // Rows one and two are deleted; row three stays but stops generating (template filter).
  f.put('words.csv',[csv[0],csv[3],''].join('\n'));
  const config=f.json('srs/config/cards.json');config.groups.words.templates[0].when={properties:{word:'never'}};f.put('srs/config/cards.json',config);
  e=f.engine();await e.apply(await e.plan());assert.ok(f.json('srs/data/cards/cards-00000.json').every(c=>c.retired));
  e=f.engine();const plan=await e.plan('delete');const by=new Map(plan.result.candidates.map(c=>[c.card_id,c]));
  assert.deepEqual([...by.values()].map(c=>[c.gone,c.history]),[[true,true],[true,false],[false,false]]);
  await assert.rejects(e.apply(plan),/Choose which/);
  await assert.rejects(Promise.resolve().then(()=>e.selectDeletion(plan,['not-listed'])),/Only listed/);
  const chosen=e.selectDeletion(plan,[cards[1].id]);assert.equal(chosen.result.deleted_cards,1);assert.deepEqual(chosen.result.deleted.map(c=>c.card_id),[cards[1].id]);assert.equal(chosen.result.deleted_notes,1);
  await e.apply(chosen);assert.deepEqual(f.json('srs/data/cards/cards-00000.json').map(c=>c.id),[cards[0].id,cards[2].id]);
  assert.equal(f.json('srs/data/notes/notes-00000.json').length,2);
  f.files.delete('words.csv');await assert.rejects(f.engine().plan('delete'),/Source unavailable/);
});

test('sync all retires and restores across sources, keeping card identity and history',async()=>{
  const f=maintenanceFixture();let e=f.engine();await e.apply(await e.plan());
  const [card]=f.json('srs/data/cards/cards-00000.json');
  const config=f.json('srs/config/cards.json');config.groups.words.templates[0].when={properties:{word:'one'}};f.put('srs/config/cards.json',config);
  f.put('words.csv','anki_note_id,word\n1,other\n');
  e=f.engine();let plan=await e.plan();assert.equal(plan.result.retired,1);assert.deepEqual(plan.result.retired_cards.map(c=>c.card_id),[card.id]);await e.apply(plan);
  assert.equal(f.json('srs/data/cards/cards-00000.json')[0].retired,true);
  f.put('words.csv','anki_note_id,word\n1,one\n');
  e=f.engine();plan=await e.plan();assert.equal(plan.result.restored,1);assert.equal(plan.result.added,0,'a returning note restores its card instead of adding one');
  assert.deepEqual(plan.result.restored_cards.map(c=>[c.card_id,c.rule,c.source]),[[card.id,'words','words.csv']]);assert.deepEqual([plan.result.added_cards,plan.result.updated_cards,plan.result.retired_cards],[[],[],[]]);await e.apply(plan);
  const cards=f.json('srs/data/cards/cards-00000.json');assert.equal(cards.length,1);assert.equal(cards[0].retired,undefined);assert.deepEqual(cards[0].baseline,card.baseline);
});

test('sync all skips retirement while a source is unavailable but still adds',async()=>{
  const f=maintenanceFixture(),sources=f.json('srs/config/sources.json');
  sources.rules.words.sources.push('other.csv');f.put('srs/config/sources.json',sources);f.put('other.csv','anki_note_id,word\n2,two\n');
  let e=f.engine();await e.apply(await e.plan());
  f.files.delete('other.csv');f.put('words.csv','anki_note_id,word\n3,three\n');
  e=f.engine();const plan=await e.plan();
  assert.equal(plan.result.added,1);assert.equal(plan.result.retired,0);assert.deepEqual(plan.result.retirement_skipped,['other.csv']);
  assert.match(SRS.maintenanceSummary(plan.result,{}),/Retirement skipped: source unavailable \(other\.csv\)/);
});

test('rule sync retires cards from a deleted file and leaves other rules alone',async()=>{
  const f=maintenanceFixture(),sources=f.json('srs/config/sources.json');
  sources.rules.words.sources=['notes'];sources.rules.other={...f.rule,sources:['other.csv']};f.put('srs/config/sources.json',sources);
  const cfg=f.json('srs/config/cards.json');cfg.rules.other={profile:'p',templates:['read']};cfg.groups.other={templates:[f.template]};f.put('srs/config/cards.json',cfg);
  f.put('notes/a.md','---\n{"anki_note_id":1,"word":"a"}\n---\n');f.put('notes/b.md','---\n{"anki_note_id":2,"word":"b"}\n---\n');f.put('other.csv','anki_note_id,word\n3,three\n');
  let e=f.engine();await e.apply(await e.plan());
  f.files.delete('notes/b.md');f.put('other.csv','anki_note_id,word\n');
  e=f.engine({rule:'words'});const plan=await e.plan();assert.equal(plan.result.retired,1);await e.apply(plan);
  const cards=f.json('srs/data/cards/cards-00000.json'),notes=f.json('srs/data/notes/notes-00000.json');
  const uid=card=>notes.find(n=>n.id===card.note_id).uid;
  assert.deepEqual(cards.filter(c=>c.retired).map(uid),['anki:2']);
  await assert.rejects(f.engine({rule:'missing'}).plan(),/Unknown source rule/);
});

test('maintenance rejects stale apply and duplicate identities without catalog writes',async()=>{
  const f=maintenanceFixture(),e=f.engine(),plan=await e.plan();f.put('words.csv','anki_note_id,word\n1,changed\n');await assert.rejects(e.apply(plan),/changed/);assert.equal(f.json('srs/data/cards/cards-00000.json').length,0);
  f.put('words.csv','anki_note_id,word\n1,one\n1,two\n');await assert.rejects(f.engine().plan(),/Duplicate source identity/);
  await assert.rejects(f.engine({cancelled:()=>true}).plan(),/cancelled/);
});

test('maintenance filters conditional geography fronts and generates one card per cloze number',async()=>{
  const f=maintenanceFixture();f.template.front='{{#Front}}{{Front}}{{/Front}}';f.put('words.csv','anki_note_id,word\n1,\n2,yes\n');let config=f.json('srs/config/cards.json');config.groups.words.templates=[f.template];f.put('srs/config/cards.json',config);assert.equal((await f.engine().plan()).result.added,1);
  f.template.front='{{cloze:Front}}';config.groups.words.templates=[f.template];f.put('srs/config/cards.json',config);f.put('words.csv','anki_note_id,word\n1,{{c1::one}} and {{c3::three}}\n');const plan=await f.engine().plan();assert.equal(plan.result.added,2);assert.deepEqual(plan.files['cards/cards-00000.json'].map(c=>c.cloze),[1,3]);
});

test('maintenance batches type changes and preserves card IDs, note IDs, history and timestamps',async()=>{
  const f=maintenanceFixture();let e=f.engine();await e.apply(await e.plan());const before=f.json('srs/data/cards/cards-00000.json')[0];
  const sources=f.json('srs/config/sources.json');sources.rules.other={...f.rule,sources:['other.csv']};f.put('srs/config/sources.json',sources);
  const config=f.json('srs/config/cards.json');config.rules.other={profile:'p',templates:['read']};config.groups.other={templates:[{...f.template}]};f.put('srs/config/cards.json',config);f.put('other.csv',f.files.get('words.csv').text);f.put('words.csv','anki_note_id,word\n');
  let calls=0;e=f.engine({chooseMapping:async plan=>{calls++;assert.equal(plan.notes,1);return {read:'read'};}});const plan=await e.plan();assert.equal(plan.result.added,0);assert.equal(plan.result.updated_cards.length,plan.result.updated,'converted cards are listed as updated');await e.apply(plan);assert.equal(calls,1);
  const after=f.json('srs/data/cards/cards-00000.json')[0];assert.equal(after.id,before.id);assert.equal(after.note_id,before.note_id);assert.equal(after.added_at,before.added_at);assert.deepEqual(after.baseline,before.baseline);assert.equal(f.json('srs/data/notes/notes-00000.json')[0].rule_id,'other');
});

test('maintenance validates identities and UUIDv5 matches Python reference',async()=>{
  assert.equal(SRS.maintenanceIdentity({anki_note_id:'00123',srs_note_id:'garbage'}),'anki:123');assert.throws(()=>SRS.maintenanceIdentity({anki_note_id:'-1'}));assert.throws(()=>SRS.maintenanceIdentity({srs_note_id:'bad'}));
  assert.equal(await SRS.maintenanceCardId('words','anki:1','read'),'8756ff58-0f9f-5c7d-a1ec-b8d9f77b173b');
});

test('maintenance reuses touched identical files, reparses edits, and refuses additions during scanning',async()=>{
  const f=maintenanceFixture();let e=f.engine();await e.apply(await e.plan());await f.engine().plan();
  f.put('words.csv',f.files.get('words.csv').text);let plan=await f.engine().plan();assert.equal(plan.result.scan.parsed_files,0);assert.equal(plan.result.scan.hashed_files,1);
  f.put('words.csv','anki_note_id,word\n1,one\n2,two\n');plan=await f.engine().plan();assert.equal(plan.result.added,1);assert.equal(plan.result.scan.parsed_files,1);
  f.put('srs/config/sources.json',{format_version:1,rules:{words:{...f.rule,sources:['notes']}}});f.put('notes/a.md','---\n{"anki_note_id":1,"word":"one"}\n---\n');
  await assert.rejects(f.engine({progress:()=>f.put('notes/b.md','---\n{"anki_note_id":2,"word":"two"}\n---\n')}).plan(),/changed during scan/);
});

test('structural seeding changes only the blank opt-in and retains an existing Anki identity',async()=>{
  const f=maintenanceFixture();f.io.metadata=async(path,text)=>text.includes('anki_note_id:')?{anki_note_id:3,srs_note_id:null,word:'three'}:{srs_note_id:null,word:'one'};
  f.put('note.md','---\nsrs_note_id:\nword: one\n---\nBody\n');const e=f.engine();const records=await e.source('note.md',f.rule,true);assert.equal(records.length,1);assert.match(records[0].identity,/^local:/);assert.match(f.files.get('note.md').text,/word: one\n---\nBody\n$/);
  f.put('anki.md','---\nanki_note_id: 3\nsrs_note_id:\nword: three\n---\n');const original=f.files.get('anki.md').text;const existing=await e.source('anki.md',f.rule,true);assert.equal(existing[0].identity,'anki:3');assert.equal(f.files.get('anki.md').text,original);
});

test('mapping cancellation and retirement retain history; retired cards are listed for deletion',async()=>{
  const f=maintenanceFixture();let e=f.engine();await e.apply(await e.plan());const before=f.files.get('srs/data/cards/cards-00000.json').text;
  const sources=f.json('srs/config/sources.json');sources.rules.other={...f.rule,sources:['other.csv']};f.put('srs/config/sources.json',sources);const cfg=f.json('srs/config/cards.json');cfg.rules.other={profile:'p',templates:['read']};cfg.groups.other={templates:[f.template]};f.put('srs/config/cards.json',cfg);f.put('other.csv',f.files.get('words.csv').text);f.put('words.csv','anki_note_id,word\n');
  await assert.rejects(f.engine({chooseMapping:()=>null}).plan(),/cancelled/);assert.equal(f.files.get('srs/data/cards/cards-00000.json').text,before);
  e=f.engine({chooseMapping:()=>({read:null})});const mapped=await e.plan();assert.equal(mapped.result.retired_cards.length,1,'cards retired in the mapping dialog are listed');await e.apply(mapped);const cards=f.json('srs/data/cards/cards-00000.json');assert.equal(cards.length,2);assert.equal(cards[0].retired,true);f.put('other.csv','anki_note_id,word\n');const retired=await f.engine().plan('delete');assert.deepEqual(retired.result.candidates.map(c=>[c.card_id,c.gone]),[[cards[0].id,true]]);
});

test('maintenance parses real YAML without require or Obsidian module access',async()=>{
  // The library is ES modules, which have no require; js-yaml is imported as a module.
  const source=fs.readFileSync(require('node:path').join(__dirname,'../browser/browser-maintenance.js'),'utf8');
  assert.doesNotMatch(source,/\brequire\s*\(/);
  const text=`---
anki_note_id: 1001
aliases:
  - 示例別名
srs_note_id:
map: '![[attachments/map.svg]]'
terms:
  - order: 2
    party: Federalist
text: |-
  First line
  Second line
---
Body
`;
  const metadata=SRS.maintenanceMetadata('note.md',text);
  assert.equal(metadata.anki_note_id,1001);assert.equal(metadata.aliases[0],'示例別名');assert.equal(metadata.srs_note_id,null);assert.equal(metadata.terms[0].order,2);assert.equal(metadata.text,'First line\nSecond line');assert.equal(metadata.map,'![[attachments/map.svg]]');
  assert.equal(Object.keys(SRS.maintenanceMetadata('ordinary.md','No frontmatter')).length,0);
  assert.throws(()=>SRS.maintenanceMetadata('bad.md','---\nkey: [broken\n---\n'),/Invalid frontmatter: bad.md/);
  assert.throws(()=>SRS.maintenanceMetadata('list.md','---\n- value\n---\n'),/expected a mapping/);
  const f=maintenanceFixture();f.io.metadata=async(path,text)=>SRS.maintenanceMetadata(path,text);
  f.put('note.md','---\nsrs_note_id:\nword: one\n---\nBody\n');
  const result=await f.engine().source('note.md',f.rule,true);assert.equal(result.length,1);assert.match(result[0].identity,/^local:/);
});

test('sync and delete retired share source parsing in either order without persisting note content',async()=>{
  for(const firstPrune of [false,true]){
    const f=maintenanceFixture();f.io.metadata=async(path,text)=>SRS.maintenanceMetadata(path,text);
    f.put('srs/config/sources.json',{format_version:1,rules:{words:{...f.rule,sources:['notes']}}});
    f.put('notes/a.md','---\nanki_note_id: 1\nword: private-source-content\n---\nPrivate body\n');
    let parses=0;const metadata=f.io.metadata;f.io.metadata=async(...args)=>{parses++;return metadata(...args);};
    const first=f.engine();let plan=await first.plan(firstPrune?'delete':'sync');if(firstPrune)plan=first.selectDeletion(plan,[]);await first.apply(plan);
    assert.equal(parses,1);f.reads.length=0;
    const second=await f.engine().plan(firstPrune?'sync':'delete');
    assert.equal(parses,1);assert.equal(second.result.scan.parsed_files,0);assert.equal(second.result.scan.reused_files,1);
    assert.ok(!f.reads.includes('notes/a.md'),'other operation does not reread source');
    const saved=JSON.stringify([...f.cache.rows]);assert.ok(!saved.includes('private-source-content'));assert.ok(!saved.includes('Private body'));
  }
});

test('delete-first sharing still lets sync seed missing CSV, structural, and block IDs',async()=>{
  for(const kind of ['csv','markdown','block']){
    const f=maintenanceFixture();f.io.metadata=async(path,text)=>SRS.maintenanceMetadata(path,text);
    const rule=kind==='csv'?f.rule:{...f.rule,sources:['notes'],...(kind==='block'?{kind:'block',fields:[{name:'Front',source:'$front',transform:'text'}]}:{})};
    f.put('srs/config/sources.json',{format_version:1,rules:{words:rule}});
    const path=kind==='csv'?'words.csv':'notes/a.md';
    const original=kind==='csv'?'word\nnew\n':kind==='markdown'?'---\nsrs_note_id:\nword: new\n---\n':'> [!anki]- new\n> #tag\n\n';f.put(path,original);
    await f.engine().plan('delete');assert.equal(f.files.get(path).text,original,'delete retired does not seed IDs');
    const refresh=f.engine(),plan=await refresh.plan();assert.equal(plan.result.added,1);assert.equal(plan.result.scan.parsed_files,1);assert.notEqual(f.files.get(path).text,original);
    await refresh.apply(plan);f.reads.length=0;const prune=await f.engine().plan('delete');assert.equal(prune.result.scan.parsed_files,0);assert.ok(!f.reads.includes(path));
  }
});

test('shared identity cache survives generation changes and touched-identical files',async()=>{
  const f=maintenanceFixture();let e=f.engine();await e.apply(await e.plan());
  const config=f.json('srs/config/cards.json');config.groups.words.templates[0].front='Updated {{Front}}';f.put('srs/config/cards.json',config);
  f.reads.length=0;let plan=await f.engine().plan('delete');assert.equal(plan.result.scan.parsed_files,0);assert.ok(!f.reads.includes('words.csv'));
  plan=await f.engine().plan();assert.equal(plan.result.scan.parsed_files,1,'changed generation inputs need reevaluation');
  f.put('words.csv',f.files.get('words.csv').text);plan=await f.engine().plan('delete');assert.equal(plan.result.scan.parsed_files,0);assert.equal(plan.result.scan.hashed_files,1);
  f.reads.length=0;plan=await f.engine().plan();assert.equal(plan.result.scan.parsed_files,0);assert.ok(!f.reads.includes('words.csv'));
  f.put('words.csv','anki_note_id,word\n1,changed\n2,two\n');await f.engine().plan('delete');f.reads.length=0;plan=await f.engine().plan();assert.equal(plan.result.added,1);assert.equal(plan.result.scan.parsed_files,0);assert.ok(!f.reads.includes('words.csv'));
});

test('shared maintenance scans survive closing and reopening IndexedDB',async()=>{
  const f=maintenanceFixture(),identity='shared-maintenance-'+crypto.randomUUID();
  let persistent=await SRS.MaintenanceCache.open(identity,indexedDB);
  f.cache.get=key=>persistent.get(key);f.cache.put=(key,value)=>persistent.put(key,value);
  let e=f.engine();await e.apply(await e.plan());persistent.close();persistent=await SRS.MaintenanceCache.open(identity,indexedDB);
  try{f.reads.length=0;const plan=await f.engine().plan('delete');assert.equal(plan.result.scan.parsed_files,0);assert.equal(plan.result.scan.reused_files,1);assert.ok(!f.reads.includes('words.csv'));}finally{persistent.close();}
});

 test('interval labels use study days for reviews and interday learning',()=>{
  const stamp=Date.parse('2026-11-15T20:00:00Z');
  const today=SRS.dayNumber(stamp,timing);
  const due=SRS.studyDayStart(today+2,timing);
  assert.equal(SRS.reviewIntervalLabel({queue:2,scheduled_days:2,due},stamp,timing),'2d');
  assert.equal(SRS.reviewIntervalLabel({queue:3,anki_due:today+2,scheduled_days:0,due},stamp,timing),'2d');
  assert.equal(SRS.reviewIntervalLabel({queue:1,due:stamp+600000},stamp,timing),'10m');
  const dst=Date.parse('2026-03-07T21:00:00Z'),day=SRS.dayNumber(dst,timing);
  assert.equal(SRS.reviewIntervalLabel({queue:2,scheduled_days:2,due:SRS.studyDayStart(day+2,timing)},dst,timing),'2d');
});

test('file sync adds and retires only selected CSV cards, retaining and restoring identity/history',async()=>{
  const f=maintenanceFixture();
  const sources=f.json('srs/config/sources.json');sources.rules.words.sources.push('other.csv');f.put('srs/config/sources.json',sources);
  f.put('other.csv','anki_note_id,word\n2,two\n');
  let e=f.engine();await e.apply(await e.plan());
  const before=f.json('srs/data/cards/cards-00000.json');
  const first=before.find(c=>c.id=== '8756ff58-0f9f-5c7d-a1ec-b8d9f77b173b');
  first.baseline.reps=10;f.put('srs/data/cards/cards-00000.json',before);
  const other=before.find(c=>c.id!==first.id);
  f.put('other.csv','anki_note_id,word\n2,two\n4,four\n');
  f.put('words.csv','anki_note_id,word\n3,three\n');
  e=f.engine({sourcePath:'words.csv'});const plan=await e.plan();
  assert.equal(plan.result.added,1);assert.equal(plan.result.retired,1);await e.apply(plan);
  let cards=f.json('srs/data/cards/cards-00000.json');
  assert.equal(cards.length,3);assert.deepEqual(cards.find(c=>c.id===other.id),other);
  assert.equal(cards.find(c=>c.id===first.id).retired,true);
  assert.deepEqual(cards.find(c=>c.id===first.id).baseline,first.baseline);
  f.put('words.csv','anki_note_id,word\n1,one\n3,three\n');
  e=f.engine({sourcePath:'words.csv'});await e.apply(await e.plan());
  cards=f.json('srs/data/cards/cards-00000.json');assert.equal(cards.length,3);
  assert.equal(cards.find(c=>c.id===first.id).retired,undefined);
  assert.equal(cards.find(c=>c.id===first.id).added_at,first.added_at);
});


test('file sync refuses retirement when an identity moved to another source file',async()=>{
  const f=maintenanceFixture(),sources=f.json('srs/config/sources.json');
  sources.rules.words.sources.push('other.csv');f.put('srs/config/sources.json',sources);
  f.put('other.csv','anki_note_id,word\n');let e=f.engine();await e.apply(await e.plan());
  const before=f.files.get('srs/data/cards/cards-00000.json').text;
  f.put('words.csv','anki_note_id,word\n');f.put('other.csv','anki_note_id,word\n1,one\n');
  await assert.rejects(f.engine({sourcePath:'words.csv'}).plan(),/moved/);
  assert.equal(f.files.get('srs/data/cards/cards-00000.json').text,before);
});

test('file sync retires disabled templates and preserves other source cards',async()=>{
  const f=maintenanceFixture();let e=f.engine();await e.apply(await e.plan());
  const config=f.json('srs/config/cards.json');config.groups.words.templates[0].enabled=false;f.put('srs/config/cards.json',config);
  e=f.engine({sourcePath:'words.csv'});const plan=await e.plan();assert.equal(plan.result.retired,1);
  await e.apply(plan);assert.equal(f.json('srs/data/cards/cards-00000.json')[0].retired,true);
});

test('file sync shares generation cache and does not parse unrelated edits when adding',async()=>{
  const f=maintenanceFixture(),sources=f.json('srs/config/sources.json');
  sources.rules.words.sources.push('other.csv');f.put('srs/config/sources.json',sources);
  f.put('other.csv','anki_note_id,word\n2,two\n');let e=f.engine();await e.apply(await e.plan());
  f.put('other.csv','anki_note_id,word\n2,changed\n');
  f.put('words.csv','anki_note_id,word\n1,one\n3,three\n');f.reads.length=0;
  e=f.engine({sourcePath:'words.csv'});const plan=await e.plan();
  assert.equal(plan.result.added,1);assert.equal(plan.result.scan.parsed_files,1);
  assert.ok(!f.reads.includes('other.csv'));
  f.put('other.csv','anki_note_id,word\n2,changed again\n');
  await assert.rejects(e.apply(plan),/changed/);
  e=f.engine({sourcePath:'words.csv'});const retry=await e.plan();
  assert.equal(retry.result.scan.parsed_files,0);assert.equal(retry.result.scan.reused_files,1);
  await e.apply(retry);
});

test('source file picker lists only refresh-eligible paths, groups shared files and reads no content',()=>{
  const f=maintenanceFixture();
  f.put('notes/a.md','unread');f.put('notes/b.md','unread');f.put('notes/nested/c.md','unread');
  f.put('notes/image.png','unread');f.put('unrelated.md','unread');
  const rules={words:f.rule,shared:{...f.rule},structural:{...f.rule,sources:['notes'],recursive:false,filenames:['a']}};
  const choices=SRS.maintenanceFileChoices(rules,f.io);
  assert.deepEqual(choices,[{path:'notes/a.md',rules:['structural']},{path:'words.csv',rules:['words','shared']}]);
  assert.equal(f.reads.length,0);assert.equal(f.writes.length,0);
  rules.structural.kind='block';
  assert.deepEqual(SRS.maintenanceFileChoices(rules,f.io).map(f=>f.path),['notes/a.md','notes/b.md','words.csv']);
  rules.structural.recursive=true;
  assert.ok(SRS.maintenanceFileChoices(rules,f.io).some(f=>f.path==='notes/nested/c.md'));
});

test('source row sync publishes multiple selected files together and leaves other files alone',async()=>{
  const f=maintenanceFixture(),sources=f.json('srs/config/sources.json');
  sources.rules.words.sources.push('second.csv','third.csv');f.put('srs/config/sources.json',sources);
  f.put('second.csv','anki_note_id,word\n2,two\n');f.put('third.csv','anki_note_id,word\n3,three\n');
  const engine=f.engine({sourcePath:['words.csv','second.csv']});const plan=await engine.plan();
  assert.equal(plan.result.added,2);await engine.apply(plan);
  assert.equal(f.json('srs/data/cards/cards-00000.json').length,2);
  assert.ok(!f.reads.includes('third.csv'));
});

test('review keys follow Anki: Space reveals, then 1-4 or Space rate',()=>{
  const el=sel=>({closest:q=>q.split(',').some(part=>part.trim().startsWith(sel))?{}:null});
  const key=(k,extra={})=>({key:k,code:k===' '?'Space':/^\d$/.test(k)?`Digit${k}`:k,target:el('div'),...extra});
  assert.equal(SRS.reviewKey(key(' '),false),'reveal');
  assert.equal(SRS.reviewKey(key('Enter'),false),'reveal');
  assert.equal(SRS.reviewKey(key('1'),false),null);
  assert.deepEqual(['1','2','3','4'].map(k=>SRS.reviewKey(key(k),true)),['again','hard','good','easy']);
  assert.equal(SRS.reviewKey(key(' '),true),'good');
  assert.equal(SRS.reviewKey(key('5'),true),null);
  assert.equal(SRS.reviewKey(key('1',{ctrlKey:true}),true),null);
  assert.equal(SRS.reviewKey(key(' ',{repeat:true}),false),null);
  assert.equal(SRS.reviewKey(key('2',{target:el('input')}),true),null);
  assert.equal(SRS.reviewKey(key(' ',{target:el('button')}),false),null);
  assert.equal(SRS.reviewKey(key('2',{target:el('button')}),true),'hard');
  // Learned keys replace built-in meanings and only act in their phase.
  const bindings={reveal:['key:PageDown'],good:['key:PageDown'],again:['key:PageUp'],undo:['key:Digit1']};
  assert.equal(SRS.reviewKey(key('PageDown'),false,bindings),'reveal');
  assert.equal(SRS.reviewKey(key('PageDown'),true,bindings),'good');
  assert.equal(SRS.reviewKey(key('PageUp'),false,bindings),null);
  assert.equal(SRS.reviewKey(key('1'),true,bindings),'undo');
  assert.equal(SRS.reviewKey(key('2'),true,bindings),'hard');
});
test('controller buttons use standard defaults until a device learns its own',()=>{
  assert.equal(SRS.reviewInputAction('pad:0',false),'reveal');
  assert.equal(SRS.reviewInputAction('pad:0',true),'good');
  assert.deepEqual(['pad:1','pad:2','pad:3'].map(id=>SRS.reviewInputAction(id,true)),['again','hard','easy']);
  assert.equal(SRS.reviewInputAction('pad:1',false),null);
  assert.equal(SRS.reviewInputAction('pad:9',true),null);
  const learned={undo:['pad:0']};
  assert.equal(SRS.reviewInputAction('pad:0',true,learned),'undo');
  assert.equal(SRS.reviewInputAction('pad:1',true,learned),'again');
  assert.equal(SRS.reviewInputName('pad:0'),'Controller A (button 0)');
  assert.equal(SRS.reviewInputName('pad:20'),'Controller button 20');
  assert.equal(SRS.reviewInputName('key:KeyJ'),'J');
  assert.equal(SRS.reviewInputName('key:ArrowRight'),'ArrowRight');
});
test('learning a review input frees it only from actions in the same phase',()=>{
  let b=SRS.bindReviewInput({},'reveal','pad:5');
  b=SRS.bindReviewInput(b,'good','pad:5');
  assert.deepEqual(b,{reveal:['pad:5'],good:['pad:5']});
  b=SRS.bindReviewInput(b,'again','pad:5');
  assert.deepEqual(b,{reveal:['pad:5'],again:['pad:5']});
  b=SRS.bindReviewInput(b,'undo','pad:5');
  assert.deepEqual(b,{undo:['pad:5']});
  assert.deepEqual(SRS.bindReviewInput({good:['key:KeyG']},'good','key:KeyG'),{good:['key:KeyG']});
});
test('review swipes require a deliberate horizontal gesture',()=>{
  assert.equal(SRS.reviewSwipe(-100,10,300),'left');
  assert.equal(SRS.reviewSwipe(100,-10,300),'right');
  for(const args of [[40,0,100],[100,80,200],[100,0,1000],[0,100,200]])assert.equal(SRS.reviewSwipe(...args),null);
});
test('answer compaction retains changed blocks and hides repeated question content',()=>{
  const node=html=>({innerHTML:html,hidden:false});
  const repeated=node('<b>Question</b>'),cloze=node('[…]'),image={hidden:false,outerHTML:'<img src="/map.svg">'};
  const front={hidden:false,querySelectorAll:s=>s==='img'?[image]:[repeated,cloze]};
  const back={querySelectorAll:s=>s==='img'?[image]:[node('<b>Question</b>'),node('Revealed answer')]};
  SRS.compactReviewAnswer(front,back,false);
  assert.equal(repeated.hidden,true);assert.equal(cloze.hidden,false);assert.equal(image.hidden,true);assert.equal(front.hidden,false);
  SRS.compactReviewAnswer(front,back,true);assert.equal(front.hidden,true);
});


test('analytics separates recall from learning, excludes snapshots/manual changes, and uses study days',()=>{
  const report=SRS.reviewAnalytics(now,30,timing);
  const events=[
    {...answer(),was_review:true,was_new:false,rating:1,duration_ms:1200},
    {...answer(),id:'second',was_review:true,was_new:false,rating:2,duration_ms:800},
    {...answer(),id:'learning',rating:1,duration_ms:300},
    {kind:'historical_review',id:'old',card_id:'card-1',review_type:1,rating:4,review_time_ms:now-86400000,duration_ms:700},
    {kind:'historical_review',id:'manual',card_id:'card-1',review_type:4,rating:4,review_time_ms:now},
    {...answer(),review_time_ms:now-31*86400000},
    {...answer(),review_time_ms:now+1}
  ];
  events.forEach(report.visit);
  assert.deepEqual(report.cards.get('card-0'),{attempts:3,again:2,hard:1,correct:1,correctDuration:800,duration:2300,recallAttempts:2,recalled:1});
  assert.deepEqual(report.cards.get('card-1'),{attempts:1,again:0,hard:0,correct:1,correctDuration:700,duration:700,recallAttempts:1,recalled:1});
  assert.equal(report.weekCards.get(0).size,2);
  assert.equal(report.daily.size,2);
});
test('early answers keep the daily review allowance, stay out of recall, and validate their flag',()=>{
  const m=studied(manifest()),cs=cards([2,2,2,2]);
  m.study.decks.parent.review_limit=3;
  const review=(id,card,early)=>({...answer(id),card_id:card,was_new:false,was_review:true,...(early?{early:true}:{})});
  assert.equal(deckCounts(cs,m,now,[review('ontime',cs[0].id)]).parent.review,2,'an on-time review uses the allowance');
  assert.equal(deckCounts(cs,m,now,[review('early',cs[0].id,true)]).parent.review,3,'an early review does not');
  assert.equal(new SRS.SchedulingIndex(cs,states(cs),m,[review('ontime',cs[0].id)],now).counts('parent').review,2);
  assert.equal(new SRS.SchedulingIndex(cs,states(cs),m,[review('early',cs[0].id,true)],now).counts('parent').review,3);
  const report=SRS.reviewAnalytics(now,30,timing);
  report.visit(review('early',cs[0].id,true));report.visit({...review('ontime',cs[0].id),rating:1});
  assert.deepEqual(report.cards.get(cs[0].id),{attempts:2,again:1,hard:0,correct:1,correctDuration:100,duration:200,recallAttempts:1,recalled:0},'early answers count as attempts, not recall');
  assert.equal(SRS.validateEvent({...answer(),early:true},'import').early,true);
  assert.throws(()=>SRS.validateEvent({...answer(),early:false},'import'),/early/);
});
test('analytics reports stay current as answers are added and undone',()=>{
  const report=SRS.reviewAnalytics(now,30,timing);
  const first={...answer(),id:'first',was_review:true,was_new:false,rating:1,duration_ms:1000};
  report.visit(first);report.visit(first);
  assert.equal(report.cards.get('card-0').attempts,1,'an event is counted once');
  const later={...answer(),id:'later',was_review:true,was_new:false,rating:3,duration_ms:500,review_time_ms:now+60000};
  report.visit(later);
  assert.equal(report.cards.get('card-0').attempts,1,'a scan ignores events after its clock');
  report.add(later,now+60000);
  assert.deepEqual(report.cards.get('card-0'),{attempts:2,again:1,hard:0,correct:1,correctDuration:500,duration:1500,recallAttempts:2,recalled:1});
  report.add({...answer(),id:'tomorrow',review_time_ms:now+2*86400000},now+2*86400000);
  assert.equal(report.cards.get('card-0').attempts,2,'events after the report day wait for a new report');
  report.remove(later);report.remove(later);
  assert.deepEqual(report.cards.get('card-0'),{attempts:1,again:1,hard:0,correct:0,correctDuration:0,duration:1000,recallAttempts:1,recalled:0});
  assert.ok(report.weekCards.get(0).has('card-0'),'the card keeps its remaining attempt this week');
  report.remove(first);
  assert.equal(report.cards.size,0);assert.equal(report.daily.size,0);assert.equal(report.weekCards.size,0);
  report.add(first);assert.equal(report.cards.get('card-0').attempts,1,'a removed event can be added again');
});
test('review audit flags cards that cost review time without building memory',()=>{
  const report=SRS.reviewAnalytics(now,30,timing);let n=0;
  const answer=(card,rating,duration_ms=2000)=>report.visit({kind:'answer',id:`a${n++}`,card_id:card,rating,duration_ms,was_review:true,was_new:false,review_time_ms:now-n*1000});
  for(let i=0;i<4;i++)answer('forgotten',1);
  for(let i=0;i<6;i++)answer('recall',i<3?1:3);
  for(let i=0;i<5;i++)answer('hard',i<2?2:3);
  for(const id of ['p1','p2','p3'])for(let i=0;i<3;i++)answer(id,3);
  for(let i=0;i<3;i++)answer('slow',3,120000);
  const card=(id,extra={})=>({id,group:'g',note_uid:id,...extra});
  const cards=[card('forgotten'),card('recall'),card('hard'),card('p1'),card('p2'),card('p3'),card('slow'),card('leech'),card('stuck'),card('settled'),card('retired',{retired:true}),
    card('d1',{frontText:'<b>Capital?</b>',backText:'Paris'}),card('d2',{frontText:'capital?',backText:'Rome'}),
    card('s1',{note_uid:'same',frontText:'Pair',backText:'A'}),card('s2',{note_uid:'same',frontText:'Pair',backText:'B'})];
  const review=(stability,lapses,reps)=>({state:{state:2,stability,lapses,reps,difficulty:5}});
  const states=new Map([['leech',review(5,8,20)],['stuck',review(5,1,12)],['settled',review(200,9,30)],['retired',review(1,20,40)]]);
  const audit=SRS.reviewAudit(cards,report,states,()=>0.9);
  assert.deepEqual(Object.fromEntries(audit),{forgotten:['forgotten'],recall:['underRecall'],hard:['oftenHard'],slow:['slow'],leech:['leech'],stuck:['stuck'],d1:['duplicate'],d2:['duplicate']});
  assert.ok(Object.keys(SRS.AUDIT_REASONS).length>=7);
});
test('analytics scans deduplicated imported and local attempts, and history excludes state snapshots',async()=>{
  const index=await SRS.ReviewIndex.open('analytics-index','import',timing,indexedDB),known=new Set(['card-0']);
  const old={format_version:2,kind:'historical_review',id:'anki:col:123',device_id:device,collection_key:'col',anki_revlog_id:'123',card_id:'card-0',review_time_ms:now-1,rating:1,review_type:1,duration_ms:400,original_review:{id:123}};
  await index.ingest([old,answer()],known);await index.ingest([old,answer()],known);
  const report=SRS.reviewAnalytics(now,30,timing);await index.scanReviews(report.visit);
  assert.equal(report.cards.get('card-0').attempts,2);
  const history=await index.reviewsFor('card-0');assert.equal(history.length,2);assert.equal(history[0].kind,'answer');
  assert.deepEqual(await index.reviewsFor('absent'),[]);index.close();
});

// These digests were captured from the bundle before scheduler extraction.
function schedulerParityCases() {
  const clocks=[now,Date.parse('2026-03-08T08:59:00Z'),Date.parse('2026-03-09T16:00:00Z'),
    Date.parse('2026-11-01T08:59:00Z'),Date.parse('2026-11-01T09:00:00Z')];
  const settings=[options,{...options,maximum_interval:1},{...options,maximum_interval:7},
    {...options,learning_steps:[],relearning_steps:[]},
    {...options,short_term_with_steps:true,learning_steps:[.01],relearning_steps:[.01]},
    {...options,learning_steps:[1440,2880],relearning_steps:[2880]},
    {...options,weights:undefined}, {...options,weights:options.weights.slice(0,17)},
    {...options,weights:[...options.weights,0,.1542]}];
  const transitions=[];
  for(const stamp of clocks)for(const opts of settings)for(const variant of [0,1,2,3,4,5])for(const rating of [1,2,3,4]) {
    const previous=variant===0?state(0):{...state(variant===2?2:1),
      last_review:stamp-(variant===5?1000:5*86400000),
      ...(variant===3?{state:3,lapses:2}:{}),
      ...(variant===4?{remaining_steps:1,learning_steps:1}:{}),
      ...(variant===5?{stability:.01}: {})};
    transitions.push({card:{deck_id:'a'},state:previous,settings:opts,manifest:manifest(),now:stamp,rating});
  }
  const history=[{id:'b',review_time_ms:now-3*86400000,rating:1,review_type:1},
    {id:'a',review_time_ms:now-5*86400000,rating:3,review_type:0},
    {id:'c',review_time_ms:now-3*86400000,rating:2,review_type:2},
    {id:'ignored',review_time_ms:now-2*86400000,rating:0,review_type:4}];
  const initializations=[{card:{id:'fresh',queue:0},history:[],now}];
  for(const [queue,card_type] of [[1,1],[2,2],[3,1],[1,3]]) {
    const card={id:'imported',queue,card_type,due_ms:now,anki_due:day};
    initializations.push({card,history,now});
    initializations.push({card:{...card,scheduling:{reps:42,lapses:3,ivl:8,left:1001}},history,now});
  }
  initializations.push({card:{id:'saved',baseline:state(2)},now});
  return {transitions,initializations};
}
const schedulerDigest=values=>require('node:crypto').createHash('sha256').update(JSON.stringify(values)).digest('hex');
test('scheduler adapter exactly preserves pre-extraction transitions and initialization',()=>{
  const cases=schedulerParityCases();
  const expected=require('./fixtures/scheduler-parity.json');
  const transitions=cases.transitions.map(({settings,...input})=>SRS.createScheduler(settings).nextState(input));
  assert.equal(transitions.length,1080);
  assert.equal(schedulerDigest(transitions),expected.transitions);
  const initializations=cases.initializations.map(input=>SRS.createScheduler(options).initialize(input));
  assert.equal(schedulerDigest(initializations),expected.initializations);
});
test('scheduler adapter snapshots settings and leaves all inputs untouched',()=>{
  const settings=JSON.parse(JSON.stringify(options)),adapter=SRS.createScheduler(settings);
  const input=schedulerParityCases().transitions[0];
  const before=JSON.stringify(input),first=adapter.nextState(input);
  const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
  freeze(input);
  assert.deepEqual(adapter.nextState(input),first);
  assert.equal(JSON.stringify(input),before);
  settings.weights[0]=9;settings.learning_steps[0]=90;settings.desired_retention=.99;
  assert.deepEqual(adapter.nextState(input),first);
  const archived=adapter.archiveSettings();archived.weights[0]=10;archived.learning_steps.push(100);
  assert.deepEqual(adapter.archiveSettings().weights,options.weights);
  assert.deepEqual(adapter.archiveSettings().learning_steps,options.learning_steps);
  for(const initialization of schedulerParityCases().initializations){
    const original=JSON.stringify(initialization);freeze(initialization);
    const result=adapter.initialize(initialization);adapter.validateState(result);
    assert.equal(JSON.stringify(initialization),original);
    if(initialization.card.baseline)assert.notEqual(result,initialization.card.baseline);
  }
});
test('scheduler registry and adapter preserve parameter and state validation',()=>{
  assert.throws(()=>SRS.createScheduler({...options,algorithm:'RWKV'}),/Unsupported scheduler algorithm/);
  assert.throws(()=>SRS.createScheduler(null),/Unsupported scheduler algorithm/);
  for(const change of [{enable_fuzz:true},{desired_retention:1},{maximum_interval:0},{new_cards_per_day:-1},
    {weights:[1],parameter_policy:'confirmed'},{weights:[...options.weights.slice(1),NaN]}]) {
    assert.throws(()=>SRS.createScheduler({...options,...change}),/Unsupported/);
  }
  assert.throws(()=>SRS.createScheduler({...options,parameter_policy:null}),/unconfirmed/);
  const adapter=SRS.createScheduler(options);
  assert.equal(adapter.version,'ts-fsrs@5.2.3/FSRS-6');
  assert.throws(()=>adapter.validateState({...state(2),stability:-1}),/Invalid state field stability/);
  assert.throws(()=>adapter.initialize({card:{id:'missing',queue:2,due_ms:now},history:[],now}),/missing review history/);
  const input=schedulerParityCases().transitions[0];
  assert.throws(()=>adapter.nextState({...input,rating:0}),/Invalid rating/);
  assert.throws(()=>adapter.nextState({...input,state:{...input.state,last_review:now+1}}),/Device clock/);
});
test('adapter archives preserve exact pre-extraction configuration bytes and hash',async()=>{
  const files=new Map(),store={read:async p=>files.get(p)??null,create:async(p,t)=>files.set(p,t)};
  const expected=require('./fixtures/scheduler-parity.json');
  const id=await SRS.saveSchedulerConfig(store,'configs',SRS.createScheduler({...options,preset_id:'label',new_cards_per_day:99}));
  assert.equal(id,expected.archiveId);
  assert.equal(files.get(`configs/${id}.json`),expected.archiveBytes);
  assert.equal(await SRS.saveSchedulerConfig(store,'configs',options),id);
  const invalid={...SRS.createScheduler(options),version:'unsupported'};
  await assert.rejects(()=>SRS.saveSchedulerConfig(store,'configs',invalid),/Unsupported scheduler version/);
});


test('card browser due days and row status follow the review state',()=>{
  const manifest={timing,scheduling:{collection:{}}};
  const review={id:'r',queue:2,card_type:2,anki_due:day+3},fresh={id:'n',queue:0,card_type:0},learning={id:'l',queue:1,card_type:1,due_ms:now+86400000};
  assert.equal(SRS.cardDueDay(review,undefined,timing),day+3);
  assert.equal(SRS.cardDueDay(fresh,undefined,timing),null);
  assert.equal(SRS.cardDueDay(learning,undefined,timing),day+1);
  assert.equal(SRS.cardDueDay(review,{state:{queue:2,anki_due:day-1}},timing),day-1,'review state overrides the imported card');
  const date=SRS.dateOfStudyDay(day+3,timing);
  assert.equal(SRS.studyDayOfDate(date,timing),day+3);
  assert.deepEqual(SRS.browserRowStatus(review,undefined,manifest,now),{kind:'waiting',suspended:false,day:day+3});
  assert.equal(SRS.browserRowStatus({...review,anki_due:day},undefined,manifest,now).kind,'review');
  assert.equal(SRS.browserRowStatus(fresh,undefined,manifest,now).kind,'new');
});

test('queries parse into deck filters with AND, OR, negation and exact terms',()=>{
  const filter=text=>SRS.queryToFilter(SRS.parseQuery(text));
  assert.equal(SRS.parseQuery('  '),null);
  assert.deepEqual(filter(''),{groups:[]},'a blank deck query selects nothing of its own');
  assert.deepEqual(filter('*'),{});
  assert.deepEqual(filter('group:a template:t'),{groups:['a'],templates:['t']},'AND merges into one filter object');
  assert.deepEqual(filter('rule:a OR group:b'),{groups:['a','b']},'OR of one field unions its list');
  assert.deepEqual(filter('tag:oa/math tag:=proof tag:x'),{tag_prefixes:['oa/math','x'],tags:['proof']});
  assert.deepEqual(filter('group:markdown-blocks (tag:oa/math OR tag:oa/cs) -tag:proof'),
    {groups:['markdown-blocks'],any:[{tag_prefixes:['oa/math']},{tag_prefixes:['oa/cs']}],not:{tag_prefixes:['proof']}});
  assert.deepEqual(filter('group:a group:b'),{all:[{groups:['a']},{groups:['b']}]},'two lists of one field stay separate under AND');
  assert.deepEqual(filter('path:"wiki/My notes" id:x'),{paths:['wiki/My notes'],card_ids:['x']});
  assert.deepEqual(filter('prop:year=2020 prop:title="2020" prop:done=true prop:none=null prop:url -prop:draft'),
    {properties:{year:2020,title:'2020',done:true,none:null,url:{exists:true}},not:{properties:{draft:{exists:true}}}});
  assert.deepEqual(filter('prop:"a=b"=c'),{properties:{'a=b':'c'}},'quoted names keep their = signs');
  assert.deepEqual(filter('-*'),{groups:[]});
  assert.deepEqual(filter('group:a OR -*'),{groups:['a']},'OR drops branches that match nothing');
  assert.deepEqual(filter('-(group:a OR group:b) AND template:t'),{not:{groups:['a','b']},templates:['t']});
  assert.deepEqual(filter('group:a group:b OR template:t'),{any:[{all:[{groups:['a']},{groups:['b']}]},{templates:['t']}]},'AND binds tighter than OR');
  for(const [text,message] of [['tag:"x',/Unclosed quote \(column 5\)/],['(group:a',/Missing \)/],['group:a)',/Unexpected \)/],['OR group:a',/Expected a search term before OR/],
    ['group:',/group: needs a value/],['colour:red',/Unknown field colour:/],['ledger:x',/Unknown field ledger:/],['is:big',/Unknown is:big/],['due:soon',/due: takes days/],['again:-1',/again: takes a number/],
    ['prop:x=',/prop:x= needs a value/],['attention:nope',/Unknown attention:nope/],['tag:=',/tag:= needs a value/]])
    assert.throws(()=>SRS.queryToFilter(SRS.parseQuery(text)),message,text);
  for(const [text,reason] of [['cell',/searches card text/],['front:x',/searches card text/],['deck:x',/another deck's filter/],['is:due',/changes as you review/],
    ['group:a (due:>=2027-01-31 OR tag:b)',/due:>=2027-01-31 is a calendar date/],['lapses:>3',/changes as you review/]]){
    assert.match(SRS.queryDeckProblem(SRS.parseQuery(text)),reason,text);
    assert.throws(()=>SRS.queryToFilter(SRS.parseQuery(text)),reason);
  }
  assert.equal(SRS.queryDeckProblem(SRS.parseQuery('group:a -tag:b prop:c')),null);
  assert.equal(SRS.queryNeedsReport(SRS.parseQuery('group:a -is:due')),false);
  assert.equal(SRS.queryNeedsReport(SRS.parseQuery('group:a OR again:>=3')),true);
  assert.equal(SRS.queryDeckScope(SRS.parseQuery('deck:"A B" tag:x'),v=>({'A B':'ab'})[v]),'ab');
  assert.equal(SRS.queryDeckScope(SRS.parseQuery('deck:a OR tag:x'),v=>v),'','a deck inside OR does not scope the query');
});

test('every stored deck filter prints as a query that parses back to the same cards',()=>{
  // Synthetic filters shaped like real deck filters: excluded tag sets, OR of a group and a
  // group+template pair. Never read config/decks.json, which is private.
  const decks={
    plain:{filter:{groups:['notes'],all:[{not:{any:[{tag_prefixes:['topic/a']},{tag_prefixes:['topic/b']}]}}],not:{tag_prefixes:['draft']}}},
    focused:{filter:{groups:['notes'],any:[{tag_prefixes:['topic/a']},{tag_prefixes:['topic/b']}],not:{tag_prefixes:['draft']}}},
    mixed:{filter:{any:[{groups:['words']},{groups:['sentences'],templates:['sentence-to-meaning']}]}},
  };
  const stored=Object.values(decks).map(deck=>deck.filter);
  // Random filters over a small vocabulary, including empty lists, nesting and properties.
  let seed=7;const rand=n=>{seed=(seed*1103515245+12345)%2147483648;return seed%n;};
  const pick=values=>values[rand(values.length)];
  const leaf=()=>{
    const f={};
    for(const [key,values] of [['paths',['a','a/b.md','c d']],['groups',['g1','g2']],['templates',['t1','t2']],['card_ids',['c1','c2']]])
      if(!rand(4))f[key]=rand(8)?[...new Set([pick(values),pick(values)])]:[];
    if(!rand(5))f.tags=[pick(['x','x/y','Z'])];
    if(!rand(5))f.tag_prefixes=[pick(['x','x::y','q'])];
    if(!rand(5))f.properties={[pick(['year','title','odd name','a=b'])]:pick([2020,'2020','x y',true,null,{exists:true},{exists:false},'-1.5e3',''])};
    return f;
  };
  const tree=depth=>{
    const f=leaf();
    if(depth&&!rand(3))f.all=[tree(depth-1),tree(depth-1)];
    if(depth&&!rand(3))f.any=[tree(depth-1),tree(depth-1),...(rand(2)?[tree(depth-1)]:[])];
    if(depth&&!rand(4))f.not=tree(depth-1);
    return f;
  };
  const random=Array.from({length:400},()=>tree(3));
  const manifest={};
  const cards=[];
  for(let i=0;i<300;i++)cards.push({id:pick(['c1','c2','c3']),group:pick(['g1','g2','g3']),template_key:pick(['t1','t2']),
    source:{path:pick(['a','a/b.md','c d/e.md','z.md'])},source_tags:[...new Set([pick(['x','x/y','x::y::z','Z','q']),pick(['','q/r','w'])])].filter(Boolean),
    card_settings:rand(4)?{}:{tags:['q']},properties:rand(3)?{year:pick([2020,'2020']),title:pick(['x y','2020']),'odd name':pick([true,null,-1500]),'a=b':''}:{}});
  for(const filter of [...stored,...random]){
    SRS.validateStudyFilter(filter);
    const text=SRS.filterToQuery(filter),parsed=SRS.queryToFilter(SRS.parseQuery(text));
    SRS.validateStudyFilter(parsed);
    for(const card of cards)assert.equal(SRS.matchesStudyFilter(card,parsed,manifest),SRS.matchesStudyFilter(card,filter,manifest),`${JSON.stringify(filter)} → ${text}`);
    assert.equal(SRS.filterToQuery(parsed),text,`printing is stable for ${text}`);
  }
  assert.equal(SRS.filterToQuery({groups:[]}),'');
  assert.equal(SRS.filterToQuery({}),'*');
  assert.equal(SRS.filterToQuery(decks.plain.filter),'group:notes -(tag:topic/a OR tag:topic/b) -tag:draft');
  assert.equal(SRS.filterToQuery(decks.focused.filter),'group:notes (tag:topic/a OR tag:topic/b) -tag:draft');
  assert.equal(SRS.filterToQuery(decks.mixed.filter),'group:words OR (group:sentences template:sentence-to-meaning)');
  assert.throws(()=>SRS.filterToQuery({properties:{list:[1,2]}}),/list or object/);
});

test('browser queries match card state, review history and text',()=>{
  const manifest={timing,scheduling:{collection:{},decks:{}}};
  const review={id:'r',queue:2,card_type:2,anki_due:day+3,group:'g',frontText:'What is the mitochondria?',backText:'The powerhouse of the cell'};
  const fresh={id:'n',queue:0,card_type:0,group:'g',frontText:'Cell wall',backText:'cellulose'};
  const learning={id:'l',queue:1,card_type:1,due_ms:now+86400000,group:'h',content_error:'bad'};
  const overdue={id:'o',queue:2,card_type:2,anki_due:day-2,group:'h',card_settings:{suspended:true}};
  const cards=[review,fresh,learning,overdue];
  const states=new Map([['r',{state:{lapses:5}}]]);
  const report={cards:new Map([['r',{again:4,attempts:6,duration:180000}],['l',{again:1,attempts:1,duration:0}]]),weekCards:new Map([[2,new Set(['l'])]])};
  const audit=new Map([['n',['leech']]]);
  const env={manifest,timing,today:day,report,audit,studyCard:c=>c,value:c=>states.get(c.id),fields:c=>({text:[c.id,c.frontText,c.backText].join(' '),front:c.frontText,back:c.backText}),
    resolveDeck:v=>{if(v!=='Mine')throw Error(`No study deck named ${v}`);return 'mine';},inDeck:(c,id)=>id==='mine'&&c.group==='g'};
  const ids=text=>cards.filter(SRS.queryPredicate(SRS.parseQuery(text),env)).map(c=>c.id);
  assert.deepEqual(ids(''),['r','n','l','o']);
  assert.deepEqual(ids('cell'),['r','n'],'words search text, ignoring case');
  assert.deepEqual(ids('front:cell'),['n'],'front: ignores the answer');
  assert.deepEqual(ids('"the cell"'),['r'],'quoted words match as a phrase');
  assert.deepEqual(ids('deck:Mine -is:new'),['r']);
  assert.throws(()=>ids('deck:Other'),/No study deck named Other/);
  assert.deepEqual(ids('is:new'),['n']);assert.deepEqual(ids('is:due'),['o']);assert.deepEqual(ids('is:overdue'),['o']);
  assert.deepEqual(ids('is:suspended'),['o']);assert.deepEqual(ids('is:error'),['l']);
  assert.deepEqual(ids('due:1'),['l'],'due: counts days from today');assert.deepEqual(ids('due:<=3'),['r','l','o']);assert.deepEqual(ids('due:>0'),['r','l']);
  assert.deepEqual(ids(`due:>=${SRS.dateOfStudyDay(day+2,timing)}`),['r']);
  assert.deepEqual(ids('lapses:>=4'),['r']);
  assert.deepEqual(ids('again:>=3'),['r']);assert.deepEqual(ids('again:<3'),['l'],'history terms cover cards reviewed in the period');
  assert.deepEqual(ids('attempts:>5'),['r']);assert.deepEqual(ids('time:>2'),['r']);assert.deepEqual(ids('time:>0'),['r']);
  assert.deepEqual(ids('is:reviewed'),['r','l']);assert.deepEqual(ids('is:attention'),['n']);assert.deepEqual(ids('attention:LEECH'),['n']);
  assert.deepEqual(ids('source:h'),['l']);assert.deepEqual(ids('week:2'),['l']);
  assert.deepEqual(ids('group:g OR is:error'),['r','n','l']);
  assert.deepEqual(ids('-group:g -is:suspended'),['l']);
  assert.equal(SRS.metricQuery('difficult'),'again:>=3');
  assert.equal(SRS.metricQuery('fail:5:Infinity'),'again:>=5');
  assert.equal(SRS.metricQuery('fail:1:2'),'again:>=1 again:<=2');
  assert.equal(SRS.metricQuery('source:My notes'),'source:"My notes"');
  assert.equal(SRS.metricQuery('all'),'');
  for(const metric of ['reviewed','attention','difficult','time','attention:leech','week:2','source:h','fail:1:2'])assert.doesNotThrow(()=>ids(SRS.metricQuery(metric)));
});

test('query suggestions complete fields and known values, and quick filters toggle terms',()=>{
  const vocab={tag:[['bio/cell','3 cards'],['chem','1 card']],deck:['Parent::A','My deck'],group:['words']};
  let s=SRS.querySuggestions('t',1,vocab);
  assert.deepEqual(s.items.map(i=>i.insert),['tag:','template:','time:']);
  assert.equal(s.items[0].detail,'deck-legal');assert.equal(s.items[2].detail,'browser only');
  s=SRS.querySuggestions('group:a -tag:bi',15,vocab);
  assert.equal(s.start,8);assert.deepEqual(s.items.map(i=>i.insert),['-tag:bio/cell']);assert.equal(s.items[0].detail,'3 cards');
  s=SRS.querySuggestions('deck:my',7,vocab);assert.deepEqual(s.items.map(i=>i.insert),['deck:"My deck"'],'values with spaces are quoted');
  s=SRS.querySuggestions('tag:=c',6,vocab);assert.deepEqual(s.items.map(i=>i.insert),['tag:=chem','tag:=bio/cell'],'prefix matches come before substring matches');
  s=SRS.querySuggestions('is:su',5,vocab);assert.deepEqual(s.items.map(i=>i.insert),['is:suspended']);
  s=SRS.querySuggestions('(tag:ch) x',7,vocab);assert.equal(s.start,1);assert.equal(s.end,7);
  assert.equal(SRS.toggleQueryTerm('tag:a',"is:due"),'tag:a is:due');
  assert.equal(SRS.toggleQueryTerm('tag:a is:due -x',"is:due"),'tag:a -x');
  assert.equal(SRS.toggleQueryTerm('-is:due',"is:due"),'-is:due is:due','a negated term is a different term');
  assert.equal(SRS.queryDeckRef({a:{name:'Same'},b:{name:'Same'},c:{name:'Only'}},'a'),'a','duplicate names fall back to IDs');
  assert.equal(SRS.queryDeckRef({c:{name:'Only'}},'c'),'Only');
  assert.equal(SRS.resolveQueryDeck({c:{name:'Only'}},'Only'),'c');
  assert.throws(()=>SRS.resolveQueryDeck({a:{name:'Same'},b:{name:'Same'}},'Same'),/Several study decks/);
  for(const [term] of SRS.QUERY_HELP)assert.ok(term.length);
});

test('card browser sessions take due cards unless toggles add others',()=>{
  const manifest={timing,scheduling:{collection:{}}};
  const dueCard={id:'d',queue:2,card_type:2,anki_due:day},later={id:'w',queue:2,card_type:2,anki_due:day+5},fresh={id:'n',queue:0,card_type:0};
  const pausedDue={id:'p',queue:2,card_type:2,anki_due:day-1,card_settings:{suspended:true}},retired={id:'x',queue:2,anki_due:day,retired:true};
  const plan=include=>SRS.planBrowserSession([dueCard,later,fresh,pausedDue,retired],{include:{new:false,notDue:false,suspended:false,...include},
    unavailable:c=>c.retired?'retired':null,valueOf:()=>undefined,manifest,now});
  const none=plan({});
  assert.deepEqual(none.ids,['d']);
  assert.deepEqual([...none.skipped],[['not yet due',1],['new',1],['suspended',1],['retired',1]]);
  assert.deepEqual(plan({new:true,notDue:true}).ids,['d','w','n']);
  const withSuspended=plan({suspended:true});
  assert.deepEqual(withSuspended.ids,['d','p'],'a suspended card joins once its due day has come');
  assert.deepEqual(withSuspended.suspended,['p']);
  const step={id:'s',queue:2,card_type:2,anki_due:day},stepValue={state:{queue:1,due:now+3600e3}};
  assert.deepEqual(SRS.planBrowserSession([step],{include:{},unavailable:()=>null,valueOf:()=>stepValue,manifest,now}).ids,['s'],
    'a learning step beyond the learn-ahead limit joins and waits');

  const label=c=>c.name,cards=[{id:'a',name:'b',again:1},{id:'b',name:'a',again:3},{id:'c',name:'c',again:3}];
  const order=sort=>[...cards].sort((x,y)=>SRS.compareBrowserCards(sort,x,y,{label,dueDay:c=>({a:2,b:null,c:1})[c.id],lapses:()=>0,stats:c=>c})).map(c=>c.id);
  assert.deepEqual(order('name'),['b','a','c']);
  assert.deepEqual(order('due'),['c','a','b'],'new cards sort last');
  assert.deepEqual(order('again'),['b','c','a'],'largest first, ties by ID');

  assert.deepEqual(SRS.sourceTagList('a, b  c'),['a','b','c']);
  assert.deepEqual(SRS.sourceTagList(undefined),[]);
  assert.deepEqual(SRS.browserCardTags(['#a','b'],{card_settings:{tags:['a','c']}}),['a','b','c']);
});

test('on-demand sessions return learning cards at their step time, answered here or not',()=>{
  const manifest={timing,scheduling:{collection:{collapseTime:1200}}};
  const states={
    r1:{state:{queue:2}},r2:{state:{queue:2}},done:{state:{queue:2}},
    dueLate:{state:{queue:1,due:now-60e3}},dueEarly:{state:{queue:1,due:now-600e3}},
    soon:{state:{queue:1,due:now+300e3}},later:{state:{queue:1,due:now+3600e3}}};
  // List order puts the learning cards first, as "Most Again answers" would.
  const eligible=['dueLate','soon','later','dueEarly','r1','done','r2'].map(id=>({id,queue:2}));
  const order=SRS.onDemandOrder(eligible,{done:new Set(['done']),valueOf:c=>states[c.id],manifest,now});
  assert.deepEqual(order.cards.map(c=>c.id),['dueEarly','dueLate','r1','r2','soon'],
    'due steps first, then unanswered cards in list order, then learn-ahead; answered reviews are done');
  assert.equal(order.waiting,1);
});

test('review answers and settings changes write well-formed events',()=>{
  const manifest={import_id:'import',timing},card={id:'c',deck_id:'d'};
  const value={parent:'import:import:c',state:{state:SRS.State.Review}};
  const event=SRS.answerEvent({card,value,next:{state:SRS.State.Review},rating:3,now,started:now-4000,early:false,schedulerConfigId:'cfg',deviceId:'dev',manifest});
  assert.equal(event.kind,'answer');assert.equal(event.parent,value.parent);assert.equal(event.duration_ms,4000);
  assert.equal(event.was_review,true);assert.equal(event.was_new,false);
  assert.ok(!('early' in event)&&!('profile_id' in event),'optional fields appear only when they apply');
  const early=SRS.answerEvent({card,value,next:{},rating:1,now,started:now+5,early:true,schedulerConfigId:'cfg',deviceId:'dev',manifest,profileId:'p'});
  assert.equal(early.early,true);assert.equal(early.profile_id,'p');assert.equal(early.duration_ms,0,'a clock step backwards never gives a negative duration');
  const fields={suspended:{value:true,time_ms:now+60000}};
  assert.equal(SRS.cardSettingsEvent(card,{suspended:false},{fields,deviceId:'dev',now}).time_ms,now+60001,'a change is stamped after the value it replaces');
  assert.equal(SRS.cardSettingsEvent(card,{suspended:false},{fields:undefined,deviceId:'dev',now}).time_ms,now);
});

test('undo removes only the answer it is undoing from the end of the log',()=>{
  const line=id=>JSON.stringify({id})+'\n';
  assert.equal(SRS.withoutLastLogEvent(line('a')+line('b'),'b'),line('a'));
  assert.equal(SRS.withoutLastLogEvent(line('b'),'b'),'');
  assert.throws(()=>SRS.withoutLastLogEvent(line('b')+line('c'),'b'),/Another event/);
  assert.throws(()=>SRS.withoutLastLogEvent(line('a')+'{"id":"b"','b'),/Review log changed/,'a partly written line is left alone');
  assert.throws(()=>SRS.withoutLastLogEvent(null,'b'),/Review log changed/);
});

test('review screen helpers name cards, explain empty queues and react only to relevant vault changes',()=>{
  assert.equal(SRS.reviewCardName({template:{name:'Capital'}}),'Capital');
  assert.equal(SRS.reviewCardName({group:'chinese-translate',template_key:'recognition',anki_notetype:'vocab'}),'chinese-translate · recognition','legacy note types are never shown');
  assert.equal(SRS.reviewCardName({group:'notes',template_key:'cloze',cloze:3}),'notes · cloze 3');
  assert.equal(SRS.emptyQueueMessage(null,3),'No cards ready for review in this session.');
  assert.equal(SRS.emptyQueueMessage({},1),'1 learning card returns to this session when due.');
  assert.equal(SRS.emptyQueueMessage({},0),'On-demand session complete.');
  assert.equal(SRS.catalogProjection({queue:0,card_type:0}).state,SRS.State.New);
  assert.equal(SRS.catalogProjection({queue:2,card_type:2,anki_due:5}).anki_due,5);
  const baseline={state:SRS.State.Review};assert.equal(SRS.catalogProjection({baseline,queue:0}),baseline);
  const effects=path=>SRS.changedPathEffects(path,'srs','srs/data');
  assert.deepEqual(effects('srs/data/reviews/dev.jsonl'),{reviews:true,catalog:false,config:false});
  assert.deepEqual(effects('srs/data/cards/imports/1/cards-00000.json'),{reviews:false,catalog:true,config:false});
  assert.deepEqual(effects('srs/study.json'),{reviews:false,catalog:false,config:false},'the old combined configuration is no longer read');
  assert.deepEqual(effects('wiki/note.md'),{reviews:false,catalog:false,config:false});
  const card={source:{path:'wiki/a.md',candidates:['wiki/folder']}};
  assert.ok(SRS.cardDependsOnPath(card,'wiki/a.md'));
  assert.ok(SRS.cardDependsOnPath(card,'wiki/folder/b.md'));
  assert.ok(!SRS.cardDependsOnPath(card,'wiki/folder-other.md'),'a candidate folder is not a name prefix');
  assert.ok(SRS.cardDependsOnPath({source:{prepare:'prepare_taxonomy_notes'}},'wiki/life/cat.md'));
});

test('source helpers read note identities, tags and template fields the way cards expect',()=>{
  assert.equal(SRS.noteBody('---\ntags: a\n---\nBody\n'),'Body\n');
  assert.equal(SRS.noteBody('No frontmatter'),'No frontmatter');
  assert.equal(SRS.sourceNoteUid({anki_note_id:12,srs_note_id:'x'}),'anki:12','an Anki id wins');
  assert.equal(SRS.sourceNoteUid({srs_note_id:'x'}),'local:x');
  assert.equal(SRS.sourceNoteUid({srs_uid:'y'}),'local:y');
  assert.deepEqual(SRS.sourceTagList('a  b'),['a','b']);
  assert.deepEqual(SRS.sourceTagList('a,b, c'),['a','b','c'],'commas separate tags too');
  assert.deepEqual(SRS.sourceTagList([2024,'x']),['2024','x']);
  assert.equal(SRS.sourceNoteUid({srs_note_id:' AB-CD '}),'local:ab-cd','local ids match the catalog\'s lowercase form');
  assert.equal(SRS.sourceNoteUid({anki_note_id:'0012'}),'anki:12');
  assert.deepEqual(SRS.sourceTagList(['a']),['a']);
  assert.deepEqual(SRS.sourceTagList(undefined),[]);
  assert.deepEqual(SRS.blockMetadata({tags:'a b',title:'T'},{front:'F',back:'B',tags:['b','c']}),{tags:['a','b','c'],title:'T',$front:'F',$back:'B'});
  const card={template:{key:'Card 1'}};
  assert.deepEqual(SRS.templateFields(card,{Front:'x'},{tags:['a','b']},{}),{Front:'x',Card:'Card 1',Tags:'a b'});
  assert.deepEqual(SRS.templateFields(card,{},{},{}),{Card:'Card 1',Tags:''});
});

test('data helpers decide metadata needs, scan validity and today\'s answers',()=>{
  const study={decks:{a:{filter:{tags:['x']}},b:{filter:{groups:['g']}}},profile_rules:[{filter:{properties:{k:'v'}}}]};
  assert.deepEqual(SRS.metadataFilters(study),[{tags:['x']},{properties:{k:'v'}}]);
  const manifest={import_id:'i',revision:1};
  assert.equal(SRS.contentScanSignature([['b',2,2],['a',1,1]],manifest,'k'),SRS.contentScanSignature([['a',1,1],['b',2,2]],manifest,'k'),'file order does not matter');
  assert.notEqual(SRS.contentScanSignature([['a',1,1]],manifest,'k'),SRS.contentScanSignature([['a',2,1]],manifest,'k'),'an edited file invalidates results');
  const timing={timezone:'UTC',rollover_hour:4};
  const now=Date.UTC(2026,0,10,12);
  assert.ok(SRS.isTodaysAnswer({kind:'answer',review_time_ms:now-3600e3},timing,now));
  assert.ok(!SRS.isTodaysAnswer({kind:'answer',review_time_ms:now-86400e3},timing,now));
  for(const kind of ['card_settings','historical_review','scheduling_baseline'])assert.ok(!SRS.isTodaysAnswer({kind,review_time_ms:now},timing,now),kind);
  assert.equal(SRS.activeCountKind('intraday'),'learning');
  assert.equal(SRS.activeCountKind('review'),'review');
  assert.equal(SRS.activeCountKind(null),null);
  const scan={parsed_files:3,reused_files:2,hashed_files:1};
  assert.equal(SRS.maintenanceSummary({added:1,updated:2,restored:1,retired:0,scan},{sourcePath:'a.md'}),'Synced file: 1 added · 2 updated · 1 restored · 0 retired. 3 files parsed · 2 reused · 1 hashed.');
  assert.match(SRS.maintenanceSummary({added:0,updated:0,retired:1,scan},{sourcePath:['a.md','b.md']}),/^Synced 2 files: .* 1 retired\./);
  assert.match(SRS.maintenanceSummary({added:0,updated:0,scan},{rule:'laws'}),/^Synced rule laws: /);
  assert.match(SRS.maintenanceSummary({added:0,updated:0,scan},{}),/^Synced all sources: /);
  assert.match(SRS.maintenanceSummary({deleted_cards:4,deleted_notes:1,scan},{mode:'delete'}),/^Deleted 4 retired cards and 1 notes\./);
});

test('card editor saves only what changed and describes a card\'s statistics',()=>{
  const card={card_settings:{tags:['a','b'],profile:'p1'}};
  const form={suspended:false,originalSuspended:false,tagsText:'a, b',profile:'p1'};
  assert.deepEqual(SRS.cardSettingsChanges(card,form),{},'an untouched form saves nothing');
  assert.deepEqual(SRS.cardSettingsChanges(card,{...form,tagsText:' b , c,, b '}),{tags:['b','c']});
  assert.deepEqual(SRS.cardSettingsChanges(card,{...form,profile:''}),{profile:null},'automatic clears the override');
  assert.deepEqual(SRS.cardSettingsChanges(card,{...form,profile:undefined}),{},'no study configuration, no profile change');
  assert.deepEqual(SRS.cardSettingsChanges({},{...form,tagsText:'',profile:undefined,suspended:true}),{suspended:true});
  assert.equal(SRS.cardStatsText(undefined,{lapses:2},false),'2 lifetime lapses');
  assert.equal(SRS.cardStatsText({attempts:3,again:1,hard:0,duration:90000},{lapses:0,stability:4.25,difficulty:5},true),
    '3 attempts · 1 Again · 0 Hard · 1.5 min in period · 0 lifetime lapses · stability 4.3 days · difficulty 5.0');
  assert.match(SRS.reviewHistoryLine({review_time_ms:0,rating:3,duration_ms:2500,kind:'answer'}),/ · Good · 2\.5s · Local$/);
  assert.match(SRS.reviewHistoryLine({review_time_ms:0,rating:1,kind:'historical_review'}),/ · Again · 0\.0s · Anki$/);
  const manifest={timing:{timezone:'UTC',rollover_hour:4}};
  assert.equal(SRS.browserRowText({group:'g',template_key:'t',card_settings:{tags:['x']}},{suspended:true,day:null},manifest),'Suspended · New · g/t · x');
  assert.equal(SRS.browserRowText({group:'g',template_key:'cloze',cloze:2},{suspended:false,day:null},manifest),'Active · New · g/cloze 2');
});

test('capped review allowance follows the current due day, not the imported one',()=>{
 const m=studied(manifest());m.study.decks.a.review_limit=1;
 // `moved` was imported due earliest but has since been rescheduled to day-2;
 // `waiting` has been due since day-5, so it is the one that should fill the cap.
 const cs=cards([2,2]).map(c=>({...c,group:'a'}));
 const [moved,waiting]=cs;moved.anki_due=day-10;waiting.anki_due=day-5;
 const st=new Map([[moved.id,{state:{...moved.baseline,anki_due:day-2,due:SRS.studyDayStart(day-2,timing)}}],
   [waiting.id,{state:{...waiting.baseline,anki_due:day-5,due:SRS.studyDayStart(day-5,timing)}}]]);
 const index=new SRS.SchedulingIndex(cs,st,m,[],now);
 assert.equal(index.queue('a').cards[0].id,waiting.id);
 assert.deepEqual(SRS.reviewQueueV2(cs,st,[],m,now,{deckId:'a'}).cards.map(c=>c.id),[waiting.id]);
 // Callers replace the state before update(); the cached tree key must still find the old node.
 st.set(waiting.id,{state:{...waiting.baseline,anki_due:day-1,due:SRS.studyDayStart(day-1,timing)}});
 index.update(waiting,st.get(waiting.id));
 const fresh=new SRS.SchedulingIndex(cs,st,m,[],now);
 assert.equal(index.queue('a').cards[0].id,moved.id);
 assert.deepEqual(index.counts('a'),fresh.counts('a'));
 assert.equal(fresh.queue('a').cards[0].id,moved.id);
});

test('study-deck limits hold back cards by the studied deck, its parents and its subdecks',()=>{
 const m=manifest(),cs=cards([2,2,2,2,0,0]).map((c,i)=>({...c,group:i<2?'x':i<4?'y':'z'}));
 m.study={decks:{
   all:{name:'All',parent_id:null,filter:{},review_limit:3},
   x:{name:'X',parent_id:'all',filter:{groups:['x']},review_limit:1},
   y:{name:'Y',parent_id:'all',filter:{groups:['y']}},
   z:{name:'Z',parent_id:'all',filter:{groups:['z']},new_limit:5},
   parked:{name:'Parked',parent_id:null,filter:{groups:['y']},review_limit:0}}};
 const st=states(cs),members=SRS.studyMemberships(cs,m.study,m),idx=new SRS.SchedulingIndex(cs,st,m,[],now,members);
 const count=id=>{const c=idx.counts(id);return [c.review,c.new];};
 assert.deepEqual(count('x'),[1,0]);assert.deepEqual(count('parked'),[0,0]);
 assert.deepEqual(count('y'),[2,0],'Parked holds the y cards too, but it is not Y or above it');
 assert.deepEqual(count('z'),[0,2],'new cards also use the parent\'s review limit');
 assert.deepEqual(count('all'),[3,0],'X\'s limit holds back its second card; Y\'s fill the rest of All\'s 3');
 assert.equal(idx.queue('y').cards.length,1);
 // Today's answer in X uses up X and All.
 const event={kind:'answer',card_id:cs[0].id,review_time_ms:now,was_new:false,was_review:true,state:st.get(cs[0].id).state};
 const answered={...cs[0].baseline,anki_due:day+5,due:now+5*86400000};st.set(cs[0].id,{state:answered});idx.update(cs[0],st.get(cs[0].id),event);
 assert.deepEqual(count('x'),[0,0]);assert.deepEqual(count('all'),[2,0]);assert.deepEqual(count('z'),[0,2]);
 const reference=SRS.studyDeckTree(cs,st,m,now,[event],new Set(),'',members);
 const flatten=tree=>tree.flatMap(n=>[n,...flatten(n.children)]);
 for(const n of flatten(reference))assert.deepEqual([n.review,n.new],count(n.id),n.id);
 assert.throws(()=>SRS.validateStudy({...studyConfiguration(),decks:{d:{name:'D',filter:{},review_limit:-1}}}),/Invalid review limit/);
});

test('maintained counts match the reference under random study-deck limits and activity',()=>{
 let seed=4099;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 const flatten=tree=>tree.flatMap(n=>[n,...flatten(n.children)]);
 for(let trial=0;trial<25;trial++){
   const m=manifest();m.scheduling.collection.newCardsIgnoreReviewLimit=Boolean(trial%2);
   const limit=()=>rand(3)?null:rand(12);
   const cs=Array.from({length:80},(_,i)=>{
     const q=[0,1,2,3,-1][rand(5)],c=cards([q])[0];c.id=`c-${i}`;c.template_key=['t1','t2'][rand(2)];c.group=['x','y','w'][rand(3)];
     c.baseline={...state(q),queue:q,anki_due:day-rand(6),due:now+(rand(5)-2)*600000};c.anki_due=rand(50);return c;
   });
   m.study={decks:{all:{name:'All',parent_id:null,filter:{},review_limit:limit(),new_limit:limit()},
     x:{name:'X',parent_id:'all',filter:{groups:['x']},review_limit:limit(),new_limit:limit()},
     xa:{name:'XA',parent_id:'x',filter:{groups:['x'],templates:['t1']},review_limit:limit()},
     y:{name:'Y',parent_id:'all',filter:{groups:['y']},review_limit:limit(),new_limit:limit()},
     overlap:{name:'Overlap',parent_id:null,filter:{templates:['t2']},review_limit:limit(),new_limit:limit()}}};
   const activity=Array.from({length:rand(6)},(_,i)=>{const c=cs[rand(cs.length)];return {kind:'answer',id:`e${i}`,card_id:c.id,review_time_ms:now-1000,was_new:Boolean(rand(2)),was_review:true,state:c.baseline};});
   const st=states(cs),members=SRS.studyMemberships(cs,m.study,m),idx=new SRS.SchedulingIndex(cs,st,m,activity,now,members);
   const check=(events,label)=>{for(const group of ['','x','y']){
     for(const n of flatten(SRS.studyDeckTree(cs,st,m,now,events,new Set(),group,members))){
       assert.deepEqual(['new','learning','review'].map(k=>idx.counts(n.id,group)[k]),['new','learning','review'].map(k=>n[k]),`${label} ${trial}/${group}/${n.id}`);
       const expected=SRS.reviewQueueV2(cs,st,events,m,now,{group,deckId:n.id,memberships:members});
       assert.equal(idx.queue(n.id,group).cards[0]?.id,expected.cards[0]?.id,`${label} next ${trial}/${group}/${n.id}`);
     }
     const everything=SRS.reviewQueueV2(cs,st,events,m,now,{group,memberships:members});
     assert.deepEqual(['new','learning','review'].map(k=>idx.counts(null,group)[k]),[everything.fresh,everything.learning,everything.review],`${label} all cards ${trial}/${group}`);
   }};
   check(activity,'built');
   const changed=cs[rand(cs.length)],next={state:{...changed.baseline,state:2,queue:2,anki_due:day+3,due:now+3*86400000}};
   const event={kind:'answer',id:'later',card_id:changed.id,review_time_ms:now,was_new:changed.baseline.queue===0,was_review:true,state:next.state};
   st.set(changed.id,next);idx.update(changed,next,event);
   check([...activity,event],'updated');
 }
});
test('cardSnippet gives one line of plain text like Anki browser columns',()=>{
  assert.equal(SRS.cardSnippet('<style>.x{}</style><b>Paris</b>&nbsp;&amp; <i>France</i><script>x()</script>'),'Paris & France');
  assert.equal(SRS.cardSnippet('<img src="flag.png">'),'[image]');
  assert.equal(SRS.cardSnippet('<div>Q</div><hr id=answer><div>A</div>','<div>Q</div>'),'A','the answer drops the repeated question');
  assert.equal(SRS.cardSnippet('Q<br>more','Q'),'more');
  assert.equal(SRS.cardSnippet('x'.repeat(200),'',10),'xxxxxxxxx…');
});

test('an answer with nothing after the question is empty',()=>{
  const q='<div class="srs-prompt">Year</div>\n\nSome law';
  assert.equal(SRS.answerIsEmpty(`${q}\n\n<hr id=answer>\n\n`,q),true);
  assert.equal(SRS.answerIsEmpty(`${q}\n\n<hr id=answer>\n\n<div></div>&nbsp;<!-- note -->`,q),true);
  assert.equal(SRS.answerIsEmpty(`${q}\n\n<hr id=answer>\n\n1990`,q),false);
  assert.equal(SRS.answerIsEmpty(`${q}\n\n<hr id=answer>\n\n<img src="map.png">`,q),false);
  assert.equal(SRS.answerIsEmpty(`${q}\n\n<hr id=answer>\n\n![[clip.mp3]]`,q),false);
  assert.equal(SRS.answerIsEmpty('front only','front only'),true,'without a divider, a back that only repeats the question is empty');
  assert.equal(SRS.answerIsEmpty('<div class="srs-prompt">The answer is in the note.</div>',''),false);
});

test('maintenance reports cards skipped by template when filters, also from cached results',async()=>{
  const f=maintenanceFixture();f.template.when={properties:{word:'yes'}};f.put('words.csv','anki_note_id,word\n1,no\n2,yes\n');
  const config=f.json('srs/config/cards.json');config.groups.words.templates=[f.template];f.put('srs/config/cards.json',config);
  let e=f.engine(),plan=await e.plan();
  assert.equal(plan.result.added,1);
  assert.deepEqual(plan.result.skipped.map(s=>[s.template_key,s.path]),[['read','words.csv']]);
  assert.match(SRS.maintenanceSummary(plan.result,{}),/1 cards skipped by template filters/);
  await e.apply(plan);
  for(const again of [await f.engine().plan(),await f.engine().plan()])assert.equal(again.result.skipped.length,1,'reused and unchanged runs still report skips');
});

test('template filter skips group by template and show per note',()=>{
  assert.deepEqual(SRS.skippedByTemplate([{group:'laws',template_key:'year',path:'b.md'},{group:'laws',template_key:'year',path:'a.md'},{group:'art',template_key:'t',path:'c.md'}]),
    [{template:'art/t',paths:['c.md']},{template:'laws/year',paths:['a.md','b.md']}]);
  const templates={groups:{laws:{templates:[{key:'contents'},{key:'year',when:{properties:{year:{exists:true}}}},{key:'off',enabled:false,when:{properties:{x:1}}}]}}};
  const rule={templates:['contents','year','off']},card=p=>({group:'laws',template_key:'contents',source:{path:'a.md'},source_tags:[],properties:p});
  assert.deepEqual(SRS.templatesSkippedByFilter(card({}),templates,rule,{}),['year']);
  assert.deepEqual(SRS.templatesSkippedByFilter(card({year:1990}),templates,rule,{}),[]);
  assert.deepEqual(SRS.templatesSkippedByFilter({...card({}),properties:undefined},templates,rule,{}),[],'unresolved notes show nothing');
});

test('card manager titles name a card by its answer',()=>{
  const q='<div class="srs-prompt">Title</div>\n\n<img src="a.jpg">';
  assert.equal(SRS.cardTitle({frontText:q,backText:`${q}\n\n<hr id=answer>\n\n*Death of the Virgin*\n\nCaravaggio`}),'Death of the Virgin Caravaggio');
  assert.equal(SRS.cardTitle({source:{kind:'block'},fields:{Back:''},frontText:'State the theorem',backText:'State the theorem<hr id=answer><div class="srs-prompt">The answer is in the note.</div>'}),'State the theorem');
  assert.equal(SRS.cardTitle({note_uid:'anki:1',id:'c'}),'anki:1','unrendered cards fall back to their note');
});

test('card snippets reduce simple Markdown to its text',()=>{
  assert.equal(SRS.cardSnippet('*Death of the Virgin*, 1606 · **Caravaggio**'),'Death of the Virgin, 1606 · Caravaggio');
  assert.equal(SRS.cardSnippet('[Louvre](https://louvre.fr) and [[wiki/art/caravaggio|Caravaggio]] and [[notes]]'),'Louvre and Caravaggio and notes');
  assert.equal(SRS.cardSnippet('a * b * c, snake_case_name, 2*3'),'a * b * c, snake_case_name, 2*3','arithmetic and identifiers stay');
});
test('CSV note edits change only their row and keep the file\'s quoting and line endings',()=>{
  const text='\uFEFFanki_note_id,srs_note_id,word,definition\r\n1,,"pomme","an ""apple"", red"\r\n,0b1e7a3c-1111-4222-8333-444455556666,cat,"a pet\r\nthat purrs"\r\n';
  const layout=SRS.csvLayout(text);
  assert.deepEqual(layout.columns,['anki_note_id','srs_note_id','word','definition']);
  assert.equal(layout.eol,'\r\n');assert.equal(layout.bom,'\uFEFF');
  assert.deepEqual(layout.rows.map(r=>r.row.definition),['an "apple", red','a pet\r\nthat purrs']);
  assert.equal(text.slice(layout.rows[0].start,layout.rows[0].end),'1,,"pomme","an ""apple"", red"','spans cover the raw row');
  assert.deepEqual(layout.rows.map(r=>SRS.csvRowUid(r.row)),['anki:1','local:0b1e7a3c-1111-4222-8333-444455556666']);
  const edited=SRS.csvReplaceRow(text,'local:0b1e7a3c-1111-4222-8333-444455556666',{definition:'a small, furry pet'});
  assert.equal(edited,text.replace('"a pet\r\nthat purrs"','"a small, furry pet"'),'other rows keep their unneeded quotes');
  assert.deepEqual(SRS.indexRows(SRS.parseCSV(edited)).get('anki:1'),SRS.indexRows(SRS.parseCSV(text)).get('anki:1'));
  assert.throws(()=>SRS.csvReplaceRow(text,'anki:1',{anki_note_id:'2'}),/can't be edited/);
  assert.throws(()=>SRS.csvReplaceRow(text,'anki:9',{word:'x'}),/no longer in this file/);
  assert.throws(()=>SRS.csvReplaceRow(text,'anki:1',{nope:'x'}),/Unknown CSV column/);
  const added=SRS.csvAddRow(text,{word:'dog',definition:'says "woof"',srs_note_id:'aaaaaaaa-1111-4222-8333-444455556666'});
  assert.equal(added,text+',aaaaaaaa-1111-4222-8333-444455556666,dog,"says ""woof"""\r\n','new rows append with the file\'s line ending');
  assert.equal(SRS.csvAddRow('word,definition\na,b',{word:'c',definition:'d',srs_note_id:'x'}).split('\n').length,4);
});
test('adding to a CSV without srs_note_id adds the column; blank lines and LF files survive',()=>{
  const text='anki_note_id,word\n1,a\n\n2,b\n';
  const layout=SRS.csvLayout(text);assert.equal(layout.eol,'\n');assert.equal(layout.rows.length,2);
  assert.equal(SRS.csvReplaceRow(text,'anki:2',{word:'c'}),'anki_note_id,word\n1,a\n\n2,c\n');
  assert.equal(SRS.csvAddRow(text,{word:'c',srs_note_id:'id'}),'anki_note_id,word,srs_note_id\n1,a,\n2,b,\n,c,id\n');
  assert.throws(()=>SRS.csvAddRow(text,{other:'x'}),/Unknown CSV columns/);
  assert.throws(()=>SRS.csvLayout('a,b\n1,"x\n'),/Unterminated/);
});
test('CSV note forms label columns by field, require required fields, and find duplicates',()=>{
  const rule={fields:[{anki:'word',source:'name_zh',required:true},{anki:'definition',source:'definition',required:false},{anki:'Title',source:'$filename',required:true}]};
  const fields=SRS.csvFormFields(['srs_note_id','name_zh','definition','tags'],rule);
  assert.deepEqual(fields.map(f=>[f.label,f.required,f.identity]),[['srs_note_id',false,true],['name_zh (word)',true,false],['definition',false,false],['tags',false,false]]);
  assert.deepEqual(SRS.csvMissingFields(fields,{name_zh:'  ',definition:''}),['name_zh (word)']);
  assert.deepEqual(SRS.csvDuplicateColumns(rule),['name_zh'],'the first required column identifies the note');
  assert.deepEqual(SRS.csvDuplicateColumns({...rule,duplicate_fields:['name_zh','definition']}),['name_zh','definition']);
  const files=[{path:'a.csv',rows:new Map([['local:1',{name_zh:'<b>你好</b>',definition:'hi'}],['local:2',{name_zh:'谢谢',definition:'thanks'}]])},
    {path:'b.csv',rows:new Map([['anki:3',{name_zh:' 你好 ',definition:'hello'}]])},{path:'c.csv',rows:new Map([['anki:4',{word:'你好'}]])}];
  assert.deepEqual(SRS.csvDuplicates({name_zh:'你好'},['name_zh'],files).map(d=>`${d.path} ${d.uid}`),['a.csv local:1','b.csv anki:3'],'markup and spacing are ignored; files without the column are skipped');
  assert.deepEqual(SRS.csvDuplicates({name_zh:'你好'},['name_zh'],files,{path:'a.csv',uid:'local:1'}).map(d=>d.uid),['anki:3'],'the edited row is not its own duplicate');
  assert.deepEqual(SRS.csvDuplicates({name_zh:'  '},['name_zh'],files),[],'blank keys never match');
  assert.equal(SRS.csvKeyText('Hello&nbsp; <i>World</i>'),'hello world');
  assert.equal(SRS.csvRowSummary({srs_note_id:'x',tags:'t',name_zh:'你好',definition:'<b>hi</b>',pronunciation:'nǐ hǎo',more:'z'}),'你好 · hi · nǐ hǎo');
});
test('plain search reads note fields as text, without markup or identity columns',()=>{
  assert.equal(SRS.searchableText('<b>所向披靡</b>&nbsp;and {{c1::Paris::capital}} &amp; co'),'所向披靡 and Paris capital & co');
  assert.equal(SRS.searchableText(['a','<i>b</i>']),'a b');
  assert.equal(SRS.noteSearchText({srs_note_id:'b6dd',anki_note_id:'1',tags:'hsk',name_zh:'所向披靡',example:'大嬸的威力真是~',pronunciation:''}),'所向披靡 大嬸的威力真是~');
  assert.equal(SRS.noteSearchText(null),'');
  const card={id:'c1',note_uid:'local:b6dd',group:'chinese-vocab',source:{path:'data/chinese/vocab.csv'}};
  const fields=SRS.browserSearchFields(card,['hsk'],'所向披靡');
  assert.ok(fields.text.includes('所向披靡'),'free words find an unrendered card by its note fields');
  assert.equal(fields.front,undefined,'front: still needs rendered text');
});

test('decks filter by due day as of the start of the study day',()=>{
  const filter=text=>SRS.queryToFilter(SRS.parseQuery(text));
  assert.deepEqual(filter('due:0'),{due:{op:'=',days:0}});
  assert.deepEqual(filter('tag:x due:>=-3 due:<=0'),{all:[{tag_prefixes:['x'],due:{op:'>=',days:-3}},{due:{op:'<=',days:0}}]},'a range is two due constraints');
  assert.deepEqual(filter('due:0 OR due:-3'),{any:[{due:{op:'=',days:0}},{due:{op:'=',days:-3}}]});
  for(const text of ['due:0','tag:x due:>=-3 due:<=0','due:0 OR due:-3','-due:>2'])assert.equal(SRS.filterToQuery(filter(text)),text);
  assert.equal(SRS.queryDeckProblem(SRS.parseQuery('group:a due:<=-1')),null);
  // Only deck filters may read review state.
  const study=decks=>({...studied(manifest(),decks).study});
  SRS.validateStudy(study({d:{name:'D',parent_id:null,filter:{all:[{due:{op:'>=',days:-3}},{due:{op:'<=',days:0}}]}}}));
  assert.throws(()=>SRS.validateStudyFilter({due:{op:'=',days:0}}),/Only study decks/);
  assert.throws(()=>SRS.validateStudy({...study(),profile_rules:[{profile:'default',filter:{due:{op:'=',days:0}}}]}),/Only study decks/);
  for(const due of [{op:'=='},{op:'=',days:1.5},{op:'~',days:0},{op:'=',days:0,extra:1},[0]])
    assert.throws(()=>SRS.validateStudyFilter({due},{deck:true}),/Invalid due filter/,JSON.stringify(due));
  // Cards match on the due day the environment reports, not on their current state.
  const morning={a:day,b:day-3,c:day+1,d:null},env={today:day,dueDay:card=>morning[card.id]};
  const cards=Object.keys(morning).map(id=>({id,group:'g'}));
  const matching=(f,due=env)=>cards.filter(card=>SRS.matchesStudyFilter(card,f,{},due)).map(card=>card.id);
  assert.deepEqual(matching(filter('due:0')),['a']);
  assert.deepEqual(matching(filter('due:>=-3 due:<=0')),['a','b']);
  assert.deepEqual(matching(filter('due:0 OR due:-3')),['a','b']);
  assert.deepEqual(matching(filter('-due:<=0')),['c','d'],'new cards have no due day');
  assert.deepEqual(matching(filter('due:<=0'),null),[],'without due days nothing matches');
  const config=study({today:{name:'Today',parent_id:null,filter:{due:{op:'=',days:0}}},late:{name:'Today::Late',parent_id:'today',filter:{due:{op:'<',days:0}}}});
  const members=SRS.studyMemberships(cards,config,{},env);
  assert.deepEqual([...members.get('today')].sort(),['a','b'],'a parent gathers its children');
  assert.deepEqual([...members.get('late')],['b']);
  for(const card of cards)assert.equal(SRS.studyDeckMatches(card,'today',config,{},env),members.get('today').has(card.id));
  assert.equal(SRS.studyUsesDue(config),true);
  assert.equal(SRS.studyUsesDue(study()),false);
  assert.equal(SRS.studyFilterNeedsMetadata({id:'a'},{any:[{due:{op:'=',days:0}},{groups:['g']}]},{}),true,'a due branch leaves the result open');
  // The card browser's due: reads the same morning due day.
  const predicate=SRS.queryPredicate(SRS.parseQuery('due:-3'),{timing,today:day,value:()=>undefined,morningDueDay:env.dueDay});
  assert.deepEqual(cards.filter(predicate).map(card=>card.id),['b']);
});
test('the morning state is the parent of the first answer today',async()=>{
  const index=await SRS.ReviewIndex.open(`morning-${crypto.randomUUID()}`,'import',timing,indexedDB);
  const ids=['card-0','card-1','card-2','card-3'],known=new Set(ids),yesterday=now-86400000;
  const make=(card,stamp,parent,extra={})=>({...answer(crypto.randomUUID(),stamp),card_id:card,parent,was_new:false,was_review:true,state:{...state(2),due:stamp+86400000*3,anki_due:SRS.dayNumber(stamp,timing)+3,last_review:stamp},...extra});
  const y0=make('card-0',yesterday,'import:import:card-0'),t0=make('card-0',now,y0.id),t1=make('card-0',now+1000,t0.id);
  const t2=make('card-1',now,'import:import:card-1');
  const lost=crypto.randomUUID(),t3=make('card-2',now,lost),t4=make('card-2',now+1000,t3.id);
  const y3=make('card-3',yesterday,'import:import:card-3');
  await index.ingest([y0,t0,t1,t2,t3,t4,y3],known);
  const morning=await index.morningLatest(now);
  assert.equal(morning.get('card-0').id,y0.id,'yesterday\'s answer, before today\'s first');
  assert.equal(morning.get('card-1'),null,'answered today from the imported baseline');
  assert.equal(morning.get('card-2').unknown.id,t3.id,'the parent is not indexed');
  assert.equal(morning.get('card-3').id,y3.id,'not answered today');
  const latest=await index.latest(),activity=await index.activityToday(now);
  const reused=await index.morningLatest(now,{latest,activity});
  assert.deepEqual([...reused.keys()].sort(),ids);
  assert.equal(latest.get('card-0').id,t1.id,'the loaded map is not modified');
  // Due days: from the morning state, the catalog for the baseline, and the answer's flags.
  const card=id=>({id,queue:2,anki_due:day-1,due_ms:now});
  assert.equal(SRS.morningDueDay(card('card-0'),morning,day,timing),SRS.dayNumber(yesterday,timing)+3);
  assert.equal(SRS.morningDueDay(card('card-1'),morning,day,timing),day-1);
  assert.equal(SRS.morningDueDay(card('card-2'),morning,day,timing),day,'due by this morning; counted as today');
  assert.equal(SRS.morningDueDay(card('card-2'),new Map([['card-2',{unknown:{...t3,early:true}}]]),day,timing),null);
  assert.equal(SRS.morningDueDay(card('card-9'),morning,day,timing),day-1,'no events: the catalog');
  index.close();
});

// Reset to new (Anki's Forget) and its undo.
const resetFixture=()=>{
  const first=answer('11111111-1111-4111-8111-111111111111',now-1000);
  const card={id:'card-0'},m=manifest();
  const reset=SRS.resetEvent({card,value:{state:first.state,parent:first.id},position:7,now,deviceId:'computer',manifest:m});
  return {first,card,m,reset,undo:SRS.resetUndoEvent({reset,now:now-5,deviceId:'computer'})};
};
test('reset events carry a new-card state and the state they replace; undos restore it',()=>{
  const {first,reset,undo}=resetFixture();
  assert.equal(SRS.validateEvent(reset,'import'),reset);assert.equal(SRS.validateEvent(undo,'import'),undo);
  assert.deepEqual(reset.previous_state,first.state);assert.equal(reset.parent,first.id);
  assert.deepEqual([reset.state.state,reset.state.queue,reset.state.anki_due,reset.state.stability,reset.state.reps,reset.state.lapses],
    [0,0,7,0,first.state.reps,first.state.lapses],'counts are kept, memory is cleared, and the card joins the new queue');
  assert.ok(!('last_review' in reset.state));
  assert.deepEqual(undo.state,first.state);assert.equal(undo.parent,reset.id);assert.equal(undo.undoes,reset.id);
  assert.equal(undo.review_time_ms,reset.review_time_ms+1,'an undo always sorts after its reset, even on a slow clock');
  assert.throws(()=>SRS.validateEvent({...reset,state:{...reset.state,state:1}},'import'),/must be new/);
  assert.throws(()=>SRS.validateEvent({...reset,previous_state:undefined},'import'),/Invalid scheduler state/);
  assert.throws(()=>SRS.validateEvent({...reset,import_id:'other'},'import'),/Invalid card reset/);
  assert.throws(()=>SRS.validateEvent({...undo,parent:first.id},'import'),/directly follow/);
  assert.equal(SRS.isAnswerEvent(reset),false);assert.equal(SRS.isStateEvent(reset),true);assert.equal(SRS.isStateEvent(undo),true);
  assert.equal(SRS.isAnswerEvent({rating:3}),true,'version 1 answers have no kind');
  assert.equal(SRS.reviewObservation(reset),false,'resets are not recall attempts');
  assert.match(SRS.reviewHistoryLine(reset),/Reset to new · Local$/);assert.match(SRS.reviewHistoryLine(undo),/Reset undone · Local$/);
});
test('planReset skips new and retired cards and appends to the end of the new queue',()=>{
  const cs=cards([0,2,1,2]);cs[3].retired=true;cs[0].baseline.anki_due=41;
  const plan=SRS.planReset(cs,states(cs));
  assert.deepEqual(plan.chosen.map(c=>[c.card.id,c.position]),[['card-1',42],['card-2',43]]);
  assert.deepEqual([...plan.skipped],[['already new',1],['retired',1]]);
  assert.deepEqual([...SRS.planReset([{id:'x'}],new Map()).skipped],[['without a schedule',1]]);
});
test('planSuspension skips retired cards and cards already in the requested state',()=>{
  const cs=cards([0,2,-1,2]);cs[3].retired=true;cs[1].card_settings={suspended:true};cs[2].card_settings={suspended:false};
  const suspend=SRS.planSuspension(cs,states(cs),true);
  assert.deepEqual(suspend.chosen.map(c=>c.id),['card-0','card-2'],'an explicit false overrides an imported suspension');
  assert.deepEqual([...suspend.skipped],[['already suspended',1],['retired',1]]);
  const unsuspend=SRS.planSuspension(cs,states(cs),false);
  assert.deepEqual(unsuspend.chosen.map(c=>c.id),['card-1']);
  assert.deepEqual([...unsuspend.skipped],[['not suspended',2],['retired',1]]);
});
test('a batch of events is written with one read and append per log file, and retries are idempotent',async()=>{
  const files=new Map();let reads=0,appends=0;
  const store={read:async p=>{reads++;return files.get(p)??null;},create:async(p,t)=>files.set(p,t),append:async(p,t)=>{appends++;files.set(p,files.get(p)+t);}};
  const {reset,undo}=resetFixture(),other={...reset,id:'33333333-3333-4333-8333-333333333333',review_time_ms:Date.parse('2026-12-01T00:00:00Z')};
  await SRS.appendReview(store,'reviews',{...answer(),device_id:'computer'});reads=0;
  assert.deepEqual(await SRS.appendReviews(store,'reviews',[reset,undo,other]),['reviews/computer-2026-11.jsonl','reviews/computer-2026-12.jsonl']);
  assert.equal(appends,1,'one append for the November events');
  assert.deepEqual(files.get('reviews/computer-2026-11.jsonl').trim().split('\n').map(JSON.parse).map(e=>e.kind),['answer','reset','reset_undo']);
  const before=files.get('reviews/computer-2026-11.jsonl');
  await SRS.appendReviews(store,'reviews',[reset,undo]);
  assert.equal(files.get('reviews/computer-2026-11.jsonl'),before,'events already logged are not written twice');
  await assert.rejects(SRS.appendReviews(store,'reviews',[{...reset,parent:'import:import:card-0'}]),/ID collision/);
  await assert.rejects(SRS.appendReview(store,'reviews',[reset,other]),/share a log file/);
});
test('a reset becomes the latest state, does not count toward daily limits, and its undo restores the state',async()=>{
  const {first,reset,undo}=resetFixture();
  const index=await SRS.ReviewIndex.open(`reset-${crypto.randomUUID()}`,'import',timing,indexedDB);
  const path='reviews/computer-2026-11.jsonl';let text=JSON.stringify(first)+'\n'+JSON.stringify(reset)+'\n';
  await index.sync([{path,stat:{mtime:1,size:text.length}}],()=>text,new Set(['card-0']));
  assert.equal((await index.latest()).get('card-0').id,reset.id);
  assert.equal(await index.introducedToday(now),1,'only the answer introduced the card');
  assert.deepEqual((await index.reviewsFor('card-0')).map(e=>e.kind),['reset','answer']);
  const morning=await index.morningLatest(now);
  assert.equal(morning.get('card-0'),null,'the state before today\'s first event is the imported baseline');
  text+=JSON.stringify(undo)+'\n';
  await index.sync([{path,stat:{mtime:2,size:text.length}}],()=>text,new Set(['card-0']));
  const latest=(await index.latest()).get('card-0');
  assert.equal(latest.id,undo.id);assert.deepEqual(latest.state,first.state);
  index.close();
  // Today's reset uses none of a deck's review or new allowance.
  const m=studied(manifest()),cs=cards([2,2]);m.study.decks.parent.review_limit=1;
  const resetToday={...reset,card_id:'card-1',state:{...reset.state},previous_state:cs[1].baseline};
  assert.equal(deckCounts(cs,m,now,[resetToday]).parent.review,1);
  assert.equal(SRS.reviewQueueV2(cs,states(cs),[resetToday],m,now,{deckId:'parent'}).review,1);
});

test('backup manager stages and restores a complete snapshot and recovers interrupted swaps',async t=>{
  const {backupStore}=require('../browser/backup.js');
  const {verifyBackup}=require('../browser/backup-reader.js');
  const {restoreBackup,recoverRestore,deleteBackup}=require('../browser/backup-restore.js');
  const f=fs.promises, path=require('node:path');
  const root=await f.mkdtemp(path.join(require('node:os').tmpdir(),'srs-test-'));
  t.after(()=>f.rm(root,{recursive:true,force:true}));
  const adapter={
    list:async p=>{
      const all=await f.readdir(p,{withFileTypes:true});
      return {files:all.filter(e=>e.isFile()).map(e=>p+'/'+e.name),folders:all.filter(e=>e.isDirectory()).map(e=>p+'/'+e.name)};
    },
    stat:async p=>{const s=await f.stat(p);return {type:'file',size:s.size,mtime:s.mtimeMs};},
    exists:async p=>fs.existsSync(p),mkdir:p=>f.mkdir(p),rename:f.rename,remove:f.unlink,
    rmdir:(p,recursive)=>f.rm(p,{recursive}),
    readBinary:async p=>Uint8Array.from(await f.readFile(p)).buffer,
    writeBinary:(p,b)=>f.writeFile(p,new Uint8Array(b))
  };
  async function put(p,value){
    await f.mkdir(path.dirname(root+'/'+p),{recursive:true});
    await f.writeFile(root+'/'+p,JSON.stringify(value));
  }
  const history='data/reviews/anki-2020-01.jsonl';
  await put(history,answer());
  await put('data/manifest.json',{...manifest(),partition_count:1,catalog_layout:'flat'});
  await put('data/cards/cards-00000.json',[{id:'card-0'}]);
  const profiles=SRS.splitProfiles({main:{settings:options}},'main');
  await put('config/profiles.json',profiles.profiles);
  await put('data/weights.json',profiles.weights);
  for(const [key,value] of Object.entries({cards:{groups:{},rules:{}},decks:{decks:{}},sources:{rules:{}},'profile-rules':{rules:[]}}))
    await put('config/'+key+'.json',{format_version:1,...value});
  const progress=()=>{};
  const decompress=globalThis.DecompressionStream;
  let full;
  try{
    globalThis.DecompressionStream=undefined;
    full=await backupStore(adapter,root,progress);
  } finally {globalThis.DecompressionStream=decompress;}
  await put('config/local.json',{version:1});
  const increment=await backupStore(adapter,root,progress);
  const name=path.basename(increment);
  const verify=()=>verifyBackup(adapter,root,name);
  assert.equal((await verify()).cards,1);
  await assert.rejects(deleteBackup(adapter,root,path.basename(full)),/depend/);
  await f.rename(full,full+'.missing');
  await assert.rejects(verify(),/Missing backup/);
  await f.rename(full+'.missing',full);
  const bytes=await f.readFile(increment);
  await f.writeFile(increment,bytes.subarray(0,bytes.length-1));
  await assert.rejects(verify(),/ZIP/);
  const corrupt=Buffer.from(bytes);
  corrupt[30+bytes.readUInt16LE(26)+2]^=128;
  await f.writeFile(increment,corrupt);
  await assert.rejects(verify(),/config/);
  await f.writeFile(increment,bytes);
  await put('config/local.json',{version:2});
  await put('data/new.json',{extra:true});
  const current=async()=>JSON.parse(await f.readFile(root+'/config/local.json','utf8')).version;
  const restore=(overrides={},confirm=()=>true)=>restoreBackup({...adapter,...overrides},root,name,{progress,confirm,invalidate:async()=>{}});
  assert.equal(await restore({},()=>false),null);
  assert.equal(await current(),2);
  assert.equal((await f.readdir(root+'/.backups')).length,2);
  await assert.rejects(restore({writeBinary:async(p,b)=>adapter.writeBinary(p,b.slice(1))}),/Staged file differs/);
  await assert.rejects(restore({rename:async(a,b)=>{
    if(a.endsWith('/next/data'))throw Error('simulated failure');
    await f.rename(a,b);
  }}),/Original data restored/);
  assert.equal(await current(),2);
  assert.ok(await adapter.exists(root+'/data/new.json'));
  await assert.rejects(restore({rename:async(a,b)=>{
    if(a.endsWith('/next/data')||a.endsWith('/old/data'))throw Error('interrupted');
    await f.rename(a,b);
  }}),/Restore interrupted/);
  assert.equal(await recoverRestore(adapter,root),true);
  assert.equal(await recoverRestore(adapter,root),false);
  assert.equal(await current(),2);
  const {safety}=await restore();
  assert.equal(await current(),1);
  assert.equal(await adapter.exists(root+'/data/new.json'),false);
  assert.deepEqual(JSON.parse(await f.readFile(root+'/'+history,'utf8')),answer());
  await restoreBackup(adapter,root,path.basename(safety),{progress,confirm:()=>true,invalidate:async()=>{}});
  assert.equal(await current(),2);
  assert.ok(await adapter.exists(root+'/data/new.json'));
  await deleteBackup(adapter,root,name);
  await deleteBackup(adapter,root,path.basename(full));
});
