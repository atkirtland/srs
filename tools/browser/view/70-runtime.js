    // Bring the catalog, configuration, review index, card states and scheduling index up
    // to date, redoing only what changed since the last draw.
    async function prepareRuntime() {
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
          states.set(card.id,current(card,catalogProjection(card),snapshot.latest.get(card.id)));
        }
        statesSnapshot=snapshot;statesRevision=baseManifest.revision;
      }
      if(manifest.scheduling&&studyConfig&&!membershipCache.size)membershipCache=await measure("Deck membership",()=>studyMemberships(available,studyConfig,manifest));
      const clockNow=Date.now();
      if(schedulingIndex&&!schedulingIndex.advance(clockNow))schedulingIndex=null;
      if(manifest.scheduling&&!schedulingIndex){counters.schedulingBuilds++;schedulingIndex=await measure("Scheduling index",()=>new SchedulingIndex(available,states,manifest,snapshot.activity,clockNow,studyConfig?membershipCache:null));for(const id of skipped)schedulingIndex.bury(id);}
      nextWake=schedulingIndex?.nextWake??Infinity;
      timeKey=String(schedulingIndex?.today??today);
      return {snapshot,available};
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
