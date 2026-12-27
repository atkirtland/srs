import { ContentCheckProgress } from "../browser-v2.js";
import { ReviewerSessionCache, studyDeckMatches } from "../browser-study.js";
import { contentScanSignature } from "../browser-sources.js";

export function install(ctx) {
    const {
      input, api, component, dataRoot, deviceSelect, host, identity, liveKey, liveViews, notice,
      removeSizeListeners, root, sizeReviewer, toolBody
    } = ctx;
    Object.assign(ctx, {
      bindScanProgress, invalidateScanProgress, measure, resetQueues, deckMatches, inScope,
      savePosition
    });
    const sessionCache=ReviewerSessionCache.forVault(api.vault,api.metadataCache);Object.assign(ctx,{sessionCache});
    ctx.readyEpoch=-1;
    const dirty = new Set(), cache = new Map(), skipped = new Set(), indexedStats = new Map();Object.assign(ctx,{dirty,cache,skipped,indexedStats});
    ctx.taxonomy=undefined, ctx.presidents=undefined;
    let progressStorage;try{progressStorage=globalThis.sessionStorage;}catch{}
    const scanProgress=new ContentCheckProgress(progressStorage,`${identity}:content-check:${input?.group||""}`);Object.assign(ctx,{scanProgress});
    ctx.scanSignature=undefined;
    function bindScanProgress(){
      if(ctx.scanSignature===undefined){
        ctx.scanSignature=contentScanSignature(api.vault.getFiles().filter(f=>!f.path.startsWith(root+"/")).map(f=>[f.path,f.stat?.mtime,f.stat?.size]),ctx.baseManifest,ctx.configKey);
      }
      scanProgress.bind(ctx.scanSignature);
    }
    function invalidateScanProgress(){ctx.scanSignature=undefined;scanProgress.invalidate();}

    ctx.contentCache=new Map(), ctx.metadataCache=new Map();const metrics=[];
    const counters={fileReads:0,sourceReads:0,renders:0,indexSyncs:0,schedulingBuilds:0,cardPreparations:0,sessionRestores:0,settingsUpdates:0};Object.assign(ctx,{counters});
    ctx.hydrationKey=undefined, ctx.statesSnapshot=undefined, ctx.statesRevision=undefined;
    ctx.profileCache=new Map();
    ctx.runtimeCache=undefined, ctx.snapshotCache=undefined, ctx.dueSnapshot=null, ctx.dueEnv=null, ctx.runtimeDirty=true, ctx.indexDirty=true, ctx.catalogDirty=true;
    ctx.operation=0, ctx.checking=false, ctx.membershipCache=new Map();
    ctx.schedulingIndex=undefined, ctx.runtimeCards=undefined, ctx.runtimeSources=undefined, ctx.runtimeSnapshot=undefined;
    ctx.runtimePositions=new Map(), ctx.knownErrors=new Map();
    ctx.runtimeLoaded=undefined, ctx.runtimeBase=undefined;
    ctx.knownCardIds=undefined, ctx.reviewFiles=undefined, ctx.catalogCache=undefined;
    const clock=()=>globalThis.performance?.now?.()??Date.now();
    async function measure(name,fn){const start=clock();try{return await fn();}finally{metrics.push({name,ms:Math.round((clock()-start)*100)/100});if(metrics.length>60)metrics.shift();}}
    const performanceButton=toolBody.createEl("button",{text:"Performance details"});
    performanceButton.onclick=()=>{notice.textContent=JSON.stringify({...counters,scheduling:ctx.schedulingIndex?.stats})+" · "+metrics.map(x=>`${x.name}: ${x.ms}ms`).join(" · ");};
    const checkButton=toolBody.createEl("button",{text:"Check content"});Object.assign(ctx,{checkButton});
    const cancelCheck=toolBody.createEl("button",{text:"Cancel content check"});
    cancelCheck.onclick=()=>{scanProgress.active=false;scanProgress.save();ctx.operation++;ctx.checking=false;notice.textContent="Content check cancelled; completed results retained.";};
    function resetQueues(){ctx.membershipCache.clear();ctx.profileCache.clear();ctx.schedulingIndex=null;ctx.runtimeCards=null;}
    function deckMatches(card,id){return ctx.membershipCache.get(id)?.has(card.id)??studyDeckMatches(card,id,ctx.configuration,ctx.manifest,ctx.dueEnv);}
    function inScope(card,deck=ctx.selectedDeck){return !card.retired && (!activeGroup||card.group===activeGroup) && (!deck || deckMatches(card,deck));}
    ctx.resolvedCards=undefined, ctx.resolvedConfig=undefined, ctx.sourceGeneration = 0, ctx.resolvedGeneration = -1;
    const candidateSources = new Map();Object.assign(ctx,{candidateSources});
    ctx.manifest=undefined, ctx.baseManifest=undefined, ctx.configuration=undefined, ctx.configurationKey=undefined, ctx.panel="", ctx.cards = [], ctx.config=undefined, ctx.index=undefined, ctx.states=undefined, ctx.shown=undefined, ctx.configKey=undefined, ctx.started = 0;
    ctx.rawCards=[], ctx.noteBindings=[], ctx.configFiles=null;
    ctx.timeKey="", ctx.nextWake=Infinity;
    ctx.busy = false, ctx.disposed = false, ctx.refreshTimer=undefined, ctx.pending = false, ctx.selectedDeck = null;
    ctx.reviewing = Boolean(input?.group);
    // The template group comes only from the embedding note's `group` input.
    const activeGroup=input?.group||"";Object.assign(ctx,{activeGroup});
    const positionKey=`${identity}:position:${input?.group||""}`;
    try {
      const saved=JSON.parse(localStorage.getItem(positionKey)||"null");
      if(saved&&typeof saved.reviewing==="boolean"){
        ctx.reviewing=saved.reviewing;
        ctx.selectedDeck=typeof saved.deck==="string"?saved.deck:null;
      }
    }catch{}
    function savePosition(){
      try{localStorage.setItem(positionKey,JSON.stringify({reviewing:ctx.reviewing&&!ctx.onDemand,deck:ctx.selectedDeck,group:activeGroup}));}catch{}
    }
    ctx.deckQuery="";let  deckOpen=new Map(); ctx.editingDeckId=null;Object.assign(ctx,{deckOpen});
    // Card browser filters; the deck, review filter and sort are set separately by callers.
    ctx.managing=false, ctx.managerQuery="", ctx.pendingDeckQuery=null, ctx.editedCardId=null, ctx.managerDirty=false, ctx.managerBulkAction="";
    // An on-demand session reviews a fixed list of cards chosen in the card browser,
    // whether or not they are due. Cards leave it once answered, unless still learning.
    ctx.onDemand=null;const ON_DEMAND_CONFIRM=100;Object.assign(ctx,{ON_DEMAND_CONFIRM});
    // Which browser results join an on-demand session besides due cards; kept while the view is open.
    const reviewInclude={new:false,notDue:false,suspended:false};Object.assign(ctx,{reviewInclude});
    ctx.deviceId = input?.device || localStorage.getItem(`${identity}:device-name`);
    if (!["computer","android"].includes(ctx.deviceId))ctx.deviceId=/Android/i.test(globalThis.navigator?.userAgent||"")?"android":"computer";
    for(const name of ["computer","android"])deviceSelect.createEl("option",{value:name,text:`Device: ${name}`});
    deviceSelect.value=ctx.deviceId;
    localStorage.setItem(`${identity}:device-name`,ctx.deviceId);
    deviceSelect.onchange=()=>{ctx.deviceId=deviceSelect.value;localStorage.setItem(`${identity}:device-name`,ctx.deviceId);};
    ctx.startFailed=false;
    const liveView={host,
      reusable:()=>!ctx.disposed&&!ctx.startFailed,
      // It kept receiving vault events while detached, so only the layout is stale.
      resume:()=>sizeReviewer(),
      dispose};
    liveViews.set(liveKey,liveView);
    function dispose(){
      if(ctx.disposed)return;
      ctx.saveRuntime();scanProgress.save();ctx.disposed=true;ctx.operation++;clearTimeout(ctx.refreshTimer);
      ctx.maintenanceCancelled=true;ctx.maintenanceDialogCancel?.();
      removeSizeListeners();host.remove?.();
      if(liveViews.get(liveKey)===liveView)liveViews.delete(liveKey);
      ctx.index?.close();ctx.catalogCache?.close();
    }
    component.register(dispose);
    const store = {
      async list(directory) {return directory===`${dataRoot}/reviews`?[...ctx.reviewFileMap().values()]:api.vault.getFiles().filter(f=>f.path.startsWith(directory+"/"));},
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
    };Object.assign(ctx,{store});
}
