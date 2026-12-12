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
      context.createEl("button",{text:"Browse cards"}).onclick=()=>{managerDeck=selectedDeck||"";managerMetric="all";managerFilters=blankBrowserFilters();editedCardId=null;managing=true;guardedDraw();};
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
