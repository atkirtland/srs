import { LOG_PATTERN, canonical, hash } from "../browser-core.js";
import { createScheduler } from "../browser-scheduler.js";
import { effectiveSettings } from "../browser-v2.js";
import { studyMemberships, studyProfileId } from "../browser-study.js";
import { isTodaysAnswer } from "../browser-sources.js";

export function install(ctx) {
    const {api, dataRoot, notice, counters, dirty, indexedStats, store, json} = ctx;
    Object.assign(ctx, {reviewFileMap, syncIndex, current, baseline});
    function reviewFileMap(){
      if(!ctx.reviewFiles)ctx.reviewFiles=new Map(api.vault.getFiles().filter(f=>f.path.startsWith(`${dataRoot}/reviews/`)&&LOG_PATTERN.test(f.path.split("/").at(-1))).map(f=>[f.path,f]));
      return ctx.reviewFiles;
    }
    function logFiles(){return [...reviewFileMap().values()].map(f=>({path:f.path,stat:f.stat?{...f.stat}:undefined}));}
    // Apply settings events to the cached snapshot, runtime cards and scheduling index in
    // place. Returns false, changing nothing, when a change needs the full rebuild: a profile
    // change (scheduler and limits) or one that moves the card between decks or profiles
    // (tag filters), since the index's deck keys are fixed at construction.
    async function applyCardSettings(events) {
      if(!events.length)return true;
      if(events.some(event=>Object.hasOwn(event.changes,"profile")))return false;
      const profileOf=card=>{try{return studyProfileId(card,ctx.configuration,ctx.manifest);}catch(e){return `error:${e.message}`;}};
      const decksOf=card=>[...studyMemberships([card],ctx.configuration,ctx.manifest,ctx.dueEnv)].filter(([,ids])=>ids.has(card.id)).map(([id])=>id).join("\n");
      const updates=[];
      for(const id of new Set(events.map(event=>event.card_id))){
        const settings=await ctx.index.cardSettingsFor(id),position=ctx.runtimePositions.get(id),card=ctx.runtimeCards?.[position];
        const next=card&&{...card,card_settings:settings};
        if(next&&(decksOf(card)!==decksOf(next)||profileOf(card)!==profileOf(next)))return false;
        updates.push({id,settings,position,next});
      }
      for(const {id,settings,position,next} of updates){
        ctx.snapshotCache.settings.set(id,settings);
        if(!next)continue;
        ctx.runtimeCards[position]=next;if(next.content_error)ctx.knownErrors.set(id,next);
        ctx.schedulingIndex?.update(next,ctx.states.get(id));
      }
      counters.settingsUpdates++;
      return true;
    }
    async function syncIndex() {
      counters.indexSyncs++;
      const force=new Set([...dirty].filter(p=>p.startsWith(`${dataRoot}/reviews/`)));
      const changes=[],files=logFiles();
      const result=await ctx.index.sync(files,async f=>{const t=await store.read(f.path);if(t===null)throw Error(`Log disappeared: ${f.path}`);return t;},ctx.knownCardIds,{
        force, shouldStop:()=>ctx.disposed, readSchedulerConfig:id=>store.read(`${dataRoot}/scheduler-configs/${id}.json`),
        onEvents:batch=>changes.push(...batch),
        progress:n=>{if(!ctx.disposed && n>=500)notice.textContent=`Indexing reviews: ${n.toLocaleString()}…`;}
      });
      if(result.rebuilt)ctx.invalidateAnalytics();else ctx.recordAnalytics(changes);
      for(const path of force)dirty.delete(path);
      for(const f of files)if(f.stat)indexedStats.set(f.path,`${f.stat.mtime}:${f.stat.size}`);
      if(ctx.snapshotCache){
        if(result.rebuilt||!await applyCardSettings(changes.filter(e=>e.kind==='card_settings'))){ctx.snapshotCache=null;ctx.runtimeCards=null;ctx.schedulingIndex=null;ctx.indexDirty=true;}
        else {
          ctx.snapshotCache.activityIds??=new Set(ctx.snapshotCache.activity.map(e=>e.id));
          const touched=new Set();
          for(const event of changes){
            if(event.kind==='historical_review'||event.kind==='scheduling_baseline'||event.kind==='card_settings')continue;
            touched.add(event.card_id);
            if(isTodaysAnswer(event,ctx.manifest.timing,Date.now())&&!ctx.snapshotCache.activityIds.has(event.id)){
              ctx.snapshotCache.activityIds.add(event.id);ctx.snapshotCache.activity.push(event);ctx.schedulingIndex?.addActivity(event);
            }
          }
          for(const id of touched){
            const latest=await ctx.index.get("latest",id);ctx.snapshotCache.latest.set(id,latest);
            const card=ctx.runtimeCards?.[ctx.runtimePositions.get(id)];
            if(card){const value=current(card,ctx.states.get(id)?.state,latest);ctx.states.set(id,value);ctx.schedulingIndex?.update(card,value);}
          }
          ctx.indexDirty=false;
        }
      }
      return result;
    }
    function current(card,baseline,latest) {return latest?{state:latest.state,parent:latest.id}:{state:baseline,parent:`import:${ctx.manifest.import_id}:${card.id}`};}
    async function baseline(card) {
      if(card.baseline)return card.baseline;
      const options=effectiveSettings(card,ctx.manifest);
      const key=`${card.id}:${await hash(canonical(options))}`;
      let state=await ctx.index.get("baselines",key);
      if(!state) {
        const history=card.history || (card.history_path ? (await json(`${dataRoot}/${card.history_path}`))[card.id] : await ctx.index.historyFor(card.id));
        state=createScheduler(options).initialize({card,history});
        await ctx.index.put("baselines",key,state);
      }
      return state;
    }
}
