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
            if(isTodaysAnswer(event,manifest.timing,Date.now())&&!snapshotCache.activityIds.has(event.id)){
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
