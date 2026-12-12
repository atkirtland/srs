    const sessionCache=ReviewerSessionCache.forVault(api.vault,api.metadataCache);
    let readyEpoch=-1;
    const dirty = new Set(), cache = new Map(), skipped = new Set(), indexedStats = new Map();
    let taxonomy, presidents;
    let progressStorage;try{progressStorage=globalThis.sessionStorage;}catch{}
    const scanProgress=new ContentCheckProgress(progressStorage,`${identity}:content-check:${input?.group||""}`);
    let scanSignature;
    function bindScanProgress(){
      if(scanSignature===undefined){
        const versions=api.vault.getFiles().filter(f=>!f.path.startsWith(root+"/")).map(f=>[f.path,f.stat?.mtime,f.stat?.size]).sort((a,b)=>a[0].localeCompare(b[0]));
        scanSignature=JSON.stringify([baseManifest.import_id,baseManifest.revision,configKey,versions]);
      }
      scanProgress.bind(scanSignature);
    }
    function invalidateScanProgress(){scanSignature=undefined;scanProgress.invalidate();}

    let contentCache=new Map(), metadataCache=new Map();const metrics=[];
    const counters={fileReads:0,sourceReads:0,renders:0,indexSyncs:0,schedulingBuilds:0,cardPreparations:0,sessionRestores:0,settingsUpdates:0};
    let hydrationKey, statesSnapshot, statesRevision;
    let profileCache=new Map();
    let runtimeCache, snapshotCache, runtimeDirty=true, indexDirty=true, catalogDirty=true;
    let operation=0, checking=false, membershipCache=new Map();
    let schedulingIndex, runtimeCards, runtimeSources, runtimeSnapshot;
    let runtimePositions=new Map(), knownErrors=new Map();
    let runtimeLoaded, runtimeBase;
    let knownCardIds, reviewFiles, catalogCache;
    const clock=()=>globalThis.performance?.now?.()??Date.now();
    async function measure(name,fn){const start=clock();try{return await fn();}finally{metrics.push({name,ms:Math.round((clock()-start)*100)/100});if(metrics.length>60)metrics.shift();}}
    const performanceButton=toolBody.createEl("button",{text:"Performance details"});
    performanceButton.onclick=()=>{notice.textContent=JSON.stringify({...counters,scheduling:schedulingIndex?.stats})+" · "+metrics.map(x=>`${x.name}: ${x.ms}ms`).join(" · ");};
    const checkButton=toolBody.createEl("button",{text:"Check content"});
    const cancelCheck=toolBody.createEl("button",{text:"Cancel content check"});
    cancelCheck.onclick=()=>{scanProgress.active=false;scanProgress.save();operation++;checking=false;notice.textContent="Content check cancelled; completed results retained.";};
    function resetQueues(){membershipCache.clear();profileCache.clear();schedulingIndex=null;runtimeCards=null;}
    function deckMatches(card,id){return membershipCache.get(id)?.has(card.id)??studyDeckMatches(card,id,studyConfig,manifest);}
    function inScope(card,deck=selectedDeck){return !card.retired && (!activeGroup||card.group===activeGroup) && (!deck || (studyConfig?deckMatches(card,deck):manifest.scheduling.decks[card.deck_id]?.name===manifest.scheduling.decks[deck]?.name||manifest.scheduling.decks[card.deck_id]?.name.startsWith(manifest.scheduling.decks[deck]?.name+"::")));}
    async function rendered(card){
      if(contentCache.has(card.id))return {...card,...contentCache.get(card.id),card_settings:card.card_settings};
      counters.renders++;const generation=sourceGeneration,key=configKey;
      let result;try{result={...await resolveSource({...card}),validation:"valid"};}catch(e){result={...card,content_error:e.message,validation:"error"};}
      if(generation===sourceGeneration&&key===configKey&&!disposed){contentCache.set(card.id,result);
        if(runtimeCards){const position=runtimePositions.get(card.id);if(position!==undefined)runtimeCards[position]=result;if(result.content_error)knownErrors.set(card.id,result);else knownErrors.delete(card.id);}
        schedulingIndex?.update(result);}
      return result;
    }
    // Content search needs rendered text, which lives only in contentCache; the persisted
    // scan progress records just each card's error, so search re-renders uncached cards.
    async function checkContent(deck=selectedDeck,forSearch=false){
      if(checking||busy||managerDirty){
        notice.textContent=managerDirty?"Save or discard card settings before checking content.":checking?"A content check is already running.":"Wait for the current operation to finish, then check content.";return;
      }
      bindScanProgress();scanProgress.active=true;scanProgress.deck=deck;scanProgress.group=activeGroup;scanProgress.save();
      checking=true;const token=++operation;
      try{const all=(await readSources()).filter(c=>inScope(c,deck));
        for(let i=0;i<all.length;i++){
          if(disposed||token!==operation)return;
          const card=all[i];
          if(forSearch?!contentCache.has(card.id):!scanProgress.results.has(card.id)){
            const result=await rendered(card);
            if(disposed||token!==operation)return;
            scanProgress.results.set(card.id,result.content_error||null);
          }
          if(i%100===0)scanProgress.save();
          if(i%25===0){notice.textContent=`Checking content: ${i+1}/${all.length}`;await new Promise(resolve=>setTimeout(resolve,0));}
        }
      }catch(e){message(e);}finally{
        if(!disposed){scanProgress.active=false;scanProgress.save();}
        if(token===operation){checking=false;pending=false;await guardedDraw();}
      }
    }
    checkButton.onclick=()=>checkContent(managing?managerDeck:selectedDeck);

    let resolvedCards, resolvedConfig, sourceGeneration = 0, resolvedGeneration = -1;
    const candidateSources = new Map();
    let manifest, baseManifest, studyConfig, studyKey, panel="", cards = [], config, index, states, shown, configKey, started = 0;
    let rawCards=[], noteBindings=[], studyParts=null;
    let timeKey="", nextWake=Infinity;
    let busy = false, disposed = false, refreshTimer, pending = false, selectedDeck = null;
    let reviewing = Boolean(input?.group);
    // The template group comes only from the embedding note's `group` input.
    const activeGroup=input?.group||"";
    const positionKey=`${identity}:position:${input?.group||""}`;
    try {
      const saved=JSON.parse(localStorage.getItem(positionKey)||"null");
      if(saved&&typeof saved.reviewing==="boolean"){
        reviewing=saved.reviewing;
        selectedDeck=typeof saved.deck==="string"?saved.deck:null;
      }
    }catch{}
    function savePosition(){
      try{localStorage.setItem(positionKey,JSON.stringify({reviewing:reviewing&&!onDemand,deck:selectedDeck,group:activeGroup}));}catch{}
    }
    let deckQuery="", expandedDecks=new Set(), editingDeckId=null;
    // Card browser filters; the deck, review filter and sort are set separately by callers.
    let managing=false, managerFilters=blankBrowserFilters(), managerDeck="", editedCardId=null, managerDirty=false;
    // An on-demand session reviews a fixed list of cards chosen in the card browser,
    // whether or not they are due. Cards leave it once answered, unless still learning.
    let onDemand=null;const ON_DEMAND_CONFIRM=100;
    // Which browser results join an on-demand session besides due cards; kept while the view is open.
    const reviewInclude={new:false,notDue:false,suspended:false};
    let deviceId = input?.device || localStorage.getItem(`${identity}:device-name`);
    if (!["computer","android"].includes(deviceId))deviceId=/Android/i.test(globalThis.navigator?.userAgent||"")?"android":"computer";
    for(const name of ["computer","android"])deviceSelect.createEl("option",{value:name,text:`Device: ${name}`});
    deviceSelect.value=deviceId;
    localStorage.setItem(`${identity}:device-name`,deviceId);
    deviceSelect.onchange=()=>{deviceId=deviceSelect.value;localStorage.setItem(`${identity}:device-name`,deviceId);};
    let startFailed=false;
    const liveView={host,
      reusable:()=>!disposed&&!startFailed,
      // It kept receiving vault events while detached, so only the layout is stale.
      resume:()=>sizeReviewer(),
      dispose};
    liveViews.set(liveKey,liveView);
    function dispose(){
      if(disposed)return;
      saveRuntime();scanProgress.save();disposed=true;operation++;clearTimeout(refreshTimer);
      maintenanceCancelled=true;maintenanceDialogCancel?.();
      removeSizeListeners();host.remove?.();
      if(liveViews.get(liveKey)===liveView)liveViews.delete(liveKey);
      index?.close();catalogCache?.close();
    }
    component.register(dispose);
    const store = {
      async list(directory) {return directory===`${dataRoot}/reviews`?[...reviewFileMap().values()]:api.vault.getFiles().filter(f=>f.path.startsWith(directory+"/"));},
      async read(path) {counters.fileReads++;const f=api.vault.getAbstractFileByPath(path);return f ? api.vault.read(f) : null;},
      async create(path,text) {await api.vault.create(path,text);},
      async write(path,text) {
        await this.mkdir(path.slice(0,path.lastIndexOf('/')));
        const file=api.vault.getAbstractFileByPath(path);
        if(file)await api.vault.modify(file,text);else await api.vault.create(path,text);
      },
      async remove(path) {const file=api.vault.getAbstractFileByPath(path);if(file)await api.vault.delete(file);},
      async mkdir(path) {if(!api.vault.getAbstractFileByPath(path))try{await api.vault.createFolder(path);}catch(error){if(!api.vault.getAbstractFileByPath(path))throw error;}},
      async append(path,text) {const f=api.vault.getAbstractFileByPath(path);if(!f)throw Error(`Missing log: ${path}`);await api.vault.append(f,text);}
    };
    const maintenanceVersions=globalThis.__srsMaintenanceVersions||(globalThis.__srsMaintenanceVersions=new WeakMap());
    if(!maintenanceVersions.has(api.vault)){
      const versions=new Map();maintenanceVersions.set(api.vault,versions);
      for(const name of ['create','modify','delete','rename'])api.vault.on(name,(file,oldPath)=>{if(file?.path)versions.set(file.path,(versions.get(file.path)||0)+1);if(oldPath)versions.set(oldPath,(versions.get(oldPath)||0)+1);});
    }
    const sourceVersions=maintenanceVersions.get(api.vault);
    let maintenanceActive=false,maintenanceCancelled=false,maintenanceDialogCancel=null;
    const refreshCardsButton=toolBody.createEl('button',{text:'Refresh cards'});
    const pruneSourcesButton=toolBody.createEl('button',{text:'Prune missing sources'});
    const cancelMaintenanceButton=toolBody.createEl('button',{text:'Cancel maintenance'});cancelMaintenanceButton.hidden=true;
    cancelMaintenanceButton.onclick=()=>{maintenanceCancelled=true;maintenanceDialogCancel?.();};
    async function maintenanceDialog(title,render){
      if(disposed||maintenanceCancelled)return null;
      const dialog=host.createDiv({cls:'srs-maintenance-dialog',attr:{role:'dialog','aria-modal':'true','aria-label':title}});
      dialog.createEl('h3',{text:title});
      return new Promise(resolve=>{let finished=false;const finish=value=>{if(finished)return;finished=true;maintenanceDialogCancel=null;dialog.remove();resolve(value);};maintenanceDialogCancel=()=>finish(null);render(dialog,finish);});
    }
    async function runMaintenance(prune,sourcePath=null){
      if(busy||checking||managerDirty||maintenanceActive)return;
      maintenanceActive=true;maintenanceCancelled=false;busy=true;let maintenanceCache;
      const buttons=[...host.querySelectorAll('button,select,input,textarea')],disabled=buttons.map(b=>b.disabled);
      buttons.forEach(b=>b.disabled=true);cancelMaintenanceButton.disabled=false;cancelMaintenanceButton.hidden=false;
      try{
        await withStoreLock(identity,async()=>{
          maintenanceCache=await MaintenanceCache.open(identity);
          const io={...store,
            files:()=>api.vault.getFiles().map(f=>({path:f.path,file:true,mtime:f.stat.mtime,size:f.stat.size,version:sourceVersions.get(f.path)||0})),
            stat:path=>{const f=api.vault.getAbstractFileByPath(path);return f?{path,file:!!f.stat,mtime:f.stat?.mtime,size:f.stat?.size,version:sourceVersions.get(path)||0}:null;},
            metadata:async(path,text)=>maintenanceMetadata(path,text),
            replace:async(path,expected,replacement)=>{
              if(disposed||maintenanceCancelled)throw Error('Maintenance cancelled');
              const file=api.vault.getAbstractFileByPath(path);if(!file)throw Error(`Source unavailable: ${path}`);
              if(!api.vault.process)throw Error('This Obsidian version does not support safe source updates');
              await api.vault.process(file,current=>{if(current!==expected)throw Error(`Source changed: ${path}`);return replacement;});
            }
          };
          const engine=new CardMaintenance(io,root,maintenanceCache,{
            sourcePath,
            cancelled:()=>disposed||maintenanceCancelled,
            progress:stats=>{notice.textContent=`Scanning ${stats.path} · ${stats.parsed_files} parsed · ${stats.reused_files} reused`;},
            chooseMapping:plan=>maintenanceDialog(`${plan.old_type} → ${plan.new_type}`, (dialog,finish)=>{
              dialog.createEl('p',{text:`${plan.notes} notes, ${plan.cards} existing cards. Unmapped destination templates create new cards.`});
              const selectors=new Map();for(const key of plan.old_templates){const row=dialog.createDiv();row.createEl('span',{text:key+' → '});const select=row.createEl('select');select.createEl('option',{value:'',text:'Retire (keep history)'});for(const target of plan.new_templates)select.createEl('option',{value:target,text:target});selectors.set(key,select);}
              const error=dialog.createEl('p');const apply=dialog.createEl('button',{text:'Apply mapping to these notes'});
              apply.onclick=()=>{const mapping=Object.fromEntries([...selectors].map(([key,select])=>[key,select.value||null])),targets=Object.values(mapping).filter(Boolean);if(new Set(targets).size!==targets.length){error.textContent='Each destination may be used once.';return;}finish(mapping);};
              dialog.createEl('button',{text:'Cancel'}).onclick=()=>finish(null);
            })
          });
          const plan=await engine.plan(prune);
          if(prune){const confirmed=await maintenanceDialog('Prune missing sources',(dialog,finish)=>{
            dialog.createEl('p',{text:`${plan.result.removable_cards} cards and ${plan.result.removable_notes} notes removable. ${plan.result.protected_cards.length} cards protected.`});
            for(const [label,records]of [['Removable',plan.result.cards],['Protected',plan.result.protected_cards]]){const details=dialog.createEl('details');details.createEl('summary',{text:label});for(const record of records){const row=details.createDiv();row.createEl('span',{text:`${record.rule} · ${record.card_id} `});if(record.source)row.createEl('a',{text:'Open source',href:`obsidian://open?vault=${encodeURIComponent(api.vault.getName())}&file=${encodeURIComponent(record.source)}`,attr:{target:'_blank',rel:'noopener'}});}}
            if(plan.result.removable_cards)dialog.createEl('button',{text:'Remove these cards and notes'}).onclick=()=>finish(true);
            dialog.createEl('button',{text:'Close'}).onclick=()=>finish(false);
          });if(!confirmed)return;}
          const result=await engine.apply(plan);notice.textContent=JSON.stringify(result);
          sessionCache.invalidate();reviewFiles=null;cache.clear();contentCache.clear();metadataCache.clear();candidateSources.clear();taxonomy=null;presidents=null;runtimeDirty=true;catalogDirty=true;indexDirty=true;invalidateScanProgress();sourceGeneration++;resetQueues();
          const scan=result.scan;
          maintenanceResult=sourcePath?`File synced: ${result.added} added · ${result.updated} updated · ${result.retired} retired.`:(prune?`Pruned ${result.removable_cards} cards and ${result.removable_notes} notes.`:`Refresh complete: ${result.added} added · ${result.updated} updated · ${result.cards} total cards.`)+` ${scan.parsed_files} files parsed · ${scan.reused_files} reused · ${scan.hashed_files} hashed.`;
          maintenanceIssues=result.issues||[];
        });
      }catch(error){maintenanceResult=error.message;}
      finally{maintenanceCache?.close();maintenanceActive=false;busy=false;cancelMaintenanceButton.hidden=true;buttons.forEach((b,i)=>b.disabled=disabled[i]);pending=false;if(!disposed){await guardedDraw();notice.textContent=maintenanceResult||'Maintenance closed.';
        if(maintenanceIssues.length){const details=notice.createEl('details');details.createEl('summary',{text:`${maintenanceIssues.length} source issues`});for(const issue of maintenanceIssues)details.createEl('p',{text:`${issue.rule} · ${issue.path}: ${issue.error}`});}
      }maintenanceResult='';maintenanceIssues=[];}
    }
    let maintenanceResult='',maintenanceIssues=[];
    refreshCardsButton.onclick=()=>runMaintenance(false);pruneSourcesButton.onclick=()=>runMaintenance(true);

    async function json(path) {const text=await store.read(path);if(text===null)throw Error(`Missing SRS file: ${path}`);return JSON.parse(text);}
    async function cachedConfiguration(){if(!runtimeCache||runtimeDirty){runtimeCache=await measure("Configuration",runtimeConfiguration);runtimeDirty=false;}return runtimeCache;}
    async function runtimeConfiguration(){
      if(await store.read(`${dataRoot}/catalog.pending.json`)!==null)throw Error("Catalog update in progress; reopen this view to recover it.");
      if(await store.read(`${root}/config/sources.json`)!==null){
        const parts={};
        await Promise.all(Object.entries({sources:"config/sources.json",cards:"config/cards.json",decks:"config/decks.json",assignments:"config/profile-rules.json",profiles:"data/profiles.json"}).map(async([key,path])=>{parts[key]=await json(`${root}/${path}`);}));
        return {study:composeStudyDocuments(parts),templates:parts.cards,parts};
      }
      const text=await store.read(`${root}/study.json`);
      return {study:text===null?null:validateStudy(JSON.parse(text)),templates:await json(`${root}/config.json`),parts:null};
    }
    function message(e) {notice.textContent=String(e.message||e);}
    function clearCard() {swipeAction=null;swipeStart=null;context.empty();front.hidden=false;front.empty();back.empty();actions.empty();secondaryActions.empty();source.empty();cardHeader.hidden=true;cardMenu.hidden=true;cardMenu.open=false;homepage.empty();shown=null;}
    function reviewFileMap(){
      if(!reviewFiles)reviewFiles=new Map(api.vault.getFiles().filter(f=>f.path.startsWith(`${dataRoot}/reviews/`)&&LOG_PATTERN.test(f.path.split("/").at(-1))).map(f=>[f.path,f]));
      return reviewFiles;
    }
    function logFiles(){return [...reviewFileMap().values()].map(f=>({path:f.path,stat:f.stat?{...f.stat}:undefined}));}
    // Apply settings events to the cached snapshot, runtime cards and scheduling index in
    // place. Returns false, changing nothing, when a change needs the full rebuild: a profile
    // change (scheduler and limits) or one that moves the card between decks or profiles
    // (tag filters), since the index's deck keys are fixed at construction.
    async function applyCardSettings(events) {
      if(!events.length)return true;
      if(events.some(event=>Object.hasOwn(event.changes,"profile")))return false;
      const profileOf=card=>{try{return studyProfileId(card,studyConfig,manifest);}catch(e){return `error:${e.message}`;}};
      const decksOf=card=>[...studyMemberships([card],studyConfig,manifest)].filter(([,ids])=>ids.has(card.id)).map(([id])=>id).join("\n");
      const updates=[];
      for(const id of new Set(events.map(event=>event.card_id))){
        const settings=await index.cardSettingsFor(id),position=runtimePositions.get(id),card=runtimeCards?.[position];
        const next=card&&{...card,card_settings:settings};
        if(next&&studyConfig&&(decksOf(card)!==decksOf(next)||profileOf(card)!==profileOf(next)))return false;
        updates.push({id,settings,position,next});
      }
      for(const {id,settings,position,next} of updates){
        snapshotCache.settings.set(id,settings);
        if(!next)continue;
        runtimeCards[position]=next;if(next.content_error)knownErrors.set(id,next);
        schedulingIndex?.update(next,states.get(id));
      }
      counters.settingsUpdates++;
      return true;
    }
    async function syncIndex() {
      counters.indexSyncs++;
      const force=new Set([...dirty].filter(p=>p.startsWith(`${dataRoot}/reviews/`)));
      const changes=[],files=logFiles();
      const result=await index.sync(files,async f=>{const t=await store.read(f.path);if(t===null)throw Error(`Log disappeared: ${f.path}`);return t;},knownCardIds,{
        force, shouldStop:()=>disposed, readSchedulerConfig:id=>store.read(`${dataRoot}/scheduler-configs/${id}.json`),
        onEvents:batch=>changes.push(...batch),
        progress:n=>{if(!disposed && n>=500)notice.textContent=`Indexing reviews: ${n.toLocaleString()}…`;}
      });
      if(result.rebuilt)invalidateAnalytics();else recordAnalytics(changes);
      for(const path of force)dirty.delete(path);
      for(const f of files)if(f.stat)indexedStats.set(f.path,`${f.stat.mtime}:${f.stat.size}`);
      if(snapshotCache){
        if(result.rebuilt||!await applyCardSettings(changes.filter(e=>e.kind==='card_settings'))){snapshotCache=null;runtimeCards=null;schedulingIndex=null;indexDirty=true;}
        else {
          snapshotCache.activityIds??=new Set(snapshotCache.activity.map(e=>e.id));
          const touched=new Set();
          for(const event of changes){
            if(event.kind==='historical_review'||event.kind==='scheduling_baseline'||event.kind==='card_settings')continue;
            touched.add(event.card_id);
            if(event.kind!=='anki_state'&&!snapshotCache.activityIds.has(event.id)&&studyDay(event.review_time_ms,manifest.timing)===studyDay(Date.now(),manifest.timing)){
              snapshotCache.activityIds.add(event.id);snapshotCache.activity.push(event);schedulingIndex?.addActivity(event);
            }
          }
          for(const id of touched){
            const latest=await index.get("latest",id);snapshotCache.latest.set(id,latest);
            const card=runtimeCards?.[runtimePositions.get(id)];
            if(card){const value=current(card,states.get(id)?.state,latest);states.set(id,value);schedulingIndex?.update(card,value);}
          }
          indexDirty=false;
        }
      }
      return result;
    }
    async function noteAt(file) {
      let stored=cache.get(file.path);
      if(!stored || !file.stat || stored.mtime!==file.stat.mtime || stored.size!==file.stat.size || dirty.has(file.path)) {
        counters.sourceReads++;
        const text=await api.vault.read(file);
        if(file.path.endsWith(".csv")) stored={rows:indexRows(parseCSV(text))};
        else {
          // Obsidian owns YAML parsing on both supported platforms.
          const metadata=api.metadataCache.getFileCache(file)?.frontmatter || {};
          stored={metadata,body:text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/,""),text};
        }
        Object.assign(stored,{mtime:file.stat?.mtime,size:file.stat?.size});cache.set(file.path,stored);dirty.delete(file.path);
      }
      return stored;
    }
    async function resolveSource(card,metadataOnly=false) {
      if(!card.template)throw Error("No editable template mapped to this Anki card ordinal");
      if(!card.template.enabled)throw Error("Template disabled in config/cards.json");
      if(!card.source)throw Error("Unresolved vault source");
      if(card.source.error)throw Error(card.source.error);
      let path=card.source.path;
      if(!path && card.source.candidates) {
        const key=canonical(card.source.candidates);
        if(!candidateSources.has(key)) {
          const identities=new Map();
          for(const file of api.vault.getFiles().filter(f=>card.source.candidates.some(p=>f.path===p||f.path.startsWith(p+"/")))) {
            const note=await noteAt(file);
            const uids=note.rows ? note.rows.keys() : [note.metadata?.anki_note_id ? `anki:${note.metadata.anki_note_id}` : `local:${(note.metadata?.srs_note_id || note.metadata?.srs_uid)}`];
            for(const uid of uids) {
              if(!identities.has(uid))identities.set(uid,[]);
              identities.get(uid).push(file.path);
            }
          }
          candidateSources.set(key,identities);
        }
        const matches=candidateSources.get(key).get(card.note_uid)||[];
        if(matches.length!==1)throw Error(matches.length?"Duplicate vault source identity":"Unresolved vault source");
        path=matches[0];
      }
      const file=api.vault.getAbstractFileByPath(path);
      if(!file)throw Error(`Missing vault source: ${path}`);
      // Membership needs raw properties/tags, never rendered fields or taxonomy preparation.
      const cachedMetadata=metadataOnly&&card.source.kind!=="block"&&!path.endsWith(".csv")?api.metadataCache.getFileCache(file)?.frontmatter:null;
      const data=cachedMetadata?{metadata:cachedMetadata}:await noteAt(file);
      let metadata=data.rows?data.rows.get(card.note_uid):data.metadata;
      if(card.source.prepare==="prepare_taxonomy_notes") {
        if(!taxonomy) {
          const notes=[];
          for(const f of api.vault.getFiles().filter(f=>f.path.startsWith("wiki/life/")&&f.path.endsWith(".md"))) {
            const parsed=await noteAt(f);
            if(Object.keys(parsed.metadata).length)notes.push({path:f.path,filename:f.basename||f.path.split("/").at(-1).replace(/\.md$/,""),metadata:parsed.metadata});
          }
          taxonomy=prepareTaxonomy(notes);
        }
        metadata=taxonomy.get(path)||metadata;
      }
      if(card.source.prepare==="prepare_president_notes") {
        if(!presidents){
          const notes=[];
          for(const f of api.vault.getFiles().filter(f=>f.path.startsWith("wiki/people/us-presidents/")&&f.path.endsWith(".md"))){
            const parsed=await noteAt(f);
            notes.push({path:f.path,filename:f.basename||f.path.split("/").at(-1).replace(/\.md$/,""),metadata:parsed.metadata});
          }
          presidents=preparePresidents(notes);
        }
        metadata=presidents.get(path)||metadata;
      }
      if(card.source.kind==="block") {
        const matches=(data.blocks??=sourceBlocks(data.text)).filter(block=>block.identity===card.note_uid);
        if(matches.length!==1)throw Error(matches.length?"Duplicate block identity":"Missing Markdown block identity");
        metadata={...metadata,$front:matches[0].front,$back:matches[0].back,tags:[...new Set([...(Array.isArray(metadata.tags)?metadata.tags:String(metadata.tags||"").split(/\s+/).filter(Boolean)),...matches[0].tags])]};
      }
      if(!metadata)throw Error(`Missing source identity: ${card.note_uid}`);
      if(card.source.kind!=="block" && !data.rows && (metadata.anki_note_id || metadata.srs_note_id || metadata.srs_uid)) {
        const uid=metadata.anki_note_id?`anki:${metadata.anki_note_id}`:`local:${metadata.srs_note_id || metadata.srs_uid}`;
        if(uid!==card.note_uid)throw Error("Source identity changed");
      }
      const note={metadata,body:data.body,filename:file.basename||file.path.split("/").at(-1).replace(/\.md$/,""),path,lookups:{us_states:US_STATES}};
      card.properties=metadata;
      card.source_tags=Array.isArray(metadata.tags)?metadata.tags:String(metadata.tags||"").split(/\s+/).filter(Boolean);
      if(metadataOnly)return {...card,source:{...card.source,path},validation:"unchecked"};
      const fields=fieldsFromNote(card,note);
      const special={...fields,Deck:manifest.scheduling?.decks[card.deck_id]?.name||"",Subdeck:manifest.scheduling?.decks[card.deck_id]?.name.split("::").at(-1)||"",Card:card.template.key,Type:card.anki_notetype,Tags:Array.isArray(metadata.tags)?metadata.tags.join(" "):String(metadata.tags||"")};
      const images=text=>resolveImageEmbeds(text,path,
        (target,source)=>api.metadataCache.getFirstLinkpathDest(target,source),
        file=>api.vault.getResourcePath(file));
      const frontText=images(renderV2(card.template.front,special,card.anki_ordinal,false,config));
      const backText=images(renderV2(card.template.back,{...special,FrontSide:frontText},card.anki_ordinal,true,config));
      templateScriptParts(frontText,config.allow_javascript);templateScriptParts(backText,config.allow_javascript);
      if(!frontText.trim())throw Error("Template produced an empty question");
      return {...card,source:{...card.source,path},fields,frontText,backText};
    }
    async function readSources() {
      if(resolvedCards && resolvedConfig===configKey && resolvedGeneration===sourceGeneration)return resolvedCards;
      const generation=sourceGeneration;

      const result=[];
      const metadataFilters=[...Object.values(studyConfig?.decks||{}).map(d=>d.filter),...(studyConfig?.profile_rules||[]).map(r=>r.filter)].filter(filter=>/"(?:tags|tag_prefixes|properties)"/.test(JSON.stringify(filter)));
      const prepared=configuredCards(cards,config).map(configured=>{
        const rule=studyConfig?.source_rules[configured.group];
        const card=rule && configured.source ? {...configured,source:{...configured.source,fields:rule.fields,prepare:rule.prepare||null}}:configured;
        return {card,needsMetadata:!card.retired&&metadataFilters.some(filter=>studyFilterNeedsMetadata(card,filter,manifest))};
      });
      // Fetch each directly located text source once, with bounded concurrency.
      // Resolution below still reports source errors on the individual card.
      const files=new Map();
      for(const {card,needsMetadata} of prepared)if(needsMetadata&&!metadataCache.has(card.id)&&card.source?.path){
        const file=api.vault.getAbstractFileByPath(card.source.path);
        if(file&&(card.source.kind==="block"||file.path.endsWith(".csv")||!api.metadataCache.getFileCache(file)?.frontmatter))files.set(file.path,file);
      }
      await readCatalogPartitions([...files.values()],async file=>{try{await noteAt(file);}catch{}return [];});
      for(const {card,needsMetadata} of prepared){
        try {
          if(needsMetadata){if(!metadataCache.has(card.id))metadataCache.set(card.id,await resolveSource({...card},true));result.push(metadataCache.get(card.id));}
          else result.push({...card,validation:"unchecked"});
        }
        catch(e) {result.push({...card,content_error:e.message});}
      }
      resolvedCards=result;resolvedConfig=configKey;resolvedGeneration=generation;
      return result;
    }
    function current(card,baseline,latest) {return latest?{state:latest.state,parent:latest.id}:{state:baseline,parent:`import:${manifest.import_id}:${card.id}`};}
    async function baseline(card) {
      if(card.baseline)return card.baseline;
      const options=effectiveSettings(card,manifest);
      const key=`${card.id}:${await hash(canonical(options))}`;
      let state=await index.get("baselines",key);
      if(!state) {
        const history=card.history || (card.history_path ? (await json(`${dataRoot}/${card.history_path}`))[card.id] : await index.historyFor(card.id));
        state=createScheduler(options).initialize({card,history});
        await index.put("baselines",key,state);
      }
      return state;
    }
    function displayCardContent(container,text) {
      const {html,scripts}=templateScriptParts(text,config.allow_javascript);
      const side=container.createDiv();
      dv.el("div",html,{container:side});
      runTemplateScripts(side,scripts);
    }
    // `active` is the current card's queue kind; its count label is highlighted.
    function showCounts(el,n,active=null) {
      const current=active==="new"?"new":active==="intraday"||active==="interday"?"learning":active==="review"?"review":null;
      const label=(kind,text,sep)=>{if(sep)el.createEl("span",{text:" · "});el.createEl("span",{text,cls:`srs-${kind}${kind===current?" srs-active":""}`});};
      label("new",`${n.new ?? n.fresh ?? 0} new`,false);
      label("learning",`${n.learning||0} learning`,true);
      label("review",`${n.review||0} review`,true);
      if(n.errors)el.createEl("span",{text:` · ${n.errors} content errors`,cls:"srs-errors"});
    }
    function contentProblems(available) {
      return [...knownErrors.values()].filter(c=>c.content_error && (!activeGroup || c.group===activeGroup) &&
        (studyConfig ? !selectedDeck || deckMatches(c,selectedDeck) : !selectedDeck || manifest.scheduling.decks[c.deck_id]?.name===manifest.scheduling.decks[selectedDeck]?.name ||
          manifest.scheduling.decks[c.deck_id]?.name.startsWith(manifest.scheduling.decks[selectedDeck]?.name+"::")));
    }
    function showErrors(available) {
      const count=schedulingIndex?.counts(selectedDeck,activeGroup).errors??contentProblems(available).length;
      if(!count)return;
      const details=homepage.createEl("details");details.createEl("summary",{text:`Inspect ${count} content errors`});
      let loaded=false;
      details.ontoggle=()=>{
        if(!details.open||loaded)return;loaded=true;
        for(const category of groupContentErrors(contentProblems(available))){
          const section=details.createEl("details");section.createEl("summary",{text:`${category.category} · ${category.groups.reduce((n,g)=>n+g.cards.length,0)} errors`});
          for(const group of category.groups){
            const bucket=section.createEl("details");bucket.createEl("summary",{text:`${group.type} · ${group.error} · ${group.cards.length} cards`});
            let offset=0,more;
            const page=()=>{
              more?.remove();
              for(const card of group.cards.slice(offset,offset+50)){
                const row=bucket.createDiv();row.createEl("p",{text:card.note_uid||card.id});
                if(card.source?.path)row.createEl("a",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
              }
              offset+=50;
              if(offset<group.cards.length){more=bucket.createEl("button",{text:"Show more cards"});more.onclick=page;}
            };
            bucket.ontoggle=()=>{if(bucket.open&&offset===0)page();};
          }
        }
      };
    }

