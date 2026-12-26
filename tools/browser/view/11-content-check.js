export function install(ctx) {
    const {notice, activeGroup, bindScanProgress, checkButton, counters, inScope, scanProgress} = ctx;
    Object.assign(ctx, {rendered, checkContent});
    async function rendered(card){
      if(ctx.contentCache.has(card.id))return {...card,...ctx.contentCache.get(card.id),card_settings:card.card_settings};
      counters.renders++;const generation=ctx.sourceGeneration,key=ctx.configKey;
      let result;try{result={...await ctx.resolveSource({...card}),validation:"valid"};}catch(e){result={...card,content_error:e.message,validation:"error"};}
      if(generation===ctx.sourceGeneration&&key===ctx.configKey&&!ctx.disposed){ctx.contentCache.set(card.id,result);
        if(ctx.runtimeCards){const position=ctx.runtimePositions.get(card.id);if(position!==undefined)ctx.runtimeCards[position]=result;if(result.content_error)ctx.knownErrors.set(card.id,result);else ctx.knownErrors.delete(card.id);}
        ctx.schedulingIndex?.update(result);}
      return result;
    }
    // Content search needs rendered text, which lives only in contentCache; the persisted
    // scan progress records just each card's error, so search re-renders uncached cards.
    async function checkContent(deck=ctx.selectedDeck,forSearch=false){
      if(ctx.checking||ctx.busy||ctx.managerDirty){
        notice.textContent=ctx.managerDirty?"Save or discard card settings before checking content.":ctx.checking?"A content check is already running.":"Wait for the current operation to finish, then check content.";return;
      }
      bindScanProgress();scanProgress.active=true;scanProgress.deck=deck;scanProgress.group=activeGroup;scanProgress.save();
      ctx.checking=true;const token=++ctx.operation;
      try{const all=(await ctx.readSources()).filter(c=>inScope(c,deck));
        for(let i=0;i<all.length;i++){
          if(ctx.disposed||token!==ctx.operation)return;
          const card=all[i];
          if(forSearch?!ctx.contentCache.has(card.id):!scanProgress.results.has(card.id)){
            const result=await rendered(card);
            if(ctx.disposed||token!==ctx.operation)return;
            scanProgress.results.set(card.id,result.content_error||null);
          }
          if(i%100===0)scanProgress.save();
          if(i%25===0){notice.textContent=`Checking content: ${i+1}/${all.length}`;await new Promise(resolve=>setTimeout(resolve,0));}
        }
      }catch(e){ctx.message(e);}finally{
        if(!ctx.disposed){scanProgress.active=false;scanProgress.save();}
        if(token===ctx.operation){ctx.checking=false;ctx.pending=false;await ctx.guardedDraw();}
      }
    }
    checkButton.onclick=()=>checkContent(ctx.managing?ctx.managerScope():ctx.selectedDeck);
}
