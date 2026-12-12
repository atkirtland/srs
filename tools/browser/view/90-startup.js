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
