  (async () => {
    const api = dv.app, component = dv.component;
    const root = input?.root || "ankobs-srs", dataRoot = `${root}/data`;
    const identity = `ankobs-srs:${api.vault.getName()}:${root}`;
    // Dataview re-runs this script on the same component when a hidden view is shown
    // after any indexed file changed, after emptying the container but without
    // unloading the previous run. Reattach that live reviewer instead of loading a
    // second copy; only a run that failed to start is replaced.
    const liveViews=component.__srsLiveViews||(component.__srsLiveViews=new Map());
    const liveKey=`${identity}:${input?.group||""}`;
    const previousView=liveViews.get(liveKey);
    if(previousView?.reusable()){dv.container.appendChild(previousView.host);previousView.resume();return;}
    previousView?.dispose();
    const host = dv.container.createDiv({cls:"ankobs-srs"});
    const notice = host.createDiv({cls:"srs-notice",attr:{role:"status","aria-live":"polite"}}), controls = host.createDiv({cls:"srs-toolbar"});
    const home = controls.createEl("button",{text:"Decks"});
    // Answers this session can still take back, newest last. Each undo removes the
    // newest log line, so they come off strictly in reverse order.
    const undoStack=[],UNDO_LIMIT=50;
    const undoReview=()=>undoStack[undoStack.length-1];
    const manage = controls.createEl("button",{text:"Cards"});
    const analyticsButton=controls.createEl("button",{text:"Analytics"});
    const profilesButton=controls.createEl("button",{text:"Profiles"});
    const sourcesButton=controls.createEl("button",{text:"Sources"});
    const tools = controls.createEl("details",{cls:"srs-tools"});
    tools.createEl("summary",{text:"Tools"});
    const toolBody = tools.createDiv();
    const deviceSelect = toolBody.createEl("select",{attr:{"aria-label":"This device"}});
    const refresh = toolBody.createEl("button",{text:"Reload reviewer"});
    const rebuild = toolBody.createEl("button",{text:"Rebuild local index"});
    const content = host.createDiv({cls:"srs-content"});
    const context = content.createDiv({cls:"srs-context"});
    const counts = content.createDiv({cls:"srs-counts"}), homepage = content.createDiv();
    const cardHeader=content.createDiv({cls:"srs-card-header"});
    const front=content.createDiv({cls:"srs-front"}), back=content.createDiv({cls:"srs-back"});
    const actions = host.createDiv({cls:"srs-actions"});
    const answerFeedback=host.createDiv({cls:"srs-answer-feedback",attr:{role:"status","aria-live":"polite","aria-atomic":"true"}});
    const secondaryActions=host.createDiv({cls:"srs-secondary-actions"});
    let swipeAction=null,swipeStart=null;
    const interactive="button,a,input,textarea,select,summary,details,[contenteditable],audio,video";
    content.addEventListener("touchstart",event=>{
      swipeStart=null;
      if(event.touches.length!==1||event.target.closest(interactive)||globalThis.getSelection?.()?.toString())return;
      const t=event.touches[0];swipeStart={x:t.clientX,y:t.clientY,time:Date.now(),action:swipeAction};
    },{passive:true});
    content.addEventListener("touchmove",event=>{
      if(!swipeStart)return;
      if(event.touches.length!==1){swipeStart=null;return;}
      const t=event.touches[0];
      if(Math.abs(t.clientY-swipeStart.y)>24&&Math.abs(t.clientY-swipeStart.y)>Math.abs(t.clientX-swipeStart.x))swipeStart=null;
    },{passive:true});
    content.addEventListener("touchcancel",()=>{swipeStart=null;},{passive:true});
    content.addEventListener("touchend",event=>{
      const start=swipeStart;swipeStart=null;
      if(!start||busy||!start.action||start.action!==swipeAction||globalThis.getSelection?.()?.toString())return;
      const t=event.changedTouches[0];
      const direction=reviewSwipe(t.clientX-start.x,t.clientY-start.y,Date.now()-start.time);
      if(direction)start.action(direction);
    },{passive:true});
    const cardName=cardHeader.createEl("h3",{cls:"srs-card-name"});
    const cardMenu=cardHeader.createEl("details",{cls:"srs-tools srs-card-menu"});
    cardMenu.createEl("summary",{text:"⋯",attr:{"aria-label":"Card actions"}});
    const cardMenuBody=cardMenu.createDiv();
    const source=cardMenuBody.createDiv();
    const undoButton=cardMenuBody.createEl("button",{text:"Undo review"});
    undoButton.disabled=true;
    cardMenu.hidden=true;
    cardHeader.hidden=true;
    // While reviewing, the reviewer fills the visible part of the note's own scroll
    // container (reading view or Live Preview) and that container stops scrolling,
    // so the toolbar and answer buttons stay put and only the card scrolls. Sizing
    // from the container, not the window, keeps the buttons above Obsidian's mobile
    // navigation bar and header.
    let lockedScroller=null,lockedOverflow="",scrollerObserver=null,topGap=0;
    function unlockScroller(){
      if(!lockedScroller)return;
      lockedScroller.style.overflowY=lockedOverflow;scrollerObserver?.disconnect();lockedScroller=null;
    }
    function sizeReviewer(){
      if(disposed||host.isConnected===false||!host.getBoundingClientRect)return;
      const top=Math.max(0,host.getBoundingClientRect().top);
      host.style?.setProperty("--srs-top",`${top}px`);
      if(host.getAttribute?.("data-reviewing")!=="true"){
        unlockScroller();host.style?.removeProperty?.("--srs-height");
        if(topGap){topGap=0;host.style.marginTop="";}
        return;
      }
      const scroller=host.closest?.(".markdown-preview-view, .cm-scroller")||host.closest?.(".view-content");
      if(scroller!==lockedScroller){
        unlockScroller();
        if(scroller){
          lockedScroller=scroller;lockedOverflow=scroller.style.overflowY;
          if(globalThis.ResizeObserver){scrollerObserver??=new ResizeObserver(()=>sizeReviewer());scrollerObserver.observe(scroller);}
        }
      }
      if(scroller)scroller.style.overflowY="hidden";
      // A hidden tab measures as zero; its observer re-sizes once it is shown.
      const box=host.getBoundingClientRect();if(!box.width&&!box.height)return;
      const band=visibleBand(scroller);
      if(scroller&&Number.isFinite(band.top))scroller.scrollTop+=host.getBoundingClientRect().top-band.top;
      // A reviewer at the very top of the note cannot scroll any lower, so it is
      // pushed below whatever covers the top instead.
      const natural=host.getBoundingClientRect().top-topGap;
      topGap=Number.isFinite(band.top)?Math.max(0,Math.ceil(band.top-natural)):0;
      host.style.marginTop=topGap?`${topGap}px`:"";
      const height=Math.floor(band.bottom-(natural+topGap));
      if(Number.isFinite(height)&&height>=200)host.style.setProperty("--srs-height",`${height}px`);
      else host.style?.removeProperty?.("--srs-height");
    }
    // The part of the screen the reviewer can use. On mobile the note's scroll area
    // runs under the status bar and camera cutout, and Obsidian's header, bottom bar
    // and editing toolbar float over it, so each of those is cut off the top or bottom.
    function visibleBand(scroller){
      const viewport=globalThis.visualViewport,screenHeight=globalThis.innerHeight||Infinity;
      let top=viewport?viewport.offsetTop:0,bottom=viewport?viewport.offsetTop+viewport.height:screenHeight;
      if(scroller){
        const frame=scroller.getBoundingClientRect();
        if(frame.height>0){top=Math.max(top,frame.top);bottom=Math.min(bottom,frame.bottom);}
      }
      const inset=safeInsets();
      top=Math.max(top,inset.top);bottom=Math.min(bottom,screenHeight-inset.bottom);
      const header=host.closest?.(".workspace-leaf-content")?.querySelector?.(".view-header");
      const bars=[header,...(globalThis.document?.querySelectorAll?.(".mobile-navbar, .mobile-toolbar")||[])];
      for(const bar of bars){
        if(!bar?.getBoundingClientRect||host.contains?.(bar))continue;
        const box=bar.getBoundingClientRect(),style=globalThis.getComputedStyle?.(bar);
        if(box.width<=0||box.height<=0||box.bottom<=top||box.top>=bottom)continue;
        if(style&&(style.visibility==="hidden"||style.display==="none"||Number(style.opacity)===0))continue;
        if((box.top+box.bottom)/2<(top+bottom)/2)top=box.bottom;else bottom=box.top;
      }
      return {top:top+4,bottom:bottom-4};
    }
    // Reads the phone's camera-cutout and gesture-bar insets, which only CSS exposes.
    let insetProbe=null;
    function safeInsets(){
      const doc=globalThis.document;
      if(!insetProbe&&doc?.createElement&&doc.body?.appendChild){
        insetProbe=doc.createElement("div");insetProbe.className="srs-inset-probe";doc.body.appendChild(insetProbe);
      }
      const style=insetProbe&&globalThis.getComputedStyle?.(insetProbe);
      return {top:parseFloat(style?.paddingTop)||0,bottom:parseFloat(style?.paddingBottom)||0};
    }
    const onVisible=()=>{if(globalThis.document?.visibilityState!=="hidden")sizeReviewer();};
    globalThis.addEventListener?.("resize",sizeReviewer);
    globalThis.visualViewport?.addEventListener("resize",sizeReviewer);
    globalThis.document?.addEventListener?.("visibilitychange",onVisible);
    if(api.workspace?.on)component.registerEvent(api.workspace.on("resize",sizeReviewer));
    function removeSizeListeners(){
      globalThis.removeEventListener?.("resize",sizeReviewer);globalThis.visualViewport?.removeEventListener("resize",sizeReviewer);
      globalThis.document?.removeEventListener?.("visibilitychange",onVisible);
      unlockScroller();insetProbe?.remove?.();insetProbe=null;
    }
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
    const blankFilters=()=>({text:"",front:"",back:"",path:"",id:"",status:"all",group:"",template:"",tags:[],tagMode:"all",due:"all",dueFrom:"",dueTo:""});
    let managing=false, managerFilters=blankFilters(), managerDeck="", editedCardId=null, managerDirty=false;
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

    // `suspended` lists cards that were suspended when chosen; only those may be
    // reviewed while suspended, so suspending a card mid-session still removes it.
    function startOnDemand(ids,label,suspended=[]){
      onDemand={ids,members:new Set(ids),done:new Set(),suspended:new Set(suspended),label};
      panel="";managing=false;managerDirty=false;reviewing=true;guardedDraw();
    }
    function sessionKind(card){const s=states.get(card.id)?.state;return !s||s.state===State.New?"new":s.state===State.Review?"review":"intraday";}
    // Unanswered cards in list order; answered cards return only while a learning
    // step is in reach. Due learning cards go first, like Anki's filtered decks.
    function onDemandQueue(){
      const now=Date.now(),due=[],ahead=[],remaining=[],n={new:0,learning:0,review:0,errors:0};let waiting=0;
      for(const id of onDemand.ids){
        const card=runtimeCards?.[runtimePositions.get(id)],value=states.get(id);
        if(!card||card.retired||skipped.has(id)||(cardSuspended(card,value)&&!onDemand.suspended.has(id)))continue;
        if(onDemand.done.has(id)){
          const q=value?.state?.queue;
          if(q!==1&&q!==4)continue;
          if(queueKind(card,value,manifest,now)!=="intraday")waiting++;
          else (value.state.due<=now?due:ahead).push(card);
        }else remaining.push(card);
        const kind=sessionKind(card);n[kind==="intraday"?"learning":kind]++;if(card.content_error)n.errors++;
      }
      const byDue=(a,b)=>states.get(a.id).state.due-states.get(b.id).state.due;
      return {...n,waiting,cards:[...due.sort(byDue),...remaining,...ahead.sort(byDue)]};
    }
    function openCardSettings(card) {
      if(!leaveEditor())return;
      panel="";managing=true;managerMetric="all";editedCardId=card.id;managerDirty=false;guardedDraw();
    }
    function leaveEditor() {
      if(managerDirty){notice.textContent="You have unsaved changes. Save them or use the discard/close action before navigating.";return false;}
      return true;
    }
    function showDecks(queue,available) {
      homepage.createEl("h2",{text:"Decks"});
      homepage.createEl("p",{text:"Choose a deck to study, or browse its cards. Counts include subdecks.",cls:"srs-muted"});
      const filters=homepage.createDiv({cls:"srs-deck-filters"});
      const search=filters.createEl("input",{type:"search",value:deckQuery,attr:{placeholder:"Find a deck…","aria-label":"Find a deck"}});
      const expand=filters.createEl("button",{text:"Expand all"}),collapse=filters.createEl("button",{text:"Collapse all"});
      if(studyConfig)filters.createEl("button",{text:"New deck"}).onclick=()=>{editingDeckId=null;panel="deck";guardedDraw();};
      const list=homepage.createDiv({cls:"srs-deck-list"});
      function render() {
        list.empty();const query=deckQuery.trim().toLocaleLowerCase();
        const matches=node=>node.name.toLocaleLowerCase().includes(query)||node.children.some(matches);
        const build=(nodes,container)=>{for(const n of nodes) {
          if(query && !matches(n))continue;
          const details=container.createEl("details",{cls:"srs-deck"});
          details.open=Boolean(query)||expandedDecks.has(n.id);
          details.ontoggle=()=>{if(query)return;if(details.open)expandedDecks.add(n.id);else expandedDecks.delete(n.id);};
          const summary=details.createEl("summary",{attr:{"aria-label":n.name}});
          summary.createEl("span",{text:n.name.split("::").at(-1),cls:"srs-deck-name"});
          const badges=summary.createDiv({cls:"srs-deck-counts"});showCounts(badges,n);
          const buttons=summary.createDiv({cls:"srs-deck-actions"});
          buttons.createEl("button",{text:"Review",attr:{"aria-label":`Review ${n.name}`}}).onclick=e=>{e.preventDefault();selectedDeck=n.id;onDemand=null;reviewing=true;guardedDraw();};
          buttons.createEl("button",{text:"Browse cards",attr:{"aria-label":`Browse cards in ${n.name}`}}).onclick=e=>{
            e.preventDefault();managerDeck=n.id;managerMetric="all";managerFilters=blankFilters();editedCardId=null;managing=true;guardedDraw();
          };
          if(studyConfig)buttons.createEl("button",{text:"Edit",attr:{"aria-label":`Edit deck ${n.name}`}}).onclick=e=>{e.preventDefault();editingDeckId=n.id;panel="deck";guardedDraw();};
          const children=details.createDiv({cls:"srs-subdecks"});build(n.children,children);
          if(!n.children.length)details.open=false;
        }};build(queue.tree,list);
        if(!list.children.length)list.createEl("p",{text:"No decks match. Try another name.",cls:"srs-empty"});
      }
      search.oninput=()=>{deckQuery=search.value;render();};
      expand.onclick=()=>{const add=nodes=>{for(const n of nodes){expandedDecks.add(n.id);add(n.children);}};add(queue.tree);render();};
      collapse.onclick=()=>{expandedDecks.clear();deckQuery="";search.value="";render();};
      render();showErrors(available);
    }
    // One full scan per period and study day. Answers and undos saved by this view update
    // the report in place (see syncIndex and forgetAnswer); only a rebuilt index rescans.
    let analytics=null, analyticsLoad=null, analyticsGeneration=0, analyticsDays=30, managerMetric="all", managerSort="again";
    const analyticsCurrent=()=>analytics&&analytics.days===analyticsDays&&analytics.day===dayNumber(Date.now(),manifest.timing)?analytics:null;
    function invalidateAnalytics(){analytics=null;analyticsLoad=null;analyticsGeneration++;}
    function recordAnalytics(events){for(const event of events){analytics?.add(event);analyticsLoad?.result.add(event);}}
    function loadAnalytics({quiet=false}={}){
      if(analyticsCurrent())return Promise.resolve(analytics);
      const day=dayNumber(Date.now(),manifest.timing);
      if(analyticsLoad?.days===analyticsDays&&analyticsLoad.day===day)return analyticsLoad.promise;
      const generation=++analyticsGeneration;
      const result=Object.assign(reviewAnalytics(Date.now(),analyticsDays,manifest.timing),{days:analyticsDays,day});
      if(!quiet)notice.textContent="Analyzing review history…";
      const promise=index.scanReviews(result.visit).then(()=>{
        if(!quiet&&notice.textContent==="Analyzing review history…")notice.textContent="";
        // A rebuilt index or an undo during the scan makes this result unreliable.
        if(generation!==analyticsGeneration)return loadAnalytics({quiet});
        analytics=result;analyticsLoad=null;return result;
      },error=>{if(generation===analyticsGeneration)analyticsLoad=null;throw error;});
      analyticsLoad={days:analyticsDays,day,result,promise};
      return promise;
    }
    const retentionOf=card=>{try{return effectiveSettings(card,manifest).desired_retention;}catch{return NaN;}};
    const auditCards=(available,report)=>report?reviewAudit(available,report,states,retentionOf):null;
    const attentionLabel=metric=>metric==="attention"?"Needs attention":`Needs attention: ${AUDIT_REASONS[metric.slice(10)]?.label||metric.slice(10)}`;
    function openAnalyzedCards(metric="all"){
      // Attention lists put the cards costing the most review time first.
      panel="";managing=true;managerMetric=metric;managerSort=metric==="time"||metric.startsWith("attention")?"duration":"again";
      managerFilters=blankFilters();managerDeck="";editedCardId=null;guardedDraw();
    }
    function showAnalytics(available){
      homepage.createEl("h2",{text:"Review analytics"});
      const period=homepage.createEl("select",{attr:{"aria-label":"Analytics period"}});
      for(const days of [30,90,365])period.createEl("option",{value:String(days),text:`Last ${days} study days`});
      period.value=String(analyticsDays);period.onchange=()=>{analyticsDays=Number(period.value);invalidateAnalytics();guardedDraw();};
      homepage.createEl("p",{text:"Includes imported Anki and local attempts. Recall measures scheduled review attempts (Hard, Good, or Easy count as recalled); learning attempts count toward time and failures. Manual scheduling entries are excluded.",cls:"srs-muted"});
      const total=[...analytics.cards.values()].reduce((a,m)=>{for(const k of Object.keys(a))a[k]+=m[k];return a;},{attempts:0,again:0,duration:0,recallAttempts:0,recalled:0});
      homepage.createEl("p",{text:`${total.attempts.toLocaleString()} attempts · ${Math.round(total.duration/60000)} minutes · ${total.recallAttempts?(100*total.recalled/total.recallAttempts).toFixed(1)+"% review recall":"No scheduled review attempts"}`});
      const chart=(title,rows)=>{
        const box=homepage.createDiv({cls:"srs-analytics-chart"});box.createEl("h3",{text:title});
        const max=Math.max(1,...rows.map(r=>r.value));
        for(const r of rows){const button=box.createEl("button",{cls:"srs-chart-row",attr:{"aria-label":`${r.label}: ${r.text}. View cards`}});
          button.createEl("span",{text:r.label});const track=button.createEl("span",{cls:"srs-chart-track"});track.createEl("span",{cls:"srs-chart-bar"}).style.width=`${100*r.value/max}%`;
          button.createEl("span",{text:r.text});button.onclick=()=>openAnalyzedCards(r.metric);
        }
      };
      // Weekly bins keep charts readable on phones; bar labels include sample sizes.
      const weeks=new Map();for(const [day,m] of analytics.daily){const key=Math.floor((analytics.day-day)/7);const v=weeks.get(key)||{recalled:0,recallAttempts:0};v.recalled+=m.recalled;v.recallAttempts+=m.recallAttempts;weeks.set(key,v);}
      chart("Review recall by week",[...weeks].sort((a,b)=>b[0]-a[0]).map(([w,m])=>({label:w===0?"Past 7 days":`${w*7+1}–${Math.min((w+1)*7,analyticsDays)} days ago`,value:m.recallAttempts?100*m.recalled/m.recallAttempts:0,text:m.recallAttempts?`${(100*m.recalled/m.recallAttempts).toFixed(0)}% (${m.recallAttempts})`:"No review attempts",metric:`week:${w}`})));
      const groups=new Map();for(const card of available){const m=analytics.cards.get(card.id);if(!m)continue;const source=card.source_id||card.group||card.anki_notetype||"Other";groups.set(source,(groups.get(source)||0)+m.duration);}
      chart("Review time by source (top 10)",[...groups].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([source,time])=>({label:source,value:time,text:`${(time/60000).toFixed(1)} min`,metric:`source:${source}`})));
      chart("Again answers per card",[["0",0,0],["1–2",1,2],["3–4",3,4],["5+",5,Infinity]].map(([label,min,max])=>({label,value:[...analytics.cards.values()].filter(m=>m.again>=min&&m.again<=max).length,text:`${[...analytics.cards.values()].filter(m=>m.again>=min&&m.again<=max).length} cards`,metric:`fail:${min}:${max}`})));
      homepage.createEl("button",{text:"Browse analyzed cards"}).onclick=()=>openAnalyzedCards("reviewed");
      const audit=auditCards(available,analytics);
      chart("Cards that need attention",Object.entries(AUDIT_REASONS).map(([key,reason])=>{const n=[...audit.values()].filter(r=>r.includes(key)).length;
        return {label:reason.label,value:n,text:`${n.toLocaleString()} cards`,metric:`attention:${key}`};}));
      const help=homepage.createEl("details");help.createEl("summary",{text:"What these mean"});
      for(const reason of Object.values(AUDIT_REASONS))help.createEl("p",{text:`${reason.label}: ${reason.description}. ${reason.advice}`});
      const unchecked=available.filter(c=>!c.retired&&!c.frontText).length;
      if(unchecked)homepage.createEl("p",{text:`Duplicate questions are found only among cards with checked content (${unchecked.toLocaleString()} unchecked). Use Search card content in Cards to check them.`,cls:"srs-muted"});
      homepage.createEl("button",{text:`Browse ${audit.size.toLocaleString()} cards that need attention`}).onclick=()=>openAnalyzedCards("attention");
    }
    async function showCardManager(available) {
      homepage.createEl("h3",{text:"Cards"});
      // Sessions take only due cards unless these toggles add others.
      const sessionBar=homepage.createDiv({cls:"srs-on-demand"});
      const reviewMatches=sessionBar.createEl("button",{text:"Review these cards"});
      const toggles=sessionBar.createSpan({cls:"srs-review-include"});
      toggles.createSpan({text:"Also review:",cls:"srs-muted"});
      const includeToggle=(key,text)=>{
        const label=toggles.createEl("label");const box=label.createEl("input",{type:"checkbox"});label.createSpan({text});
        box.checked=reviewInclude[key];box.onchange=()=>{reviewInclude[key]=box.checked;renderList();};
      };
      includeToggle("new","New cards");includeToggle("notDue","Not yet due");includeToggle("suspended","Suspended");
      const sessionInfo=sessionBar.createEl("span",{cls:"srs-muted"});
      let sessionCards=[],sessionSuspended=[],confirmLarge=false;
      // Filters are laid out as labelled fields: text fields search one value each,
      // and fields with known values (decks, templates, tags…) are pickers.
      const filters=homepage.createDiv({cls:"srs-browser-filters"});
      const field=(parent,text)=>{const label=parent.createEl("label",{cls:"srs-filter-field"});label.createSpan({text,cls:"srs-filter-label"});return label;};
      const select=(parent,text,options,value,aria=text)=>{const el=field(parent,text).createEl("select",{attr:{"aria-label":aria}});for(const [v,t] of options)el.createEl("option",{value:v,text:t});el.value=value;return el;};
      const textFields=filters.createDiv({cls:"srs-filter-row"});
      const textInputs={};
      for(const [key,text,placeholder,aria] of [["text","Any field","Search everything","Search cards"],["front","Question","Question text"],["back","Answer","Answer text"],["path","Source note","Path or folder"],["id","Card or note ID","ID"]]){
        const input=textInputs[key]=field(textFields,text).createEl("input",{type:"search",value:managerFilters[key],attr:{placeholder,"aria-label":aria||text}});
        input.oninput=()=>{managerFilters[key]=input.value;renderList();};
      }
      // Notes that produce cards: a resolved source file, or a candidate path that is a file.
      const notePaths=new Set(),candidatePaths=new Set();
      for(const c of available){if(c.source?.path)notePaths.add(c.source.path);else for(const p of c.source?.candidates||[])candidatePaths.add(p);}
      for(const p of candidatePaths)if(api.vault.getAbstractFileByPath(p)?.stat)notePaths.add(p);
      const noteListId=`srs-note-paths-${Math.random().toString(36).slice(2)}`;
      textInputs.path.setAttribute("list",noteListId);
      const noteList=textFields.createEl("datalist",{attr:{id:noteListId}});
      for(const path of [...notePaths].sort())noteList.createEl("option",{value:path});
      const pickers=filters.createDiv({cls:"srs-filter-row"});
      const deck=select(pickers,"Deck",[["","All decks"],...Object.entries(studyConfig?.decks||manifest.scheduling?.decks||{}).sort(([,a],[,b])=>a.name.localeCompare(b.name)).map(([id,d])=>[id,d.name])],managerDeck,"Card deck");
      const group=select(pickers,"Template group",[["","All groups"],...[...new Set(available.map(c=>c.group).filter(Boolean))].sort().map(g=>[g,g])],managerFilters.group);
      const template=field(pickers,"Template").createEl("select",{attr:{"aria-label":"Template"}});
      // Template keys repeat across groups, so the list follows the chosen group.
      const fillTemplates=()=>{
        template.empty();template.createEl("option",{value:"",text:"All templates"});
        const keys=[...new Set(available.filter(c=>!managerFilters.group||c.group===managerFilters.group).map(c=>c.template_key).filter(Boolean))].sort();
        for(const key of keys)template.createEl("option",{value:key,text:key});
        if(!keys.includes(managerFilters.template))managerFilters.template="";
        template.value=managerFilters.template;
      };fillTemplates();
      const status=select(pickers,"Status",[["all","All cards"],["active","Active"],["suspended","Suspended"],["errors","Content errors"]],managerFilters.status,"Card status");
      const dueField=field(pickers,"Due");
      const due=dueField.createEl("select",{attr:{"aria-label":"Due date"}});
      for(const [value,text] of [["all","Any due date"],["overdue","Overdue"],["today","Due today or earlier"],["tomorrow","Due tomorrow"],["week","Due within 7 days"],["month","Due within 30 days"],["new","New (not yet scheduled)"],["range","Due between dates…"]])due.createEl("option",{value,text});
      due.value=managerFilters.due;
      const dueRange=dueField.createSpan({cls:"srs-due-range"});
      const dueFrom=dueRange.createEl("input",{type:"date",value:managerFilters.dueFrom,attr:{"aria-label":"Due on or after"}});
      dueRange.createSpan({text:"–"});
      const dueTo=dueRange.createEl("input",{type:"date",value:managerFilters.dueTo,attr:{"aria-label":"Due on or before"}});
      dueRange.hidden=managerFilters.due!=="range";
      const metrics=[["all","All cards"],["reviewed","Reviewed in period"],["difficult","3+ Again answers"],["time","Has recorded review time"],["attention","Needs attention"],
        ...Object.keys(AUDIT_REASONS).map(key=>[`attention:${key}`,attentionLabel(`attention:${key}`)])];
      if(!metrics.some(([value])=>value===managerMetric))metrics.push([managerMetric,"Chart selection"]);
      const metric=select(pickers,"Review history",metrics,managerMetric,"Review filter");
      const sort=select(pickers,"Sort by",[["again","Most Again answers"],["due","Due date (soonest first)"],["duration","Most time spent"],["attempts","Most attempts"],["lapses","Most lifetime lapses"],["name","Card name"]],managerSort,"Sort cards");
      // Tags: source-note tags (frontmatter until content is checked, which adds block and
      // row tags) plus card-specific tags. Picked tags show as chips; clicking one excludes it.
      const frontmatterTags=new Map();
      const sourceTags=card=>{
        if(card.source_tags)return card.source_tags;
        const path=card.source?.path;if(!path?.endsWith(".md"))return [];
        if(!frontmatterTags.has(path)){
          const file=api.vault.getAbstractFileByPath(path),tags=file&&api.metadataCache.getFileCache(file)?.frontmatter?.tags;
          frontmatterTags.set(path,(Array.isArray(tags)?tags:String(tags||"").split(/[\s,]+/)).map(String).filter(Boolean));
        }
        return frontmatterTags.get(path);
      };
      const cardTags=card=>[...new Set([...sourceTags(card),...(card.card_settings?.tags||[])].map(tag=>tag.replace(/^#/,"")))];
      const tagCounts=new Map();
      for(const card of available)if(!card.retired)for(const tag of cardTags(card))tagCounts.set(tag,(tagCounts.get(tag)||0)+1);
      const tagRow=filters.createDiv({cls:"srs-filter-row srs-tag-filter"});
      const tagField=field(tagRow,"Tags");
      const tagListId=`srs-tags-${Math.random().toString(36).slice(2)}`;
      const tagInput=tagField.createEl("input",{type:"search",attr:{"aria-label":"Add tag filter",placeholder:tagCounts.size?`Pick from ${tagCounts.size.toLocaleString()} tags`:"No tags found",list:tagListId}});
      const tagList=tagField.createEl("datalist",{attr:{id:tagListId}});
      for(const [tag,n] of [...tagCounts].sort(([a],[b])=>a.localeCompare(b)))tagList.createEl("option",{value:tag,attr:{label:`${n.toLocaleString()} card${n===1?"":"s"}`}});
      const tagMode=select(tagRow,"Match",[["all","All picked tags"],["any","Any picked tag"]],managerFilters.tagMode,"Tag match");
      const chips=tagRow.createDiv({cls:"srs-tag-chips"});
      const renderChips=()=>{
        chips.empty();
        for(const pick of managerFilters.tags){
          const chip=chips.createSpan({cls:`srs-tag-chip${pick.exclude?" srs-tag-excluded":""}`});
          const toggle=chip.createEl("button",{text:`${pick.exclude?"not ":""}#${pick.tag}`,attr:{title:pick.exclude?"Click to require this tag":"Click to exclude this tag","aria-pressed":String(pick.exclude)}});
          toggle.onclick=()=>{pick.exclude=!pick.exclude;renderChips();renderList();};
          chip.createEl("button",{text:"×",attr:{"aria-label":`Remove tag ${pick.tag}`}}).onclick=()=>{managerFilters.tags=managerFilters.tags.filter(p=>p!==pick);renderChips();renderList();};
        }
        tagMode.disabled=managerFilters.tags.filter(p=>!p.exclude).length<2;
      };
      const addTag=()=>{
        const tag=tagInput.value.trim().replace(/^#/,"");if(!tag)return;
        if(!managerFilters.tags.some(p=>p.tag===tag))managerFilters.tags.push({tag,exclude:false});
        tagInput.value="";renderChips();renderList();
      };
      // Picking from the list fills the input in one step; typed tags are added with Enter.
      tagInput.oninput=e=>{if(e.inputType!=="insertText"&&tagCounts.has(tagInput.value.trim().replace(/^#/,"")))addTag();};
      tagInput.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();addTag();}};
      renderChips();
      const clear=tagRow.createEl("button",{text:"Clear filters",cls:"srs-clear-filters"});
      // Statistics load in the background so the editor opens at once (e.g. from Card settings).
      let report=analyticsCurrent(),audit=auditCards(available,report),reportError=null,editorStats=null;
      const statsStatus=tagRow.createEl("span",{cls:"srs-muted srs-stats-status"});
      const showStatsStatus=()=>{statsStatus.textContent=reportError?`Review statistics unavailable: ${reportError.message}`:
        report?`Review statistics: last ${analyticsDays} study days`:`Loading review statistics for the last ${analyticsDays} study days…`;};
      showStatsStatus();
      const summary=homepage.createDiv({cls:"srs-card-summary",attr:{role:"status","aria-live":"polite"}});
      const browser=homepage.createDiv({cls:"srs-card-browser"});
      const list=browser.createDiv({cls:"srs-card-list"}), editor=browser.createDiv({cls:"srs-card-editor"});
      const emptyEditor=()=>{editor.empty();editor.createEl("p",{text:"Select a card to preview its question and answer, suspend it, or edit its tags.",cls:"srs-empty"});};
      emptyEditor();
      const entries=available.map(card=>{
        const tags=cardTags(card),paths=[card.source?.path,...(card.source?.candidates||[])].filter(Boolean).join(" ");
        const fields={front:card.frontText,back:card.backText,path:paths,id:[card.id,card.note_uid].join(" "),tags,
          text:[card.id,card.note_uid,card.group,card.anki_notetype,card.template_key,paths,manifest.scheduling?.decks[card.deck_id]?.name,card.frontText,card.backText,card.content_error,...tags].join(" ")};
        return {card,fields};
      });
      const searchContent=homepage.createEl("button",{text:"Search card content"});
      searchContent.onclick=()=>checkContent(managerDeck,true);
      const unchecked=available.filter(c=>inScope(c,managerDeck)&&!contentCache.has(c.id)).length;
      if(unchecked)homepage.createEl("p",{text:`${unchecked} unchecked cards; content search and error results are incomplete until you check content.`,cls:"srs-muted"});
      const rowButtons=new Map();
      // Study day the card is next due, or null for new cards. Day-based reviews keep
      // Anki's day number; learning and FSRS-scheduled cards carry a timestamp.
      const dueDay=card=>{
        const state=states.get(card.id)?.state,q=state?.queue??card.queue;
        if(q===0)return null;
        const day=state?.anki_due??card.anki_due;
        if(day!==undefined&&q!==1&&q!==4)return day;
        const time=state?.due??card.due_ms;
        return Number.isFinite(time)?dayNumber(time,manifest.timing):null;
      };
      const dateDay=date=>date?Math.round((Date.parse(date)-Date.parse(manifest.timing.day_zero))/86400000):null;
      const dayDate=day=>new Date(Date.parse(manifest.timing.day_zero)+day*86400000).toISOString().slice(0,10);
      const label=card=>(card.frontText||card.note_uid||card.id).replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim().slice(0,140);
      // Cards an on-demand session can never answer, and why.
      const unavailable=card=>card.retired?"retired":card.content_error?"with content errors":skipped.has(card.id)?"buried":null;
      const reviewable=card=>!unavailable(card);
      // Due cards always join; new, not-yet-due and suspended cards join only when toggled on.
      // A suspended card counts as due when its due day has come, as in the row colours.
      function updateReview(shown){
        confirmLarge=false;sessionCards=[];sessionSuspended=[];
        const now=Date.now(),today=dayNumber(now,manifest.timing),skip=new Map(),add=(reason)=>skip.set(reason,(skip.get(reason)||0)+1);
        for(const card of shown){
          const reason=unavailable(card);
          if(reason){add(reason);continue;}
          const suspended=cardSuspended(card,states.get(card.id)),day=dueDay(card);
          if(suspended&&!reviewInclude.suspended){add("suspended");continue;}
          if(day===null){if(!reviewInclude.new){add("new");continue;}}
          else if(!(suspended?day<=today:queueKind(card,states.get(card.id),manifest,now))&&!reviewInclude.notDue){add("not yet due");continue;}
          sessionCards.push(card.id);if(suspended)sessionSuspended.push(card.id);
        }
        const waiting=!report&&managerMetric!=="all";
        reviewMatches.disabled=waiting||!sessionCards.length;
        reviewMatches.textContent=`Review these ${sessionCards.length.toLocaleString()} cards`;
        sessionInfo.textContent=waiting?"Waiting for review statistics…":
          [...skip].map(([reason,n])=>`${n.toLocaleString()} ${reason} skipped`).join(" · ");
      }
      reviewMatches.onclick=()=>{
        if(!sessionCards.length||!leaveEditor())return;
        if(sessionCards.length>ON_DEMAND_CONFIRM&&!confirmLarge){
          confirmLarge=true;reviewMatches.textContent=`Confirm: review ${sessionCards.length.toLocaleString()} cards`;
          sessionInfo.textContent="Answers reschedule these cards. Cards answered early gain less memory stability than on-time reviews.";return;
        }
        const deckName=studyConfig?.decks[managerDeck]?.name||manifest.scheduling?.decks[managerDeck]?.name;
        startOnDemand([...sessionCards],[deckName,managerFilters.path.trim()&&managerFilters.path.trim().split("/").at(-1),...managerFilters.tags.map(p=>`${p.exclude?"not ":""}#${p.tag}`),managerFilters.text.trim()&&`“${managerFilters.text.trim()}”`].filter(Boolean).join(" · ")||"Card browser results",sessionSuspended);
      };
      async function edit(card) {
        const token=operation;editedCardId=card.id;card=await rendered(card);if(disposed||token!==operation||editedCardId!==card.id)return;
        if(!leaveEditor())return;
        for(const [id,button] of rowButtons)button.setAttribute("aria-pressed",String(id===card.id));
        editedCardId=card.id;managerDirty=false;editor.empty();
        editor.createEl("h4",{text:label(card)});
        editor.createEl("p",{text:manifest.scheduling?.decks[card.deck_id]?.name||card.group||"",cls:"srs-muted"});
        if(!card.content_error) {
          const preview=editor.createDiv({cls:"srs-card-preview"});
          preview.createEl("h5",{text:"Question"});displayCardContent(preview,card.frontText);
          preview.createEl("h5",{text:"Answer"});displayCardContent(preview,card.backText);
        }
        const metadata=editor.createEl("details",{cls:"srs-card-metadata"});
        metadata.createEl("summary",{text:"Card details"});
        metadata.createEl("p",{text:`${card.anki_notetype||"Card"} · ${card.template_key||`ordinal ${card.anki_ordinal}`}`});
        metadata.createEl("p",{text:`Card ID: ${card.id}`});
        if(card.source?.path)editor.createEl("a",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
        const cardActions=editor.createDiv();
        // Choosing one card is explicit, so it can be reviewed even if suspended or not due.
        if(reviewable(card))cardActions.createEl("button",{text:"Review now"}).onclick=()=>{if(leaveEditor())startOnDemand([card.id],label(card),[card.id]);};
        if(card.source?.path)cardActions.createEl("button",{text:"Browse cards from this note"}).onclick=()=>{managerFilters.path=textInputs.path.value=card.source.path;renderList();};
        if(card.content_error)editor.createEl("p",{text:card.content_error,cls:"srs-errors"});
        const statsLine=editor.createEl("p"),attention=editor.createDiv({cls:"srs-attention"});
        editorStats=()=>{const stats=report?.cards.get(card.id),state=states.get(card.id)?.state,lapses=`${state?.lapses||0} lifetime lapses`;
          const memory=Number.isFinite(state?.stability)?` · stability ${state.stability.toFixed(1)} days · difficulty ${state.difficulty.toFixed(1)}`:"";
          statsLine.textContent=(report?`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${stats?.hard||0} Hard · ${((stats?.duration||0)/60000).toFixed(1)} min in period · ${lapses}`:lapses)+memory;
          attention.empty();const reasons=audit?.get(card.id);if(!reasons)return;
          attention.createEl("h5",{text:"Needs attention"});
          for(const key of reasons){const p=attention.createEl("p");p.createEl("strong",{text:`${AUDIT_REASONS[key].label}: `});p.createSpan({text:`${AUDIT_REASONS[key].description}. ${AUDIT_REASONS[key].advice}`});}};
        editorStats();
        const history=editor.createEl("details");history.createEl("summary",{text:"Review history"});
        let historyLoaded=false;history.ontoggle=async()=>{if(!history.open||historyLoaded)return;historyLoaded=true;
          try{const events=await index.reviewsFor(card.id);history.createEl("p",{text:`${events.length} attempts (latest 100 shown)`});
          for(const event of events.slice(0,100))history.createEl("p",{text:`${new Date(event.review_time_ms).toLocaleString()} · ${["Again","Hard","Good","Easy"][event.rating-1]} · ${((event.duration_ms||0)/1000).toFixed(1)}s · ${event.kind==="historical_review"?"Anki":"Local"}`});
          }catch(e){history.createEl("p",{text:e.message});historyLoaded=false;}};
        const suspension=editor.createEl("label",{text:"Suspended "});
        const suspended=suspension.createEl("input",{type:"checkbox"});
        const originalSuspended=cardSuspended(card,states.get(card.id));suspended.checked=originalSuspended;
        const tagLabel=editor.createEl("label",{text:"Card tags (comma-separated)"});
        const tags=tagLabel.createEl("input",{type:"text",value:(card.card_settings?.tags||[]).join(", ")});
        let profileSelect;
        if(studyConfig){
          const profileLabel=editor.createEl("label",{text:"Scheduling profile"});
          profileSelect=profileLabel.createEl("select",{attr:{"aria-label":"Card scheduling profile"}});
          profileSelect.createEl("option",{value:"",text:`Automatic (${studyConfig.profiles[studyProfileId({...card,card_settings:{...card.card_settings,profile:null}},studyConfig,manifest)].name})`});
          for(const [id,p] of Object.entries(studyConfig.profiles))profileSelect.createEl("option",{value:id,text:p.name||id});
          profileSelect.value=card.card_settings?.profile||"";
        }
        const changed=editor.createDiv({cls:"srs-muted",attr:{role:"status"}});
        suspended.onchange=tags.oninput=()=>{managerDirty=true;changed.textContent="Unsaved changes";};
        if(profileSelect)profileSelect.onchange=()=>{managerDirty=true;changed.textContent="Unsaved changes";};
        const buttons=editor.createDiv();
        buttons.createEl("button",{text:"Save card settings",cls:"mod-cta"}).onclick=()=>{
          const changes={}, nextTags=[...new Set(tags.value.split(",").map(t=>t.trim()).filter(Boolean))];
          if(profileSelect && profileSelect.value!==(card.card_settings?.profile||""))changes.profile=profileSelect.value||null;
          if(suspended.checked!==originalSuspended)changes.suspended=suspended.checked;
          if(canonical(nextTags)!==canonical(card.card_settings?.tags||[]))changes.tags=nextTags;
          return saveCardSettings(card,changes);
        };
        buttons.createEl("button",{text:"Use imported defaults"}).onclick=()=>saveCardSettings(card,{suspended:null,tags:null,...(studyConfig?{profile:null}:{})});
        buttons.createEl("button",{text:"Close settings"}).onclick=()=>{emptyEditor();editedCardId=null;managerDirty=false;for(const button of rowButtons.values())button.setAttribute("aria-pressed","false");};
      }
      function renderList() {
        list.empty();rowButtons.clear();
                const deckName=manifest.scheduling?.decks[managerDeck]?.name;
        const today=dayNumber(Date.now(),manifest.timing),from=dateDay(managerFilters.dueFrom),to=dateDay(managerFilters.dueTo),managerDue=managerFilters.due;
        const selectedDue=card=>{
          if(managerDue==="all")return true;
          const day=dueDay(card);
          if(managerDue==="new")return day===null;
          if(day===null)return false;
          if(managerDue==="overdue")return day<today;if(managerDue==="today")return day<=today;if(managerDue==="tomorrow")return day===today+1;
          if(managerDue==="week")return day<=today+7;if(managerDue==="month")return day<=today+30;
          return (from===null||day>=from)&&(to===null||day<=to);
        };
        const selectedMetric=card=>{
          if(managerMetric==="all")return true;
          // Lapse, stability and duplicate signals apply to cards not reviewed in the period.
          if(managerMetric==="attention")return audit?.has(card.id)||false;
          if(managerMetric.startsWith("attention:"))return audit?.get(card.id)?.includes(managerMetric.slice(10))||false;
          const m=report?.cards.get(card.id);if(!m)return false;
          if(managerMetric==="reviewed")return true;if(managerMetric==="difficult")return m.again>=3;if(managerMetric==="time")return m.duration>0;
          if(managerMetric.startsWith("source:"))return (card.source_id||card.group||card.anki_notetype||"Other")===managerMetric.slice(7);
          if(managerMetric.startsWith("fail:")){const [,min,max]=managerMetric.split(":");return m.again>=Number(min)&&m.again<=Number(max);}
          if(managerMetric.startsWith("week:"))return report.weekCards.get(Number(managerMetric.slice(5)))?.has(card.id)||false;
          return false;
        };
        const {group:managerGroup,template:managerTemplate,status:managerStatus}=managerFilters;
        const matches=entries.filter(({card,fields})=>selectedMetric(card)&&selectedDue(card)&&!card.retired && (!managerGroup||card.group===managerGroup) && (!managerTemplate||card.template_key===managerTemplate) && browserFilterMatches(fields,managerFilters) &&
          (managerStatus==="all" || (managerStatus==="errors" ? Boolean(card.content_error) : cardSuspended(card,states.get(card.id))===(managerStatus==="suspended"))) &&
          (studyConfig ? !managerDeck || deckMatches(card,managerDeck) : !deckName || manifest.scheduling.decks[card.deck_id]?.name===deckName || manifest.scheduling.decks[card.deck_id]?.name.startsWith(deckName+"::")));
        const dueOrder=card=>dueDay(card)??Infinity;
        matches.sort((a,b)=>managerSort==="name"?label(a.card).localeCompare(label(b.card)):
          managerSort==="due"?dueOrder(a.card)-dueOrder(b.card)||a.card.id.localeCompare(b.card.id):
          ((managerSort==="lapses"?states.get(b.card.id)?.state?.lapses:report?.cards.get(b.card.id)?.[managerSort])||0)-((managerSort==="lapses"?states.get(a.card.id)?.state?.lapses:report?.cards.get(a.card.id)?.[managerSort])||0)||a.card.id.localeCompare(b.card.id));
        summary.textContent=!report&&managerMetric!=="all"?"Loading review statistics…":`${matches.length.toLocaleString()} matching cards`;
        updateReview(matches.map(m=>m.card));
        if(!matches.length&&(report||managerMetric==="all"))list.createEl("p",{text:"No cards match these filters. Try a different search or deck.",cls:"srs-empty"});
        let offset=0, more;
        const page=()=>{
          if(more)more.remove();
          const now=Date.now();
          for(const {card} of matches.slice(offset,offset+50)) {
            const fsrs=states.get(card.id)?.state?.state??(card.queue===0?State.New:card.card_type===3?State.Relearning:card.card_type===2?State.Review:State.Learning);
            // Review cards that are not due yet get a muted tint instead of green.
            // Suspension is drawn separately, so a suspended card keeps its status colour.
            const suspended=cardSuspended(card,states.get(card.id)),day=dueDay(card);
            const due=suspended?day!==null&&day<=dayNumber(now,manifest.timing):queueKind(card,states.get(card.id),manifest,now);
            const kind=fsrs===State.New?"new":fsrs!==State.Review?"learning":due?"review":"waiting";
            const row=list.createDiv({cls:`srs-card-row srs-row-${kind}${suspended?" srs-row-suspended":""}`});
            const button=row.createEl("button",{text:label(card),attr:{"aria-label":`Edit ${label(card)}`,"aria-pressed":String(editedCardId===card.id)}});
            rowButtons.set(card.id,button);button.onclick=()=>edit(card);
            const stats=report?.cards.get(card.id);
            if(report)row.createEl("small",{text:`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${((stats?.duration||0)/60000).toFixed(1)} min`});
            const reasons=audit?.get(card.id);
            if(reasons)row.createEl("small",{text:reasons.map(key=>AUDIT_REASONS[key].label).join(" · "),cls:"srs-attention-badge"});
            if(card.content_error)row.createEl("small",{text:"Content error",cls:"srs-error-badge"});
            row.createEl("span",{text:`${suspended?"Suspended":"Active"} · ${day===null?"New":`Due ${dayDate(day)}`} · ${card.group?card.group+"/":""}${card.template_key||card.anki_ordinal} · ${manifest.scheduling?.decks[card.deck_id]?.name||""}${card.card_settings?.tags?.length?" · "+card.card_settings.tags.join(", "):""}`});
          }
          offset+=50;
          if(offset<matches.length){more=list.createEl("button",{text:"Show more cards"});more.onclick=page;}
        };page();
      }
      metric.onchange=()=>{managerMetric=metric.value;renderList();};sort.onchange=()=>{managerSort=sort.value;renderList();};
      status.onchange=()=>{managerFilters.status=status.value;renderList();};
      deck.onchange=()=>{managerDeck=deck.value;renderList();};
      group.onchange=()=>{managerFilters.group=group.value;fillTemplates();renderList();};
      template.onchange=()=>{managerFilters.template=template.value;renderList();};
      tagMode.onchange=()=>{managerFilters.tagMode=tagMode.value;renderList();};
      due.onchange=()=>{managerFilters.due=due.value;dueRange.hidden=managerFilters.due!=="range";renderList();};
      dueFrom.onchange=()=>{managerFilters.dueFrom=dueFrom.value;renderList();};
      dueTo.onchange=()=>{managerFilters.dueTo=dueTo.value;renderList();};
      // Clearing keeps the deck and sort; the review-history filter returns to all cards.
      clear.onclick=()=>{managerFilters=blankFilters();managerMetric="all";editedCardId=null;guardedDraw();};
      renderList();
      const selected=available.find(card=>card.id===editedCardId);if(selected)edit(selected);
      if(!report)loadAnalytics({quiet:true}).then(loaded=>{
        if(!list.isConnected)return;
        report=loaded;audit=auditCards(available,report);showStatsStatus();renderList();editorStats?.();
      },error=>{if(list.isConnected){reportError=error;showStatsStatus();}});
    }
    let sourceSearchQuery="";const expandedSources=new Set();
    function showConfiguration(section){
      if(section==="deck"){showDeckEditor();return;}
      homepage.createEl("h2",{text:section==="profiles"?"Scheduling profiles":"Sources"});
      if(!studyConfig){homepage.createEl("p",{text:"Create the study configuration once from migration/: uv run python migrate.py init-study"});return;}
      homepage.createEl("button",{text:panel==="profiles"?"Open scheduling profiles":"Open source rules"}).onclick=()=>api.workspace.openLinkText(`${root}/${studyParts?(panel==="profiles"?"data/profiles.json":"config/sources.json"):"study.json"}`,"","tab");
      if(section==="sources"){
        const filters=homepage.createDiv({cls:"srs-card-filters"});
        const search=filters.createEl("input",{type:"search",value:sourceSearchQuery,placeholder:"Search source files or rules…",attr:{"aria-label":"Search source files or rules"}});
        homepage.createEl("p",{text:"Find a file to sync its cards, or expand a source rule. Sync preserves schedules and review history.",cls:"srs-muted"});
        const results=homepage.createDiv({attr:{role:"status"}}),rulesList=homepage.createDiv({cls:"srs-source-rules"});
        let choices;
        const getChoices=()=>{
          if(!choices){
            const files=api.vault.getFiles().map(f=>({path:f.path,file:true,mtime:f.stat.mtime,size:f.stat.size}));
            const byPath=new Map(files.map(f=>[f.path,f]));
            choices=maintenanceFileChoices(studyConfig.source_rules,{
              files:()=>files,stat:path=>byPath.get(path)||(api.vault.getAbstractFileByPath(path)?{path,file:false}:null)
            });
          }return choices;
        };
        function fileRows(container,files){
          let offset=0,more;
          const page=()=>{
            more?.remove();
            for(const file of files.slice(offset,offset+30)){
              const row=container.createDiv({cls:"srs-source-file"});
              const link=row.createEl("a",{text:file.path,href:`obsidian://open?vault=${encodeURIComponent(api.vault.getName())}&file=${encodeURIComponent(file.path)}`,attr:{target:"_blank",rel:"noopener"}});
              link.onclick=event=>{event.preventDefault();api.workspace.openLinkText(file.path,"","tab");};
              row.createEl("button",{text:"Sync",attr:{"aria-label":`Sync ${file.path}`}}).onclick=()=>runMaintenance(false,file.path);
            }
            offset+=30;
            if(offset<files.length){more=container.createEl("button",{text:`Show more (${files.length-offset} remaining)`});more.onclick=page;}
          };page();
        }
        function renderSources(){
          results.empty();rulesList.empty();
          const terms=sourceSearchQuery.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
          const matches=text=>terms.every(term=>text.toLocaleLowerCase().includes(term));
          const files=terms.length?getChoices().filter(file=>matches(file.path+' '+file.rules.join(' '))):[];
          if(terms.length)results.createEl("p",{text:`${files.length} matching files`});
          for(const [id,rule]of Object.entries(studyConfig.source_rules)){
            if(terms.length&&!matches(id+' '+rule.sources.join(' '))&&!files.some(file=>file.rules.includes(id)))continue;
            const row=rulesList.createEl("details",{cls:"srs-source-rule"});
            const summary=row.createEl("summary");summary.createEl("span",{text:id});
            const sync=summary.createEl("button",{text:"Sync",attr:{"aria-label":`Sync files in ${id}`,title:"Sync the files shown inside this source"}});
            const selectedFiles=()=>getChoices().filter(file=>file.rules.includes(id)&&(!terms.length||matches(file.path+' '+id)||matches(id+' '+rule.sources.join(' '))));
            sync.onclick=event=>{event.preventDefault();event.stopPropagation();const paths=selectedFiles().map(file=>file.path);if(paths.length)runMaintenance(false,paths);else notice.textContent='No matching source files to sync.';};
            const body=row.createDiv();let filled=false;
            const fill=()=>{
              if(filled)return;filled=true;
              body.createEl("p",{text:rule.sources.join(", ")});body.createEl("p",{text:`Templates: ${rule.templates.join(", ")}`});
              body.createEl("p",{text:`New cards use: ${studyConfig.profiles[rule.profile].name||rule.profile}`});
              const selected=selectedFiles();
              body.createEl("p",{text:`${selected.length} source files`,cls:"srs-muted"});fileRows(body,selected);
            };
            row.open=expandedSources.has(id);if(row.open)fill();
            row.ontoggle=()=>{if(row.open){expandedSources.add(id);fill();}else expandedSources.delete(id);};
          }
        }
        search.oninput=()=>{sourceSearchQuery=search.value;renderSources();};renderSources();return;
      }
      homepage.createEl("p",{text:"Changes apply to future answers. Current memory states and due dates are preserved. Imported deck limits and daily counters remain in force."});
      const profileForms=[];
      for(const [id,profile] of Object.entries(studyConfig.profiles)){
        const row=homepage.createEl("details",{cls:"srs-profile"});row.createEl("summary",{text:profile.name||id});
        row.createEl("p",{text:`Train on desktop from tools/: uv run python srs.py train --profile ${id} --apply`});
        const fields={};profileForms.push(row);
        for(const [key,label,value,type] of [["name","Name",profile.name,"text"],["desired_retention","Desired retention (0–1)",profile.settings.desired_retention,"number"],
          ["new_cards_per_day","New cards per day",profile.settings.new_cards_per_day,"number"],["reviews_per_day","Reviews per day",profile.reviews_per_day,"number"],
          ["learning_steps","Learning steps in minutes",profile.settings.learning_steps.join(", "),"text"],["relearning_steps","Relearning steps in minutes",profile.settings.relearning_steps.join(", "),"text"]]){
          const labelEl=row.createEl("label",{text:label});fields[key]=labelEl.createEl("input",{type,value:String(value),attr:{"aria-label":`${profile.name||id}: ${label}`}});
          fields[key].oninput=()=>{managerDirty=true;for(const other of profileForms)if(other!==row){other.querySelectorAll("input").forEach(e=>e.disabled=true);other.querySelectorAll("button").forEach(e=>e.disabled=true);}notice.textContent="Unsaved profile changes. Save or discard before navigating.";};
        }
        const weights=row.createEl("details");weights.createEl("summary",{text:`${profile.settings.weights.length} FSRS parameters`});weights.createEl("pre",{text:JSON.stringify(profile.settings.weights)});
        row.createEl("button",{text:"Save profile",cls:"mod-cta"}).onclick=async()=>{
          if(busy)return;busy=true;
          try{
            const replacement=JSON.parse(JSON.stringify(studyConfig)),next=replacement.profiles[id];
            next.name=fields.name.value.trim()||id;next.reviews_per_day=Number(fields.reviews_per_day.value);
            for(const key of ["desired_retention","new_cards_per_day"])next.settings[key]=Number(fields[key].value);
            for(const key of ["learning_steps","relearning_steps"])next.settings[key]=fields[key].value.trim()?fields[key].value.split(",").map(x=>Number(x.trim())):[];
            validateStudy(replacement);
            await commitStudy(replacement);
            managerDirty=false;await draw();notice.textContent="Profile saved. Existing due dates are preserved.";
          }catch(e){message(e);}finally{busy=false;}
        };
        row.createEl("button",{text:"Discard profile changes"}).onclick=()=>{managerDirty=false;guardedDraw();};
      }
    }
    async function commitStudy(replacement){
      validateStudy(replacement);
      await withStoreLock(identity,async()=>{
        const latest=await runtimeConfiguration();
        if(canonical(latest.study)!==studyKey)throw Error("Study configuration changed; discard changes, Refresh and retry");
        let path=`${root}/study.json`,before=studyConfig,after=replacement;
        if(studyParts){
          const changed=[];
          if(canonical(replacement.profiles)!==canonical(studyConfig.profiles)||replacement.default_profile!==studyConfig.default_profile)
            changed.push({path:`${dataRoot}/profiles.json`,before:studyParts.profiles,after:{format_version:1,profiles:replacement.profiles,default_profile:replacement.default_profile}});
          if(canonical(replacement.decks)!==canonical(studyConfig.decks))
            changed.push({path:`${root}/config/decks.json`,before:studyParts.decks,after:{format_version:1,decks:replacement.decks}});
          if(canonical(replacement.source_rules)!==canonical(studyConfig.source_rules)||canonical(replacement.profile_rules)!==canonical(studyConfig.profile_rules))throw Error("Edit source and assignment rules in config/");
          if(!changed.length)return;if(changed.length!==1)throw Error("Save one configuration document at a time");
          ({path,before,after}=changed[0]);
        }
        const file=api.vault.getAbstractFileByPath(path);
        const update=text=>{if(canonical(JSON.parse(text))!==canonical(before))throw Error("Configuration changed; discard changes, Refresh and retry");return JSON.stringify(after,null,2)+"\n";};
        if(api.vault.process)await api.vault.process(file,update);
        else await api.vault.modify(file,update(await api.vault.read(file)));
        runtimeDirty=true;resetQueues();
      });
    }
    function showDeckEditor(){
      const previous=editingDeckId && studyConfig.decks[editingDeckId];
      homepage.createEl("h2",{text:previous?"Edit study deck":"New study deck"});
      homepage.createEl("p",{text:"A study deck selects existing cards. It does not create cards or change their schedules. Parent decks also include their children's selections."});
      const form=homepage.createDiv({cls:"srs-card-editor"});
      const name=form.createEl("label",{text:"Name"}).createEl("input",{type:"text",value:previous?.name||"",attr:{"aria-label":"Deck name"}});
      const parent=form.createEl("label",{text:"Parent deck"}).createEl("select",{attr:{"aria-label":"Parent deck"}});
      parent.createEl("option",{value:"",text:"None"});
      for(const [id,deck] of Object.entries(studyConfig.decks))if(id!==editingDeckId)parent.createEl("option",{value:id,text:deck.name});parent.value=previous?.parent_id||"";
      const mode=form.createEl("label",{text:"Select cards using"}).createEl("select",{attr:{"aria-label":"Deck filter mode"}});
      if(previous)mode.createEl("option",{value:"existing",text:"Keep existing filter"});mode.createEl("option",{value:"sources",text:"Source paths, templates and tags"});mode.value=previous?"existing":"sources";
      const inputs={};
      for(const [key,title,placeholder] of [["paths","Source paths","wiki/biology, data/words.csv"],["groups","Source rule names","example-notes"],["templates","Template keys","recognition"],["tags","Required tags","extra-practice"]]){
        const label=form.createEl("label",{text:title});inputs[key]=label.createEl("input",{type:"text",value:(previous?.filter[key]||[]).join(", "),attr:{placeholder,"aria-label":`Deck ${title.toLowerCase()}`}});
        inputs[key].disabled=mode.value==="existing";
      }
      form.createEl("p",{text:"Separate alternatives with commas. All listed tags are required. Blank fields match all cards. Choose source filters to replace the existing filter.",cls:"srs-muted"});
      for(const control of [name,parent,mode,...Object.values(inputs)]){
        const change=()=>{managerDirty=true;notice.textContent="Unsaved deck changes.";for(const field of Object.values(inputs))field.disabled=mode.value==="existing";};
        if(control===parent||control===mode)control.onchange=change;else control.oninput=change;
      }
      form.createEl("button",{text:"Save deck",cls:"mod-cta"}).onclick=async()=>{
        if(busy)return;busy=true;
        try{
          if(!name.value.trim())throw Error("Give the deck a name");
          const replacement=JSON.parse(JSON.stringify(studyConfig)),id=editingDeckId||name.value.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||crypto.randomUUID();
          if(!editingDeckId && replacement.decks[id])throw Error("A deck with that ID already exists; choose another name");
          const filter=mode.value==="existing"?previous.filter:Object.fromEntries(Object.entries(inputs).map(([key,field])=>[key,field.value.split(",").map(x=>x.trim()).filter(Boolean)]).filter(([,values])=>values.length));
          replacement.decks[id]={name:name.value.trim(),parent_id:parent.value||null,filter};
          await commitStudy(replacement);managerDirty=false;panel="";reviewing=false;selectedDeck=null;await draw();notice.textContent="Study deck saved.";
        }catch(e){message(e);}finally{busy=false;}
      };
      form.createEl("button",{text:"Discard deck changes"}).onclick=()=>{managerDirty=false;panel="";guardedDraw();};
    }
    function writeCardSettings(card,changes) {
      return withStoreLock(identity,async()=>{
        if((await json(`${dataRoot}/manifest.json`)).revision!==manifest.revision)throw Error("Catalog changed; reopen the view");
        await syncIndex();
        // Settings merge last-writer-wins by time_ms, so stamp a change after every value it
        // replaces; a slower clock here (or a second change in the same millisecond) must not lose.
        const row=await index.get("card_settings",card.id);
        const newest=Math.max(0,...Object.values(row?.fields||{}).map(field=>field.time_ms));
        const event={format_version:2,kind:"card_settings",id:crypto.randomUUID(),device_id:deviceId,card_id:card.id,time_ms:Math.max(Date.now(),newest+1),changes};
        validateEvent(event,manifest.import_id);
        const logPath=await appendReview(store,`${dataRoot}/reviews`,event);
        reviewFileMap().set(logPath,api.vault.getAbstractFileByPath(logPath));
        dirty.add(logPath);await syncIndex();
      });
    }
    async function saveCardSettings(card,changes) {
      if(busy)return;
      if(!Object.keys(changes).length){managerDirty=false;notice.textContent="No settings changed.";return;}
      busy=true;homepage.querySelectorAll("button").forEach(button=>button.disabled=true);
      try {
        await writeCardSettings(card,changes);
        managerDirty=false;await draw();notice.textContent="Card settings saved.";
      }catch(e){message(e);homepage.querySelectorAll("button").forEach(button=>button.disabled=false);}
      finally{busy=false;if(pending && !managerDirty){pending=false;scheduleRefresh();}}
    }
    // Suspending from the review screen keeps the session going; Undo restores the
    // card's previous explicit setting (null returns it to the imported default).
    let lastSuspension=null;
    async function suspendFromReview(card) {
      // Like Undo, a tap during the redraw after an answer waits rather than vanishing.
      if(!await whenIdle()||shown!==card)return;
      busy=true;actions.querySelectorAll("button").forEach(b=>b.disabled=true);secondaryActions.querySelectorAll("button").forEach(b=>b.disabled=true);
      try {
        const previous=card.card_settings?.suspended??null,session=onDemand,allowed=session?.suspended.delete(card.id);
        try{await writeCardSettings(card,{suspended:true});}catch(e){if(allowed)session.suspended.add(card.id);throw e;}
        lastSuspension={card,previous,deck:selectedDeck,group:activeGroup,session,allowed};
        await draw();
      }catch(e){clearCard();message(e);notice.textContent+=" — review paused. Refresh to retry.";}
      finally{busy=false;if(pending){pending=false;scheduleRefresh();}}
    }
    async function undoSuspension() {
      const target=lastSuspension;
      if(!target||!await whenIdle()||lastSuspension!==target)return;
      busy=true;
      try {
        await writeCardSettings(target.card,{suspended:target.previous});
        if(target.allowed)target.session.suspended.add(target.card.id);
        lastSuspension=null;selectedDeck=target.deck;
        panel="";managing=false;reviewing=true;
        await draw();notice.textContent="Suspension undone.";
      }catch(e){message(e);}
      finally{busy=false;if(pending){pending=false;scheduleRefresh();}}
    }
    async function draw(){
      const epoch=sessionCache.epoch;readyEpoch=-1;
      await drawContents();
      if(epoch===sessionCache.epoch)readyEpoch=epoch;
    }
    async function drawContents() {
      if(disposed)return;
      clearCard();counts.empty();notice.textContent="";
      host.setAttribute("data-reviewing",String(reviewing&&!managing&&!panel));
      answerFeedback.empty();
      if(!(reviewing&&!managing&&!panel))lastSuspension=null;
      if(lastSuspension){
        answerFeedback.createEl("span",{text:"Card suspended"});
        answerFeedback.createEl("button",{text:"Undo"}).onclick=undoSuspension;
      }else if(reviewing&&!managing&&!panel&&undoReview()){
        const last=undoReview(),label=["Again","Hard","Good","Easy"][last.event.rating-1];
        answerFeedback.createEl("span",{text:`Saved: ${label}`,attr:{"data-rating":String(last.event.rating)}});
        answerFeedback.createEl("button",{text:"Undo"}).onclick=()=>undoButton.onclick();
      }
      sizeReviewer();
      content.scrollTop=0;
      home.setAttribute("aria-pressed",String(!panel && !managing && !reviewing));
      profilesButton.setAttribute("aria-pressed",String(panel==="profiles"));
      sourcesButton.setAttribute("aria-pressed",String(panel==="sources"));
      analyticsButton.setAttribute("aria-pressed",String(panel==="analytics"));
      manage.setAttribute("aria-pressed",String(managing));
      if(catalogDirty)await withStoreLock(identity,()=>new CatalogPublisher(store,dataRoot).recover());
      const freshManifest=catalogDirty?await json(`${dataRoot}/manifest.json`):baseManifest;
      if(freshManifest.import_id!==baseManifest.import_id)throw Error("Imported baseline changed; reopen this view");
      if(freshManifest.revision!==baseManifest.revision){invalidateScanProgress();await loadCatalog(freshManifest);resolvedCards=null;contentCache.clear();metadataCache.clear();resetQueues();}
      const loaded=await cachedConfiguration();
      if(runtimeLoaded!==loaded||runtimeBase!==baseManifest){
        studyConfig=loaded.study;studyParts=loaded.parts;studyKey=canonical(studyConfig);
        manifest=studyConfig?studyRuntimeManifest(baseManifest,studyConfig):baseManifest;
        config=loaded.templates;const nextConfigKey=canonical({templates:config,study:studyConfig});
        if(configKey!==nextConfigKey){scanSignature=undefined;contentCache.clear();metadataCache.clear();resolvedCards=null;resetQueues();operation++;}
        configKey=nextConfigKey;runtimeLoaded=loaded;runtimeBase=baseManifest;
      }
      catalogDirty=false;
      if(selectedDeck&&!(studyConfig?.decks[selectedDeck]||(!studyConfig&&manifest.scheduling?.decks[selectedDeck]))){selectedDeck=null;reviewing=false;}
      savePosition();
      const nextHydrationKey=baseManifest.revision+":"+configKey;
      if(hydrationKey!==nextHydrationKey){cards=baseManifest.note_partition_count===undefined?rawCards:hydrateCatalog(rawCards,noteBindings,studyConfig);hydrationKey=nextHydrationKey;}
      const today=dayNumber(Date.now(),manifest.timing);
      if(!snapshotCache||indexDirty||snapshotCache.today!==today){
        await measure("Review index",()=>withStoreLock(identity,async()=>{
          if(snapshotCache?.today!==today)snapshotCache=null;
          await syncIndex();
          if(!snapshotCache){snapshotCache={latest:await index.latest(),activity:await index.activityToday(Date.now()),settings:await index.cardSettings(),today};resetQueues();}
        }));
        indexDirty=false;
      }
      bindScanProgress();
      const snapshot=snapshotCache;
      const sources=await measure("Source metadata",readSources);
      if(!runtimeCards||runtimeSources!==sources||runtimeSnapshot!==snapshot){
        counters.cardPreparations++;
        runtimePositions.clear();knownErrors.clear();
        runtimeCards=await measure("Card index preparation",async()=>sources.map((card,i)=>{
          if(scanProgress.results.get(card.id))card={...card,content_error:scanProgress.results.get(card.id),validation:"error"};
          if(contentCache.has(card.id))card={...card,...contentCache.get(card.id)};
          const value={...card,card_settings:snapshot.settings.get(card.id)||{}};
          if(studyConfig){if(!profileCache.has(card.id)){try{studyProfileId(value,studyConfig,manifest);profileCache.set(card.id,null);}catch(e){profileCache.set(card.id,e.message);}}if(profileCache.get(card.id))value.content_error=profileCache.get(card.id);}
          runtimePositions.set(card.id,i);if(value.content_error)knownErrors.set(card.id,value);return value;
        }));
        runtimeSources=sources;runtimeSnapshot=snapshot;schedulingIndex=null;
      }
      const available=runtimeCards;
      if(statesSnapshot!==snapshot||statesRevision!==baseManifest.revision){states=new Map();
        for(const card of available) {
          const projection=card.baseline || {state:card.queue===0?State.New:card.card_type===3?State.Relearning:card.queue===2?State.Review:State.Learning,due:card.due_ms,queue:card.queue,anki_due:card.anki_due};
          states.set(card.id,current(card,projection,snapshot.latest.get(card.id)));
        }
        statesSnapshot=snapshot;statesRevision=baseManifest.revision;
      }
      if(manifest.scheduling&&studyConfig&&!membershipCache.size)membershipCache=await measure("Deck membership",()=>studyMemberships(available,studyConfig,manifest));
      const clockNow=Date.now();
      if(schedulingIndex&&!schedulingIndex.advance(clockNow))schedulingIndex=null;
      if(manifest.scheduling&&!schedulingIndex){counters.schedulingBuilds++;schedulingIndex=await measure("Scheduling index",()=>new SchedulingIndex(available,states,manifest,snapshot.activity,clockNow,studyConfig?membershipCache:null));for(const id of skipped)schedulingIndex.bury(id);}
      nextWake=schedulingIndex?.nextWake??Infinity;
      timeKey=String(schedulingIndex?.today??today);
      if(panel==="analytics")await loadAnalytics();
      if(panel==="analytics"){showAnalytics(available);return;}
      if(panel){showConfiguration(panel);return;}
      if(managing){await showCardManager(available);return;}
      if(!reviewing && manifest.scheduling) {
        const queue={tree:await measure("Deck screen",()=>schedulingIndex.tree(activeGroup))};
        showDecks(queue,available);notice.textContent=`${cards.length.toLocaleString()} cards · ${knownErrors.size.toLocaleString()} known content errors · ${(Math.max(0,schedulingIndex.counts().total-new Set([...contentCache.keys(),...scanProgress.results.keys()]).size)).toLocaleString()} unchecked`;
        return;
      }
      const queue=onDemand?onDemandQueue():await measure("Selected queue",()=>schedulingIndex?schedulingIndex.queue(selectedDeck,activeGroup):reviewQueueV2(available,states,snapshot.activity,manifest,Date.now(),activeGroup));
      if(onDemand){
        context.createEl("h2",{text:`On demand: ${onDemand.label}`});
        context.createEl("button",{text:"Back to cards"}).onclick=()=>{onDemand=null;managing=true;guardedDraw();};
        context.createEl("button",{text:"End session"}).onclick=()=>{onDemand=null;reviewing=false;selectedDeck=null;guardedDraw();};
      }else{
      context.createEl("h2",{text:studyConfig?.decks[selectedDeck]?.name||manifest.scheduling?.decks[selectedDeck]?.name||activeGroup||"All decks"});
      context.createEl("button",{text:"Browse cards"}).onclick=()=>{managerDeck=selectedDeck||"";managerMetric="all";managerFilters=blankFilters();editedCardId=null;managing=true;guardedDraw();};
      }

      // Session skips do not change states, event logs, or the displayed counts.
      const renderGeneration=sourceGeneration;
      let card=queue.cards.find(c=>!skipped.has(c.id));
      if(card){card=await measure("Render selected card",()=>rendered(card));const i=runtimePositions.get(card.id);available[i]=card;}
      if(disposed||renderGeneration!==sourceGeneration){pending=true;return;}
      const activeKind=!card?null:onDemand?sessionKind(card):schedulingIndex?.kinds.get(card.id)??queueKind(card,states.get(card.id),manifest,Date.now());
      if(onDemand)showCounts(counts,queue,activeKind);
      else{showCounts(counts,{...queue,errors:schedulingIndex?.counts(selectedDeck,activeGroup).errors??contentProblems(available).length},activeKind);showErrors(available);}
      if(!card){
        front.textContent=!onDemand?"No cards ready for review in this session.":queue.waiting?
          `${queue.waiting} learning ${queue.waiting===1?"card returns":"cards return"} to this session when due.`:"On-demand session complete.";
        if(undoReview()){cardHeader.hidden=false;cardMenu.hidden=false;cardName.textContent="Review complete";}
        return;
      }
      shown=card;started=Date.now();
      cardHeader.hidden=false;
      cardName.textContent=card.template?.name||`${card.anki_notetype||card.group||"Card"} · Card ${(card.anki_ordinal??0)+1}`;
      const skip=()=>{skipped.add(card.id);schedulingIndex?.bury(card.id);guardedDraw();};
      secondaryActions.createEl("button",{text:"Bury"}).onclick=skip;
      secondaryActions.createEl("button",{text:"Suspend",attr:{title:"Suspend this card until you unsuspend it in Cards"}}).onclick=()=>suspendFromReview(card);
      cardMenu.hidden=false;
      source.createEl("button",{text:"Card settings"}).onclick=()=>{cardMenu.open=false;openCardSettings(card);};
      if(card.source?.path)source.createEl("button",{text:"Open source"}).onclick=()=>{cardMenu.open=false;api.workspace.openLinkText(card.source.path,"","tab");};
      if(card.source?.path)source.createEl("button",{text:"Sync source file"}).onclick=()=>{cardMenu.open=false;runMaintenance(false,card.source.path);};
      if(card.content_error){front.textContent=card.content_error;actions.createEl("button",{text:"Rating unavailable"}).disabled=true;return;}
      displayCardContent(front,card.frontText);
      let adapter;
      try {adapter=createScheduler(effectiveSettings(card,manifest));if(!snapshot.latest.has(card.id)){const value=current(card,await baseline(card));states.set(card.id,value);if(!card.baseline)schedulingIndex?.update(card,value);}}
      catch(e){message(e);actions.createEl("button",{text:"Rating unavailable"}).disabled=true;return;}
      const reveal=actions.createEl("button",{text:"Show answer",cls:"mod-cta"});
      swipeAction=direction=>{if(direction==="left")reveal.onclick();};
      reveal.onclick=()=>{
        if(busy||shown!==card)return;
        try {
          displayCardContent(back,card.backText);compactReviewAnswer(front,back,card.template.back.includes("{{FrontSide}}"));actions.empty();content.scrollTop=0;
          if(card.source?.kind==="block" && !String(card.fields?.Back||"").trim()) {
            back.createEl("button",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
          }
          swipeAction=direction=>answer(card,direction==="left"?3:1);
          for(const [i,label]of["Again","Hard","Good","Easy"].entries()) {
            const now=Date.now();
            const preview=adapter.nextState({card,state:states.get(card.id).state,manifest,now,rating:i+1});
            actions.createEl("button",{text:`${label} (${reviewIntervalLabel(preview,now,manifest.timing)})`}).onclick=()=>answer(card,i+1);
          }
        }catch(e){swipeAction=null;message(e);actions.empty();}
      };
    }
    async function answer(card,rating) {
      if(busy||shown!==card||card.content_error)return;
      busy=true;actions.querySelectorAll("button").forEach(b=>b.disabled=true);
      const session=onDemand;
      // A card suspended only by its imported queue would lose that suspension with
      // the new state, so answering it records the suspension as a card setting.
      const keepSuspended=card.card_settings?.suspended==null&&cardSuspended(card,states.get(card.id));
      try {
        const result=await withStoreLock(identity,async()=>{
          if((await json(`${dataRoot}/manifest.json`)).revision!==manifest.revision)throw Error("Catalog changed; reopen the view");
          const latestConfig=await runtimeConfiguration();
          if(canonical({templates:latestConfig.templates,study:latestConfig.study})!==configKey)return "Configuration changed. Queue refreshed.";
          await syncIndex();
          if(canonical(await index.cardSettingsFor(card.id))!==canonical(card.card_settings))return "Card settings changed. Queue refreshed.";
          const priorLatest=await index.get("latest",card.id),previousState=states.get(card.id);
          const value=current(card,previousState.state,priorLatest);
          if(value.parent!==previousState.parent)return "Card reviewed on another device. Queue refreshed.";
          const live=await resolveSource(card);
          if(canonical(live.fields)!==canonical(card.fields))return "Source changed. Queue refreshed.";
          const now=Date.now(),adapter=createScheduler(effectiveSettings(card,manifest));
          // Only an on-demand session offers cards outside the queue; FSRS uses the real elapsed time.
          const early=queueKind(card,value,manifest,now)===null;
          const next=adapter.nextState({card,state:value.state,manifest,now,rating});
          const schedulerConfigId=await saveSchedulerConfig(store,`${dataRoot}/scheduler-configs`,adapter);
          const event={format_version:2,kind:"answer",id:crypto.randomUUID(),device_id:deviceId,card_id:card.id,
            deck_id:card.deck_id,...(studyConfig?{profile_id:studyProfileId(card,studyConfig,manifest)}:{}),import_id:manifest.import_id,parent:value.parent,
            review_time_ms:now,duration_ms:Math.max(0,now-started),rating,was_new:value.state.state===State.New,
            was_review:value.state.state===State.Review,...(early?{early:true}:{}),scheduler_config_id:schedulerConfigId,state:next};
          validateEvent(event,manifest.import_id);
          const logPath=await appendReview(store,`${dataRoot}/reviews`,event);
          undoStack.push({event,path:logPath,deck:selectedDeck,group:activeGroup,priorLatest,previousState,onDemand:session});
          if(session?.members.has(card.id))session.done.add(card.id);
          if(undoStack.length>UNDO_LIMIT)undoStack.shift();undoButton.disabled=false;lastSuspension=null;
          reviewFileMap().set(logPath,api.vault.getAbstractFileByPath(logPath));
          dirty.add(logPath);await syncIndex();return null;
        });
        if(!result&&keepSuspended)await writeCardSettings(card,{suspended:true});
        await draw();if(result)notice.textContent=result;
      }catch(e){clearCard();message(e);notice.textContent+=" — review paused. Refresh to retry.";}
      finally{busy=false;if(pending){pending=false;scheduleRefresh();}}
    }
    // Dirty flags travel with the runtime, so a view closed right after an answer or
    // a sync still hands over its prepared state; the next owner redoes only that work.
    function saveRuntime(){
      if(disposed||busy||checking||!schedulingIndex)return;
      sessionCache.save(identity,readyEpoch,{runtimeDirty,catalogDirty,dirty:[...dirty],sourceFiles:cache,
        baseManifest,rawCards,noteBindings,cards,knownCardIds,
        runtimeCache,snapshotCache,hydrationKey,statesSnapshot,statesRevision,states,
        runtimeLoaded,runtimeBase,studyConfig,studyParts,studyKey,manifest,config,configKey,
        resolvedCards,resolvedConfig,resolvedGeneration,sourceGeneration,
        runtimeCards,runtimeSources,runtimeSnapshot,runtimePositions,knownErrors,
        membershipCache,profileCache,schedulingIndex,contentCache,metadataCache,scanSignature});
    }
    function restoreRuntime({value:saved,changes}){
      ({baseManifest,rawCards,noteBindings,cards,knownCardIds,
        runtimeCache,snapshotCache,hydrationKey,statesSnapshot,statesRevision,states,
        runtimeLoaded,runtimeBase,studyConfig,studyParts,studyKey,manifest,config,configKey,
        resolvedCards,resolvedConfig,resolvedGeneration,sourceGeneration,
        runtimeCards,runtimeSources,runtimeSnapshot,runtimePositions,knownErrors,
        membershipCache,profileCache,schedulingIndex,contentCache,metadataCache,scanSignature}=saved);
      runtimeDirty=saved.runtimeDirty;catalogDirty=saved.catalogDirty;indexDirty=true;
      for(const path of saved.dirty)dirty.add(path);
      for(const [path,note] of saved.sourceFiles)cache.set(path,note);
      schedulingIndex.clearBuried();invalidateAnalytics();counters.sessionRestores++;
      for(const path of changes)markChanged([path]);
    }
    async function guardedDraw(){if(disposed)return;if(checking || busy || managerDirty){pending=true;return;}busy=true;try{await draw();}catch(e){clearCard();message(e);}finally{busy=false;if(pending){pending=false;scheduleRefresh();}}}
    // A tap that lands during the redraw after an answer waits instead of vanishing.
    async function whenIdle(){for(let i=0;i<200&&busy&&!disposed;i++)await new Promise(resolve=>setTimeout(resolve,50));return !busy&&!disposed;}
    // Remove an undone answer from the in-memory snapshot. The answer was the card's
    // latest event, so its previous state is either `latest` or the state before it.
    function forgetAnswer(target,latest){
      const id=target.event.card_id;
      analytics?.remove(target.event);
      // A scan still in flight may visit the retracted answer after this point.
      if(analyticsLoad){analyticsLoad=null;analyticsGeneration++;}
      if(!snapshotCache)return;
      if(latest)snapshotCache.latest.set(id,latest);else snapshotCache.latest.delete(id);
      snapshotCache.activity=snapshotCache.activity.filter(event=>event.id!==target.event.id);
      snapshotCache.activityIds?.delete(target.event.id);
      const card=runtimeCards?.[runtimePositions.get(id)];
      if(card&&states)states.set(id,latest?current(card,target.previousState?.state,latest):target.previousState);
      schedulingIndex=null;
    }
    undoButton.onclick=async()=>{
      if(!undoReview())return;
      if(!leaveEditor())return;
      cardMenu.open=false;
      if(!await whenIdle()){notice.textContent="Still saving; try Undo again in a moment.";return;}
      if(!undoReview())return;
      busy=true;undoButton.disabled=true;
      try{
        const target=undoReview();
        await withStoreLock(identity,async()=>{
          await syncIndex();
          if((await index.get("latest",target.event.card_id))?.id!==target.event.id)throw Error("This card has another review now; undo is unavailable.");
          const text=await store.read(target.path);
          if(!text?.endsWith("\n"))throw Error("Review log changed; undo is unavailable.");
          const end=text.length-1,start=text.lastIndexOf("\n",end-1)+1,remaining=text.slice(0,start);
          if(JSON.parse(text.slice(start,end)).id!==target.event.id)throw Error("Another event was saved after this review; undo is unavailable.");
          await api.vault.modify(api.vault.getAbstractFileByPath(target.path),remaining);
          if(await store.read(target.path)!==remaining)throw Error("Could not verify undo; refresh the reviewer.");
          const updated=api.vault.getAbstractFileByPath(target.path);
          reviewFileMap().set(target.path,updated);
          // Retracting keeps the index; a shortened log would otherwise force a full rebuild.
          const latest=await index.retract(target.event,target.path,text,remaining,updated?.stat,[target.priorLatest]);
          if(latest===false){dirty.add(target.path);indexDirty=true;await syncIndex();}
          else{
            if(updated?.stat)indexedStats.set(target.path,`${updated.stat.mtime}:${updated.stat.size}`);
            dirty.delete(target.path);forgetAnswer(target,latest);
          }
        });
        undoStack.pop();selectedDeck=target.deck;
        // Undo returns to the session the answer came from, if it is still running.
        if(target.onDemand!==onDemand)onDemand=null;
        onDemand?.done.delete(target.event.card_id);
        panel="";managing=false;reviewing=true;skipped.delete(target.event.card_id);
        await draw();notice.textContent="Last review undone.";
      }catch(error){
        // The log moved past this answer, so every older one is out of reach too.
        undoStack.length=0;message(error);
      }
      finally{busy=false;undoButton.disabled=!undoReview();if(pending){pending=false;scheduleRefresh();}}
    };
    function scheduleRefresh(file,oldPath){
      if(disposed)return;
      if(file&&!markChanged([file.path,typeof oldPath==="string"?oldPath:null]))return;
      if(!file)indexDirty=true;
      clearTimeout(refreshTimer);refreshTimer=setTimeout(guardedDraw,400);
    }
    // Record the effect of changed vault paths on cached state; true when relevant.
    function markChanged(changedPaths){
        const paths=changedPaths.filter(Boolean);
        let relevant=false;
        for(const path of paths){
          if(path.startsWith(`${dataRoot}/reviews/`)){
            const f=api.vault.getAbstractFileByPath(path);
            if(reviewFiles){if(f)reviewFiles.set(path,f);else reviewFiles.delete(path);}
            // This reviewer's own append or undo, already reflected in the index.
            if(f?.stat&&indexedStats.get(path)===`${f.stat.mtime}:${f.stat.size}`&&!dirty.has(path))continue;
            dirty.add(path);indexDirty=true;relevant=true;continue;
          }
          if(path===`${dataRoot}/manifest.json`||path===`${dataRoot}/catalog.pending.json`||path.startsWith(`${dataRoot}/cards/`)||path.startsWith(`${dataRoot}/notes/`)){catalogDirty=true;indexDirty=true;relevant=true;}
          if(path.startsWith(`${root}/config/`)||[`${root}/config.json`,`${root}/study.json`,`${dataRoot}/profiles.json`].includes(path)){runtimeDirty=true;contentCache.clear();metadataCache.clear();resolvedCards=null;relevant=true;}
          for(const card of cards){
            const dependent=card.source?.prepare==="prepare_president_notes"&&path.startsWith("wiki/people/us-presidents/")||card.source?.path===path||card.source?.candidates?.some(p=>path===p||path.startsWith(p+"/"))||card.source?.prepare==="prepare_taxonomy_notes"&&path.startsWith("wiki/life/");
            if(dependent){contentCache.delete(card.id);metadataCache.delete(card.id);dirty.add(path);relevant=true;resolvedCards=null;}
          }
        }
        if(!relevant)return false;
        if(paths.some(path=>!path.startsWith(`${dataRoot}/reviews/`))){invalidateScanProgress();sourceGeneration++;operation++;checking=false;candidateSources.clear();taxonomy=null;presidents=null;resetQueues();}
        return true;
    }
    home.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;panel="";managing=false;managerDirty=false;reviewing=false;selectedDeck=null;guardedDraw();};
    manage.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;panel="";managing=true;managerMetric="all";managerDirty=false;guardedDraw();};
    refresh.onclick=()=>{if(managerDirty){notice.textContent="Save or discard changes before refreshing.";return;}reviewFiles=null;cache.clear();contentCache.clear();metadataCache.clear();candidateSources.clear();taxonomy=null;presidents=null;runtimeDirty=true;catalogDirty=true;indexDirty=true;invalidateScanProgress();sourceGeneration++;operation++;checking=false;resetQueues();guardedDraw();};
    rebuild.onclick=async()=>{if(busy)return;busy=true;try{await withStoreLock(identity,async()=>{sessionCache.invalidate();await index.clear();await catalogCache?.clear();const maintenanceCache=await MaintenanceCache.open(identity);try{await maintenanceCache.cache.clear();}finally{maintenanceCache.close();}});}catch(e){message(e);}finally{busy=false;await guardedDraw();}};
    analyticsButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="analytics";guardedDraw();};
    profilesButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="profiles";guardedDraw();};
    sourcesButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="sources";guardedDraw();};
    function catalogDirectory(value,kind){
      if(value.catalog_layout!==undefined && value.catalog_layout!=="split" && value.catalog_layout!=="flat")throw Error("Unsupported catalog layout");
      if(value.catalog_layout==="flat")return kind;
      return `${value.catalog_layout==="split"?kind:"imports"}/${value.revision}`;
    }
    async function readPartitions(paths,kind){
      const versions=paths.map(path=>{const f=api.vault.getAbstractFileByPath(path);return f?.stat?[path,f.stat.mtime,f.stat.size]:null;});
      const signature=versions.every(Boolean)?JSON.stringify(versions):null;
      return measure("Catalog partitions",()=>catalogCache.read(kind,signature,()=>readCatalogPartitions(paths,json)));
    }
    async function loadCatalog(value){

      const paths=value.partition_count===undefined?value.partitions:Array.from({length:value.partition_count},(_,i)=>`${catalogDirectory(value,"cards")}/cards-${String(i).padStart(5,"0")}.json`);
      const nextCards=await readPartitions(paths.map(path=>`${dataRoot}/${path}`),"cards");
      let nextNotes=[];
      if(value.note_partition_count!==undefined){
        if(!Number.isSafeInteger(value.note_partition_count)||value.note_partition_count<0)throw Error("Invalid note partition count");
        nextNotes=await readPartitions(Array.from({length:value.note_partition_count},(_,i)=>`${dataRoot}/${catalogDirectory(value,"notes")}/notes-${String(i).padStart(5,"0")}.json`),"notes");
      }
      const hydrated=value.note_partition_count===undefined?nextCards:hydrateCatalog(nextCards,nextNotes,(await cachedConfiguration()).study);
      baseManifest=value;rawCards=nextCards;noteBindings=nextNotes;cards=hydrated;knownCardIds=new Set(cards.map(c=>c.id));
    }
    try {
      await withStoreLock(identity,()=>new CatalogPublisher(store,dataRoot).recover());
      manifest=await json(`${dataRoot}/manifest.json`);if(![1,2].includes(manifest.format_version))throw Error("Unsupported store format");
      if(manifest.partition_count!==undefined && (!Number.isSafeInteger(manifest.partition_count)||manifest.partition_count<0))throw Error("Invalid card partition count");
      catalogCache=await CatalogCache.open(identity);
      if(disposed){catalogCache.close();return;}
      const saved=sessionCache.take(identity);
      if(saved&&canonical(saved.value.baseManifest)===canonical(manifest))restoreRuntime(saved);
      else await loadCatalog(manifest);
      index=await ReviewIndex.open(identity,manifest.import_id,manifest.timing);if(disposed){index.close();return;}
      for(const name of ["create","modify","delete","rename"])component.registerEvent(api.vault.on(name,scheduleRefresh));
      component.registerEvent(api.metadataCache.on("changed",file=>scheduleRefresh(file)));
      component.registerInterval(setInterval(()=>{if(manifest&&!shown&&!checking&&!busy&&!managerDirty&&(Date.now()>=nextWake||timeKey!==String(dayNumber(Date.now(),manifest.timing)))){nextWake=Infinity;guardedDraw();}},1000));await guardedDraw();
      if(scanProgress.active&&!disposed){
        await checkContent(scanProgress.deck);
      }
    }catch(e){startFailed=true;message(e);}
  })();
