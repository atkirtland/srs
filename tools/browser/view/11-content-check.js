    async function rendered(card){
      if(contentCache.has(card.id))return {...card,...contentCache.get(card.id),card_settings:card.card_settings};
      counters.renders++;const generation=sourceGeneration,key=configKey;
      let result;try{result={...await resolveSource({...card}),validation:"valid"};}catch(e){result={...card,content_error:e.message,validation:"error"};}
      if(generation===sourceGeneration&&key===configKey&&!disposed){contentCache.set(card.id,result);
        if(runtimeCards){const position=runtimePositions.get(card.id);if(position!==undefined)runtimeCards[position]=result;if(result.content_error)knownErrors.set(card.id,result);else knownErrors.delete(card.id);}
        schedulingIndex?.update(result);}
      return result;
    }
    // Content search needs rendered text, which lives only in contentCache; the persisted
    // scan progress records just each card's error, so search re-renders uncached cards.
    async function checkContent(deck=selectedDeck,forSearch=false){
      if(checking||busy||managerDirty){
        notice.textContent=managerDirty?"Save or discard card settings before checking content.":checking?"A content check is already running.":"Wait for the current operation to finish, then check content.";return;
      }
      bindScanProgress();scanProgress.active=true;scanProgress.deck=deck;scanProgress.group=activeGroup;scanProgress.save();
      checking=true;const token=++operation;
      try{const all=(await readSources()).filter(c=>inScope(c,deck));
        for(let i=0;i<all.length;i++){
          if(disposed||token!==operation)return;
          const card=all[i];
          if(forSearch?!contentCache.has(card.id):!scanProgress.results.has(card.id)){
            const result=await rendered(card);
            if(disposed||token!==operation)return;
            scanProgress.results.set(card.id,result.content_error||null);
          }
          if(i%100===0)scanProgress.save();
          if(i%25===0){notice.textContent=`Checking content: ${i+1}/${all.length}`;await new Promise(resolve=>setTimeout(resolve,0));}
        }
      }catch(e){message(e);}finally{
        if(!disposed){scanProgress.active=false;scanProgress.save();}
        if(token===operation){checking=false;pending=false;await guardedDraw();}
      }
    }
    checkButton.onclick=()=>checkContent(managing?managerScope():selectedDeck);

