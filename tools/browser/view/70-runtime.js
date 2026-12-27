import { canonical, withStoreLock } from "../browser-core.js";
import { dayNumber } from "../browser-v2.js";
import { hydrateCatalog, studyMemberships, studyProfileId, studyRuntimeManifest } from "../browser-study.js";
import { catalogProjection } from "../browser-review.js";
import { morningDueDay } from "../browser-card-browser.js";
import { SchedulingIndex } from "../browser-scheduling-index.js";
import { CatalogPublisher } from "../browser-maintenance.js";

export function install(ctx) {
    const {
      dataRoot, identity, bindScanProgress, cache, counters, dirty, invalidateScanProgress, measure,
      resetQueues, savePosition, scanProgress, sessionCache, skipped, store, cachedConfiguration, json,
      readSources, current, syncIndex, clearCard, message, invalidateAnalytics, draw
    } = ctx;
    Object.assign(ctx, {prepareRuntime, saveRuntime, restoreRuntime, guardedDraw, whenIdle});
    // Bring the catalog, configuration, review index, card states and scheduling index up
    // to date, redoing only what changed since the last draw.
    async function prepareRuntime() {
      if(ctx.catalogDirty)await withStoreLock(identity,()=>new CatalogPublisher(store,dataRoot).recover());
      const freshManifest=ctx.catalogDirty?await json(`${dataRoot}/manifest.json`):ctx.baseManifest;
      if(freshManifest.import_id!==ctx.baseManifest.import_id)throw Error("Imported baseline changed; reopen this view");
      if(freshManifest.revision!==ctx.baseManifest.revision){invalidateScanProgress();await ctx.loadCatalog(freshManifest);ctx.resolvedCards=null;ctx.contentCache.clear();ctx.metadataCache.clear();resetQueues();}
      const loaded=await cachedConfiguration();
      if(ctx.runtimeLoaded!==loaded||ctx.runtimeBase!==ctx.baseManifest){
        ctx.configuration=loaded.study;ctx.configFiles=loaded.parts;ctx.configurationKey=canonical(ctx.configuration);
        ctx.manifest=studyRuntimeManifest(ctx.baseManifest,ctx.configuration);
        ctx.config=loaded.templates;const nextConfigKey=canonical({templates:ctx.config,study:ctx.configuration});
        if(ctx.configKey!==nextConfigKey){ctx.scanSignature=undefined;ctx.contentCache.clear();ctx.metadataCache.clear();ctx.resolvedCards=null;resetQueues();ctx.operation++;}
        ctx.configKey=nextConfigKey;ctx.runtimeLoaded=loaded;ctx.runtimeBase=ctx.baseManifest;
      }
      ctx.catalogDirty=false;
      if(ctx.selectedDeck&&!ctx.configuration.decks[ctx.selectedDeck]){ctx.selectedDeck=null;ctx.reviewing=false;}
      savePosition();
      const nextHydrationKey=ctx.baseManifest.revision+":"+ctx.configKey;
      if(ctx.hydrationKey!==nextHydrationKey){ctx.cards=ctx.baseManifest.note_partition_count===undefined?ctx.rawCards:hydrateCatalog(ctx.rawCards,ctx.noteBindings,ctx.configuration);ctx.hydrationKey=nextHydrationKey;}
      const today=dayNumber(Date.now(),ctx.manifest.timing);
      if(!ctx.snapshotCache?.morning||ctx.indexDirty||ctx.snapshotCache.today!==today){
        await measure("Review index",()=>withStoreLock(identity,async()=>{
          if(ctx.snapshotCache?.today!==today||!ctx.snapshotCache.morning)ctx.snapshotCache=null;
          await syncIndex();
          if(!ctx.snapshotCache){
            const now=Date.now(),latest=await ctx.index.latest(),activity=await ctx.index.activityToday(now);
            // States as of the start of the study day, for decks that filter by due day.
            const morning=await ctx.index.morningLatest(now,{latest,activity});
            ctx.snapshotCache={latest,activity,morning,settings:await ctx.index.cardSettings(),today};resetQueues();
          }
        }));
        ctx.indexDirty=false;
      }
      bindScanProgress();
      const snapshot=ctx.snapshotCache;
      // Due-day terms in deck filters read this, so answers made today never move a card
      // between decks; the next study day takes a new snapshot.
      if(ctx.dueSnapshot!==snapshot){ctx.dueSnapshot=snapshot;ctx.dueEnv={today:snapshot.today,dueDay:card=>morningDueDay(card,snapshot.morning,snapshot.today,ctx.manifest.timing)};}
      const sources=await measure("Source metadata",readSources);
      if(!ctx.runtimeCards||ctx.runtimeSources!==sources||ctx.runtimeSnapshot!==snapshot){
        counters.cardPreparations++;
        ctx.runtimePositions.clear();ctx.knownErrors.clear();
        ctx.runtimeCards=await measure("Card index preparation",async()=>sources.map((card,i)=>{
          if(scanProgress.results.get(card.id))card={...card,content_error:scanProgress.results.get(card.id),validation:"error"};
          if(ctx.contentCache.has(card.id))card={...card,...ctx.contentCache.get(card.id)};
          const value={...card,card_settings:snapshot.settings.get(card.id)||{}};
          if(ctx.configuration){if(!ctx.profileCache.has(card.id)){try{studyProfileId(value,ctx.configuration,ctx.manifest);ctx.profileCache.set(card.id,null);}catch(e){ctx.profileCache.set(card.id,e.message);}}if(ctx.profileCache.get(card.id))value.content_error=ctx.profileCache.get(card.id);}
          ctx.runtimePositions.set(card.id,i);if(value.content_error)ctx.knownErrors.set(card.id,value);return value;
        }));
        ctx.runtimeSources=sources;ctx.runtimeSnapshot=snapshot;ctx.schedulingIndex=null;
      }
      const available=ctx.runtimeCards;
      if(ctx.statesSnapshot!==snapshot||ctx.statesRevision!==ctx.baseManifest.revision){ctx.states=new Map();
        for(const card of available) {
          ctx.states.set(card.id,current(card,catalogProjection(card),snapshot.latest.get(card.id)));
        }
        ctx.statesSnapshot=snapshot;ctx.statesRevision=ctx.baseManifest.revision;
      }
      if(ctx.manifest.scheduling&&ctx.configuration&&!ctx.membershipCache.size)ctx.membershipCache=await measure("Deck membership",()=>studyMemberships(available,ctx.configuration,ctx.manifest,ctx.dueEnv));
      const clockNow=Date.now();
      if(ctx.schedulingIndex&&!ctx.schedulingIndex.advance(clockNow))ctx.schedulingIndex=null;
      if(ctx.manifest.scheduling&&!ctx.schedulingIndex){counters.schedulingBuilds++;ctx.schedulingIndex=await measure("Scheduling index",()=>new SchedulingIndex(available,ctx.states,ctx.manifest,snapshot.activity,clockNow,ctx.configuration?ctx.membershipCache:null));for(const id of skipped)ctx.schedulingIndex.bury(id);}
      ctx.nextWake=ctx.schedulingIndex?.nextWake??Infinity;
      ctx.timeKey=String(ctx.schedulingIndex?.today??today);
      return {snapshot,available};
    }
    // Dirty flags travel with the runtime, so a view closed right after an answer or
    // a sync still hands over its prepared state; the next owner redoes only that work.
    function saveRuntime(){
      if(ctx.disposed||ctx.busy||ctx.checking||!ctx.schedulingIndex)return;
      sessionCache.save(identity,ctx.readyEpoch,{runtimeDirty:ctx.runtimeDirty,catalogDirty:ctx.catalogDirty,dirty:[...dirty],sourceFiles:cache,
        baseManifest:ctx.baseManifest,rawCards:ctx.rawCards,noteBindings:ctx.noteBindings,cards:ctx.cards,knownCardIds:ctx.knownCardIds,
        runtimeCache:ctx.runtimeCache,snapshotCache:ctx.snapshotCache,hydrationKey:ctx.hydrationKey,statesSnapshot:ctx.statesSnapshot,statesRevision:ctx.statesRevision,states:ctx.states,
        runtimeLoaded:ctx.runtimeLoaded,runtimeBase:ctx.runtimeBase,configuration:ctx.configuration,configFiles:ctx.configFiles,configurationKey:ctx.configurationKey,manifest:ctx.manifest,config:ctx.config,configKey:ctx.configKey,
        resolvedCards:ctx.resolvedCards,resolvedConfig:ctx.resolvedConfig,resolvedGeneration:ctx.resolvedGeneration,sourceGeneration:ctx.sourceGeneration,
        runtimeCards:ctx.runtimeCards,runtimeSources:ctx.runtimeSources,runtimeSnapshot:ctx.runtimeSnapshot,runtimePositions:ctx.runtimePositions,knownErrors:ctx.knownErrors,
        membershipCache:ctx.membershipCache,profileCache:ctx.profileCache,schedulingIndex:ctx.schedulingIndex,contentCache:ctx.contentCache,metadataCache:ctx.metadataCache,scanSignature:ctx.scanSignature});
    }
    function restoreRuntime({value:saved,changes}){
      ({baseManifest:ctx.baseManifest,rawCards:ctx.rawCards,noteBindings:ctx.noteBindings,cards:ctx.cards,knownCardIds:ctx.knownCardIds,
        runtimeCache:ctx.runtimeCache,snapshotCache:ctx.snapshotCache,hydrationKey:ctx.hydrationKey,statesSnapshot:ctx.statesSnapshot,statesRevision:ctx.statesRevision,states:ctx.states,
        runtimeLoaded:ctx.runtimeLoaded,runtimeBase:ctx.runtimeBase,configuration:ctx.configuration,configFiles:ctx.configFiles,configurationKey:ctx.configurationKey,manifest:ctx.manifest,config:ctx.config,configKey:ctx.configKey,
        resolvedCards:ctx.resolvedCards,resolvedConfig:ctx.resolvedConfig,resolvedGeneration:ctx.resolvedGeneration,sourceGeneration:ctx.sourceGeneration,
        runtimeCards:ctx.runtimeCards,runtimeSources:ctx.runtimeSources,runtimeSnapshot:ctx.runtimeSnapshot,runtimePositions:ctx.runtimePositions,knownErrors:ctx.knownErrors,
        membershipCache:ctx.membershipCache,profileCache:ctx.profileCache,schedulingIndex:ctx.schedulingIndex,contentCache:ctx.contentCache,metadataCache:ctx.metadataCache,scanSignature:ctx.scanSignature}=saved);
      ctx.runtimeDirty=saved.runtimeDirty;ctx.catalogDirty=saved.catalogDirty;ctx.indexDirty=true;
      for(const path of saved.dirty)dirty.add(path);
      for(const [path,note] of saved.sourceFiles)cache.set(path,note);
      ctx.schedulingIndex.clearBuried();invalidateAnalytics();counters.sessionRestores++;
      for(const path of changes)ctx.markChanged([path]);
    }
    async function guardedDraw(){if(ctx.disposed)return;if(ctx.checking || ctx.busy || ctx.managerDirty){ctx.pending=true;return;}ctx.busy=true;try{await draw();}catch(e){clearCard();message(e);}finally{ctx.busy=false;if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}}
    // A tap that lands during the redraw after an answer waits instead of vanishing.
    async function whenIdle(){for(let i=0;i<200&&ctx.busy&&!ctx.disposed;i++)await new Promise(resolve=>setTimeout(resolve,50));return !ctx.busy&&!ctx.disposed;}
}
