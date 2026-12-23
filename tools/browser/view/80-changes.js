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
          const effects=changedPathEffects(path,root,dataRoot);
          if(effects.reviews){
            const f=api.vault.getAbstractFileByPath(path);
            if(reviewFiles){if(f)reviewFiles.set(path,f);else reviewFiles.delete(path);}
            // This reviewer's own append or undo, already reflected in the index.
            if(f?.stat&&indexedStats.get(path)===`${f.stat.mtime}:${f.stat.size}`&&!dirty.has(path))continue;
            dirty.add(path);indexDirty=true;relevant=true;continue;
          }
          if(effects.catalog){catalogDirty=true;indexDirty=true;relevant=true;}
          if(effects.config){runtimeDirty=true;contentCache.clear();metadataCache.clear();resolvedCards=null;relevant=true;}
          for(const card of cards){
            if(cardDependsOnPath(card,path)){contentCache.delete(card.id);metadataCache.delete(card.id);dirty.add(path);relevant=true;resolvedCards=null;}
          }
        }
        if(!relevant)return false;
        if(paths.some(path=>!path.startsWith(`${dataRoot}/reviews/`))){invalidateScanProgress();sourceGeneration++;operation++;checking=false;candidateSources.clear();taxonomy=null;presidents=null;resetQueues();}
        return true;
    }
    home.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;panel="";managing=false;managerDirty=false;reviewing=false;selectedDeck=null;guardedDraw();};
    manage.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;panel="";managing=true;managerDirty=false;guardedDraw();};
    refresh.onclick=()=>{if(managerDirty){notice.textContent="Save or discard changes before refreshing.";return;}reviewFiles=null;cache.clear();contentCache.clear();metadataCache.clear();candidateSources.clear();taxonomy=null;presidents=null;runtimeDirty=true;catalogDirty=true;indexDirty=true;invalidateScanProgress();sourceGeneration++;operation++;checking=false;resetQueues();guardedDraw();};
    rebuild.onclick=async()=>{if(busy)return;busy=true;try{await withStoreLock(identity,async()=>{sessionCache.invalidate();await index.clear();await catalogCache?.clear();const maintenanceCache=await MaintenanceCache.open(identity);try{await maintenanceCache.cache.clear();}finally{maintenanceCache.close();}});}catch(e){message(e);}finally{busy=false;await guardedDraw();}};
    addNoteButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="add";guardedDraw();};
    analyticsButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="analytics";guardedDraw();};
    profilesButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="profiles";guardedDraw();};
    sourcesButton.onclick=()=>{operation++;checking=false;if(!leaveEditor())return;onDemand=null;managing=false;panel="sources";guardedDraw();};
