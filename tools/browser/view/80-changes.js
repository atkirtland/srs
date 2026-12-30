import { backupStore } from "../backup.js";
import { withStoreLock } from "../browser-core.js";
import { cardDependsOnPath, changedPathEffects } from "../browser-review.js";
import { MaintenanceCache } from "../browser-maintenance.js";

export function install(ctx) {
    const {
      addNoteButton, analyticsButton, api, dataRoot, home, identity, manage, notice, profilesButton,
      rebuild, refresh, root, sourcesButton, cache, candidateSources, dirty, indexedStats,
      invalidateScanProgress, resetQueues, sessionCache, message, leaveEditor, guardedDraw
    } = ctx;
    Object.assign(ctx, {scheduleRefresh, markChanged});
    function scheduleRefresh(file,oldPath){
      if(ctx.disposed)return;
      if(file&&!markChanged([file.path,typeof oldPath==="string"?oldPath:null]))return;
      if(!file)ctx.indexDirty=true;
      clearTimeout(ctx.refreshTimer);ctx.refreshTimer=setTimeout(guardedDraw,400);
    }
    // Record the effect of changed vault paths on cached state; true when relevant.
    function markChanged(changedPaths){
        const paths=changedPaths.filter(Boolean);
        let relevant=false;
        for(const path of paths){
          if(path.startsWith(`${root}/backups/`) || path.startsWith(`${root}/.backups/`))continue;
          const effects=changedPathEffects(path,root,dataRoot);
          if(effects.reviews){
            const f=api.vault.getAbstractFileByPath(path);
            if(ctx.reviewFiles){if(f)ctx.reviewFiles.set(path,f);else ctx.reviewFiles.delete(path);}
            // This reviewer's own append or undo, already reflected in the index.
            if(f?.stat&&indexedStats.get(path)===`${f.stat.mtime}:${f.stat.size}`&&!dirty.has(path))continue;
            dirty.add(path);ctx.indexDirty=true;relevant=true;continue;
          }
          if(effects.catalog){ctx.catalogDirty=true;ctx.indexDirty=true;relevant=true;}
          if(effects.config){ctx.runtimeDirty=true;ctx.contentCache.clear();ctx.metadataCache.clear();ctx.resolvedCards=null;relevant=true;}
          for(const card of ctx.cards){
            if(cardDependsOnPath(card,path)){ctx.contentCache.delete(card.id);ctx.metadataCache.delete(card.id);dirty.add(path);relevant=true;ctx.resolvedCards=null;}
          }
        }
        if(!relevant)return false;
        if(paths.some(path=>!path.startsWith(`${dataRoot}/reviews/`))){invalidateScanProgress();ctx.sourceGeneration++;ctx.operation++;ctx.checking=false;candidateSources.clear();ctx.taxonomy=null;ctx.presidents=null;resetQueues();}
        return true;
    }
    home.onclick=()=>{ctx.operation++;ctx.checking=false;if(!leaveEditor())return;ctx.onDemand=null;ctx.panel="";ctx.managing=false;ctx.managerDirty=false;ctx.reviewing=false;ctx.selectedDeck=null;guardedDraw();};
    manage.onclick=()=>{ctx.operation++;ctx.checking=false;if(!leaveEditor())return;ctx.onDemand=null;ctx.panel="";ctx.managing=true;ctx.managerDirty=false;guardedDraw();};
    refresh.onclick=()=>{if(ctx.managerDirty){notice.textContent="Save or discard changes before refreshing.";return;}ctx.reviewFiles=null;cache.clear();ctx.contentCache.clear();ctx.metadataCache.clear();candidateSources.clear();ctx.taxonomy=null;ctx.presidents=null;ctx.runtimeDirty=true;ctx.catalogDirty=true;ctx.indexDirty=true;invalidateScanProgress();ctx.sourceGeneration++;ctx.operation++;ctx.checking=false;resetQueues();guardedDraw();};
    ctx.backup.onclick=()=>runBackup(false);
    ctx.fullBackup.onclick=()=>runBackup(true);
    async function runBackup(full){
      if(ctx.busy)return;
      const status=ctx.backupStatus;
      ctx.busy=true;
      ctx.fullBackup.disabled=ctx.backup.disabled=true;
      status.textContent="Checking saved SRS files…";
      try {
        const path=await withStoreLock(identity,()=>backupStore(api.vault.adapter,root,(done,total,label="Backing up")=>{
          status.textContent=`${label} ${done} of ${total} files…`;
        },full));
        status.textContent=`${path.includes("-inc-")?"Incremental":"Full"} backup verified at ${path}`;
      } catch(error) {
        status.textContent=`Backup failed. ${error.message||error}`;
      } finally {
        ctx.fullBackup.disabled=ctx.backup.disabled=false;
        ctx.busy=false;
      }
    };
    rebuild.onclick=async()=>{if(ctx.busy)return;ctx.busy=true;try{await withStoreLock(identity,async()=>{sessionCache.invalidate();await ctx.index.clear();await ctx.catalogCache?.clear();const maintenanceCache=await MaintenanceCache.open(identity);try{await maintenanceCache.cache.clear();}finally{maintenanceCache.close();}});}catch(e){message(e);}finally{ctx.busy=false;await guardedDraw();}};
    addNoteButton.onclick=()=>{ctx.operation++;ctx.checking=false;if(!leaveEditor())return;ctx.onDemand=null;ctx.managing=false;ctx.panel="add";guardedDraw();};
    analyticsButton.onclick=()=>{ctx.operation++;ctx.checking=false;if(!leaveEditor())return;ctx.onDemand=null;ctx.managing=false;ctx.panel="analytics";guardedDraw();};
    profilesButton.onclick=()=>{ctx.operation++;ctx.checking=false;if(!leaveEditor())return;ctx.onDemand=null;ctx.managing=false;ctx.panel="profiles";guardedDraw();};
    sourcesButton.onclick=()=>{ctx.operation++;ctx.checking=false;if(!leaveEditor())return;ctx.onDemand=null;ctx.managing=false;ctx.panel="sources";guardedDraw();};
}
