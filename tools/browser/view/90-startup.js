import { recoverRestore } from "../backup-restore.js";
import { canonical, withStoreLock } from "../browser-core.js";
import { ReviewIndex } from "../browser-review-index.js";
import { dayNumber } from "../browser-v2.js";
import { CatalogCache, hydrateCatalog, readCatalogPartitions } from "../browser-study.js";
import { CatalogPublisher } from "../browser-maintenance.js";

export async function install(ctx) {
    const {
      api, component, dataRoot, identity, measure, scanProgress, sessionCache, store, checkContent,
      cachedConfiguration, json, message, guardedDraw, restoreRuntime, scheduleRefresh
    } = ctx;
    Object.assign(ctx, {loadCatalog});
    function catalogDirectory(value,kind){
      if(value.catalog_layout!==undefined && value.catalog_layout!=="split" && value.catalog_layout!=="flat")throw Error("Unsupported catalog layout");
      if(value.catalog_layout==="flat")return kind;
      return `${value.catalog_layout==="split"?kind:"imports"}/${value.revision}`;
    }
    async function readPartitions(paths,kind){
      const versions=paths.map(path=>{const f=api.vault.getAbstractFileByPath(path);return f?.stat?[path,f.stat.mtime,f.stat.size]:null;});
      const signature=versions.every(Boolean)?JSON.stringify(versions):null;
      return measure("Catalog partitions",()=>ctx.catalogCache.read(kind,signature,()=>readCatalogPartitions(paths,json)));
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
      ctx.baseManifest=value;ctx.rawCards=nextCards;ctx.noteBindings=nextNotes;ctx.cards=hydrated;ctx.knownCardIds=new Set(ctx.cards.map(c=>c.id));
    }
    try {
      await withStoreLock(identity,async()=>{
        if(await recoverRestore(api.vault.adapter,ctx.root))sessionCache.invalidate();
        await new CatalogPublisher(store,dataRoot).recover();
      });
      ctx.manifest=await json(`${dataRoot}/manifest.json`);if(![1,2].includes(ctx.manifest.format_version))throw Error("Unsupported store format");
      if(ctx.manifest.partition_count!==undefined && (!Number.isSafeInteger(ctx.manifest.partition_count)||ctx.manifest.partition_count<0))throw Error("Invalid card partition count");
      ctx.catalogCache=await CatalogCache.open(identity);
      if(ctx.disposed){ctx.catalogCache.close();return;}
      const saved=sessionCache.take(identity);
      if(saved&&canonical(saved.value.baseManifest)===canonical(ctx.manifest))restoreRuntime(saved);
      else await loadCatalog(ctx.manifest);
      ctx.index=await ReviewIndex.open(identity,ctx.manifest.import_id,ctx.manifest.timing);if(ctx.disposed){ctx.index.close();return;}
      for(const name of ["create","modify","delete","rename"])component.registerEvent(api.vault.on(name,scheduleRefresh));
      component.registerEvent(api.metadataCache.on("changed",file=>scheduleRefresh(file)));
      component.registerInterval(setInterval(()=>{if(ctx.manifest&&!ctx.shown&&!ctx.checking&&!ctx.busy&&!ctx.managerDirty&&(Date.now()>=ctx.nextWake||ctx.timeKey!==String(dayNumber(Date.now(),ctx.manifest.timing)))){ctx.nextWake=Infinity;guardedDraw();}},1000));await guardedDraw();
      if(scanProgress.active&&!ctx.disposed){
        await checkContent(scanProgress.deck);
      }
    }catch(e){ctx.startFailed=true;message(e);}
}
