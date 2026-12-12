    const sessionCache=ReviewerSessionCache.forVault(api.vault,api.metadataCache);
    let readyEpoch=-1;
    const dirty = new Set(), cache = new Map(), skipped = new Set(), indexedStats = new Map();
    let taxonomy, presidents;
    let progressStorage;try{progressStorage=globalThis.sessionStorage;}catch{}
    const scanProgress=new ContentCheckProgress(progressStorage,`${identity}:content-check:${input?.group||""}`);
    let scanSignature;
    function bindScanProgress(){
      if(scanSignature===undefined){
        scanSignature=contentScanSignature(api.vault.getFiles().filter(f=>!f.path.startsWith(root+"/")).map(f=>[f.path,f.stat?.mtime,f.stat?.size]),baseManifest,configKey);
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
    function inScope(card,deck=selectedDeck){return !card.retired && (!activeGroup||card.group===activeGroup) && (!deck || (studyConfig?deckMatches(card,deck):legacyDeckContains(manifest.scheduling.decks,card.deck_id,deck)));}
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
    let managing=false, managerFilters=blankBrowserFilters(), managerDeck="", editedCardId=null, managerDirty=false;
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
